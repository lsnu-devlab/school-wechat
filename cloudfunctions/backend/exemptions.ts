import {assertExemptWindow,exemptWindow} from './exempt-window'
import {archiveBatch} from './archives'
import {emitSystemNotice,studentReceivers} from './system-events'
import {detectHealthAlerts} from './health-alerts'
import {requireCollege} from './access'
import { randomUUID } from 'node:crypto'
import cloudbase from '@cloudbase/node-sdk'
import { BusinessError } from '../core/errors'
import { read, transaction, dbNow, millis, type SqlPool, type SqlClient, type Row } from './sql'
import { object, text, uuid, integer, bad, shanghaiDay } from './validation'
import { studentId, type Actor } from './models'
import {
  exemptGrade,
  exemptScore,
  exemptScoringVersion,
  exemptStatusLabels,
  type ExemptApplication,
  type ExemptAttachment,
  type ExemptPage,
  type ExemptReasonCode,
  type ExemptRoundOption,
  type ExemptStatus,
} from '../../shared/exemption'

const reasons: ExemptReasonCode[] = ['injury', 'disability', 'physiological', 'other']
const statuses: ExemptStatus[] = ['pending', 'pending_school', 'approved', 'rejected', 'withdrawn']
const activeStatuses = "('pending','pending_school','approved')"
const mimeKinds: Record<string, 'pdf' | 'image'> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'image',
  'image/png': 'image',
}
/** 与小程序端预校验保持一致；服务端是最终边界。 */
const maxFiles = 5
const maxFileBytes = 10 * 1024 * 1024
/** 免测报告包含的物理测试项；BMI 是计算结果，不落 report_items。 */
const physicalItems = ['height', 'weight', 'vital', 'sprint', 'reach', 'jump'] as const
const itemUnits: Record<string, string> = {
  height: 'cm', weight: 'kg', vital: 'mL', sprint: 's', reach: 'cm', jump: 'cm',
  pullup: 'count', situp: 'count', run800: 's', run1000: 's',
}

const exemptSelect = 'SELECT e.*,s.student_no,s.name AS student_name,s.college,s.class_name,' +
  'r.name AS round_name,r.academic_year_start AS round_year,a.subject AS reviewer_name' +
  ' FROM fitness.exempt_applications e' +
  ' JOIN fitness.students s ON s.id=e.student_id' +
  ' JOIN fitness.test_rounds r ON r.id=e.round_id' +
  ' LEFT JOIN fitness.accounts a ON a.id=e.reviewer_id'

/** 附件对外只暴露展示字段，fileID 留在服务端。 */
type StoredAttachment = ExemptAttachment & { fileId: string }

const academicYearText = (start: number) => start + '—' + (start + 1)

function toApplication(row: Row, attachments: StoredAttachment[]): ExemptApplication {
  const status = row.status as ExemptStatus
  return {
    id: String(row.id), studentId: String(row.student_id), studentNo: String(row.student_no),
    studentName: String(row.student_name), college: String(row.college), className: String(row.class_name),
    roundId: String(row.round_id), roundName: String(row.round_name),
    academicYear: academicYearText(Number(row.round_year)),
    reasonCode: row.reason_code as ExemptReasonCode, reasonText: String(row.reason_text),
    status, statusText: exemptStatusLabels[status] || '状态异常',
    reviewReason: row.review_reason ? String(row.review_reason) : '',
    ...(row.college_review_reason ? { collegeReviewReason: String(row.college_review_reason) } : {}),
    reviewerName: row.reviewer_name ? String(row.reviewer_name) : '',
    reviewedAt: row.reviewed_at ? new Date(millis(row.reviewed_at)).toISOString() : null,
    submittedAt: new Date(millis(row.created_at)).toISOString(),
    version: Number(row.version),
    attachments: attachments.map(a => ({
      id: a.id, fileName: a.fileName, mime: a.mime, sizeBytes: a.sizeBytes, kind: a.kind,
    })),
  }
}

async function attachmentsOf(c: SqlClient, applicationId: string): Promise<StoredAttachment[]> {
  const rows = (await c.query(
    'SELECT * FROM fitness.exempt_attachments WHERE application_id=$1 ORDER BY uploaded_at,id',
    [applicationId])).rows
  return rows.map(row => ({
    id: String(row.id), fileName: String(row.file_name),
    mime: row.mime as ExemptAttachment['mime'], sizeBytes: Number(row.size_bytes),
    kind: row.kind as 'pdf' | 'image', fileId: String(row.file_id),
  }))
}

async function attachmentsBy(c: SqlClient, ids: string[]): Promise<Map<string, StoredAttachment[]>> {
  const result = new Map<string, StoredAttachment[]>()
  if (!ids.length) return result
  const rows = (await c.query(
    'SELECT * FROM fitness.exempt_attachments WHERE application_id=ANY($1::uuid[]) ORDER BY uploaded_at,id',
    [ids])).rows
  for (const row of rows) {
    const key = String(row.application_id)
    const list = result.get(key) ?? []
    list.push({
      id: String(row.id), fileName: String(row.file_name),
      mime: row.mime as ExemptAttachment['mime'], sizeBytes: Number(row.size_bytes),
      kind: row.kind as 'pdf' | 'image', fileId: String(row.file_id),
    })
    result.set(key, list)
  }
  return result
}

/** 学年以 9 月为界，与 validation.academicYear 的口径一致。 */
async function currentAcademicYearStart(c: SqlClient): Promise<number> {
  const row = (await c.query(
    "SELECT (CASE WHEN extract(month FROM (clock_timestamp() AT TIME ZONE 'Asia/Shanghai')) >= 9" +
    " THEN extract(year FROM (clock_timestamp() AT TIME ZONE 'Asia/Shanghai'))" +
    " ELSE extract(year FROM (clock_timestamp() AT TIME ZONE 'Asia/Shanghai')) - 1 END)::int AS start")).rows[0]
  return Number(row.start)
}

/**
 * 学生年级随学年漂移，直接拿当前 college_year 判断历史轮次会错。
 * 用「当前学年起年 - (年级 - 1)」反推入学学年，再换算该轮次时的年级。
 */
const gradeAt = (roundYear: number, enrollYear: number) => roundYear - enrollYear + 1

/** 大一大二每学年 1 次，大三 2 次，大四不安排体测。 */
function sequenceAllowed(grade: number, sequence: number): boolean {
  if (grade < 1 || grade >= 4) return false
  if (grade <= 2) return sequence === 1
  return sequence === 1 || sequence === 2
}

interface ParsedFile { fileId: string; fileName: string; mime: string; sizeBytes: number; kind: 'pdf' | 'image' }

function parseFiles(value: unknown, owner: string): ParsedFile[] {
  if (!Array.isArray(value)) bad('请上传医院诊断等证明材料')
  if (value.length > maxFiles) bad('最多上传 ' + maxFiles + ' 个附件')
  return value.map(item => {
    const row = object(item)
    const fileId = text(row.fileId, 512)
    // 只接受学生自己目录下的文件，防止把他人材料挂进自己的申请。
    // 按路径段比较而不是子串匹配，避免 cloud://env/exempt/other/exempt/{owner}/ 这类构造绕过。
    const segments = fileId.replace(/^cloud:\/\/[^/]+\//, '').split('/')
    if (segments[0] !== 'exempt' || segments[1] !== owner || segments.length < 3) bad('附件地址非法')
    const fileName = text(row.fileName, 200)
    const mime = text(row.mime, 64)
    const kind = mimeKinds[mime]
    if (!kind) bad('仅支持 PDF、JPG、PNG 格式的证明材料')
    const sizeBytes = integer(row.sizeBytes, 1, maxFileBytes)
    return { fileId, fileName, mime, sizeBytes, kind }
  })
}

async function roundsFor(c: SqlClient, person: string): Promise<ExemptRoundOption[]> {
  const student = (await c.query('SELECT * FROM fitness.students WHERE id=$1', [person])).rows[0]
  if (!student) throw new BusinessError('NOT_FOUND', '学生信息不存在')
  const collegeYear = student.college_year === null ? 0 : Number(student.college_year)
  if (![1, 2, 3, 4].includes(collegeYear)) return []
  const start = await currentAcademicYearStart(c)
  const enrollYear = start - (collegeYear - 1)
  const rounds = (await c.query(
    'SELECT id,name,academic_year_start,sequence FROM fitness.test_rounds ORDER BY academic_year_start DESC,sequence DESC')).rows
  const applications = (await c.query(
    'SELECT round_id,status FROM fitness.exempt_applications WHERE student_id=$1 AND status IN '+activeStatuses,
    [person])).rows
  const reports = (await c.query(
    "SELECT b.round_id FROM fitness.fitness_reports f JOIN fitness.result_batches b ON b.id=f.batch_id" +
    " WHERE f.student_id=$1 AND f.source='import' AND b.round_id IS NOT NULL", [person])).rows
  const applied = new Map(applications.map(row => [String(row.round_id), String(row.status)]))
  const reported = new Set(reports.map(row => String(row.round_id)))
  const result: ExemptRoundOption[] = []
  for (const row of rounds) {
    // 只允许申请当前学年的轮次：避免提前申请下学年、或回补往年批次。
    if (Number(row.academic_year_start) !== start) continue
    const window=await exemptWindow(c,String(row.id))
    const grade = gradeAt(Number(row.academic_year_start), enrollYear)
    if (!sequenceAllowed(grade, Number(row.sequence))) continue
    const existing = applied.get(String(row.id))
    result.push({
      windowOpen:window.available,reviewWindowOpen:window.reviewAvailable,
      windowText:new Date(String(window.opens)).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})+' 至 '+new Date(String(window.closes)).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}),
      roundId: String(row.id), roundName: String(row.name),
      academicYear: academicYearText(Number(row.academic_year_start)),
      sequence: Number(row.sequence) === 2 ? 2 : 1, grade,
      hasReport: reported.has(String(row.id)),
      existingStatus: existing ? (existing as ExemptStatus) : null,
    })
  }
  return result
}

async function submit(c: SqlClient, actor: Actor, input: unknown): Promise<string> {
  const person = studentId(actor)
  const value = object(input)
  const roundId = uuid(value.roundId)
  const reasonCode = text(value.reasonCode, 20) as ExemptReasonCode
  if (!reasons.includes(reasonCode)) bad('免测原因无效')
  const reasonText = text(value.reasonText, 500)
  if (reasonText.length < 2) bad('请填写免测说明')
  const files = parseFiles(value.attachments, person)
  const previousId = value.previousApplicationId === undefined ? null : uuid(value.previousApplicationId)
  const retained = value.retainedAttachmentIds ?? []
  if (!Array.isArray(retained) || retained.length + files.length > maxFiles) bad('最多提交 ' + maxFiles + ' 个附件')
  const retainedIds = new Set(retained.map(uuid))
  if ((!previousId && retained.length) || retainedIds.size !== retained.length) bad('保留的证明材料无效')

  const student = (await c.query('SELECT * FROM fitness.students WHERE id=$1 FOR UPDATE', [person])).rows[0]
  if (!student) throw new BusinessError('NOT_FOUND', '学生信息不存在')
  const collegeYear = student.college_year === null ? 0 : Number(student.college_year)
  if (![1, 2, 3, 4].includes(collegeYear)) {
    throw new BusinessError('EXEMPT_PROFILE_INCOMPLETE', '学生年级信息缺失，请联系管理员核实名单')
  }
  const round = (await c.query('SELECT * FROM fitness.test_rounds WHERE id=$1', [roundId])).rows[0]
  if (!round) throw new BusinessError('NOT_FOUND', '体测轮次不存在')
  let schoolResubmission = false
  if (previousId) {
    const previous = (await c.query(
      'SELECT id,status,college_reviewed_at FROM fitness.exempt_applications WHERE student_id=$1 AND round_id=$2 ORDER BY created_at DESC,id DESC LIMIT 1',
      [person, roundId])).rows[0]
    if (previous?.id !== previousId || previous.status !== 'rejected')
      throw new BusinessError('EXEMPT_STATE_CONFLICT', '仅可修改该轮次最近一次被驳回的申请')
    schoolResubmission = !!previous.college_reviewed_at
    if (retainedIds.size) {
      const originals = (await attachmentsOf(c, previousId)).filter(file => retainedIds.has(file.id))
      if (originals.length !== retainedIds.size) bad('保留的证明材料无效')
      files.push(...originals)
    }
  }
  if (!files.length) bad('请上传医院诊断等证明材料')
  if (new Set(files.map(file => file.fileId)).size !== files.length) bad('证明材料不能重复')
  await assertExemptWindow(c,roundId,schoolResubmission)

  const start = await currentAcademicYearStart(c)
  if (Number(round.academic_year_start) !== start) {
    throw new BusinessError('EXEMPT_ROUND_NOT_ALLOWED', '只能申请当前学年的体测轮次')
  }
  const grade = gradeAt(Number(round.academic_year_start), start - (collegeYear - 1))
  if (!sequenceAllowed(grade, Number(round.sequence))) {
    throw new BusinessError('EXEMPT_ROUND_NOT_ALLOWED', '该轮次不在你所在年级的免测申请范围内')
  }

  const existing = (await c.query(
    'SELECT status FROM fitness.exempt_applications WHERE student_id=$1 AND round_id=$2 AND status IN '+activeStatuses,
    [person, roundId])).rows[0]
  if (existing) {
    throw new BusinessError('EXEMPT_DUPLICATE',
      String(existing.status) === 'approved' ? '该轮次免测已通过' : '该轮次免测申请正在审核中')
  }
  const reported = (await c.query(
    "SELECT 1 FROM fitness.fitness_reports f JOIN fitness.result_batches b ON b.id=f.batch_id" +
    " WHERE f.student_id=$1 AND f.source='import' AND b.round_id=$2 LIMIT 1", [person, roundId])).rows.length
  if (reported) throw new BusinessError('EXEMPT_HAS_REPORT', '该轮次已有成绩记录，不能申请整次免测')

  const id = randomUUID()
  await c.query(
    'INSERT INTO fitness.exempt_applications(id,student_id,round_id,academic_year_start,reason_code,reason_text)' +
    ' VALUES($1,$2,$3,$4,$5,$6)',
    [id, person, roundId, Number(round.academic_year_start), reasonCode, reasonText])
  for (const file of files) {
    await c.query(
      'INSERT INTO fitness.exempt_attachments(id,application_id,file_id,file_name,mime,size_bytes,kind)' +
      ' VALUES($1,$2,$3,$4,$5,$6,$7)',
      [randomUUID(), id, file.fileId, file.fileName, file.mime, file.sizeBytes, file.kind])
  }
  await c.query(
    'INSERT INTO fitness.exempt_events(id,application_id,actor_id,action,details) VALUES($1,$2,$3,$4,$5)',
    [randomUUID(), id, actor.accountId, 'submit', JSON.stringify({ roundId, attachments: files.length, ...(previousId ? {previousApplicationId:previousId} : {}) })])
  await detectHealthAlerts(c,actor.accountId,person)
  return id
}

async function withdraw(c: SqlClient, actor: Actor, input: unknown): Promise<void> {
  const person = studentId(actor)
  const value = object(input)
  const id = uuid(value.id), version = integer(value.version, 1)
  const row = (await c.query('SELECT * FROM fitness.exempt_applications WHERE id=$1 FOR UPDATE', [id])).rows[0]
  if (!row) throw new BusinessError('NOT_FOUND', '免测申请不存在')
  if (String(row.student_id) !== person) throw new BusinessError('FORBIDDEN', '只能撤回本人的申请')
  if (Number(row.version) !== version) throw new BusinessError('VERSION_CONFLICT', '申请已更新，请刷新')
  if (row.status !== 'pending') throw new BusinessError('EXEMPT_STATE_CONFLICT', '仅待审核的申请可以撤回')
  await c.query("UPDATE fitness.exempt_applications SET status='withdrawn',version=version+1,updated_at=clock_timestamp() WHERE id=$1", [id])
  await c.query(
    'INSERT INTO fitness.exempt_events(id,application_id,actor_id,action,details) VALUES($1,$2,$3,$4,$5)',
    [randomUUID(), id, actor.accountId, 'withdraw', '{}'])
}

/**
 * 审核通过时在同一事务内生成整次免测成绩：
 * 报告级 60 分（standard 60 + bonus 0），逐项 status='exempt' 且不计单项分。
 * 现有 report_items 的 CHECK 不允许 exempt 携带 score，因此 60 分只能落在报告级。
 */
async function applyExemptReport(c: SqlClient, actor: Actor, application: Row): Promise<void> {
  const student = (await c.query('SELECT * FROM fitness.students WHERE id=$1 FOR UPDATE', [application.student_id])).rows[0]
  if (!student) throw new BusinessError('NOT_FOUND', '学生信息不存在')
  const sex = String(student.sex || '')
  const collegeYear = student.college_year === null ? 0 : Number(student.college_year)
  if (!['male', 'female'].includes(sex) || ![1, 2, 3, 4].includes(collegeYear)) {
    throw new BusinessError('EXEMPT_PROFILE_INCOMPLETE', '学生性别或年级信息缺失，无法生成免测成绩')
  }

  const round = (await c.query('SELECT * FROM fitness.test_rounds WHERE id=$1', [application.round_id])).rows[0]
  if (!round) throw new BusinessError('NOT_FOUND', '体测轮次不存在')
  const now = new Date(await dbNow(c))
  // Upsert locks the shared batch, including concurrent first approvals for this round.
  const batch = (await c.query(
    "INSERT INTO fitness.result_batches(id,name,academic_year_start,test_date,published,published_at," +
    "published_by,created_by,round_id,kind) VALUES($1,$2,$3,$4,true,$5,$6,$6,$7,'exempt')" +
    " ON CONFLICT (round_id) WHERE kind='exempt' DO UPDATE SET published=true," +
    "published_at=EXCLUDED.published_at,published_by=EXCLUDED.published_by," +
    "version=fitness.result_batches.version+1,updated_at=clock_timestamp() RETURNING id",
    [randomUUID(), String(round.name) + ' 免测认定', Number(round.academic_year_start), shanghaiDay(now.getTime()), now,
      actor.accountId, application.round_id])).rows[0]

  const existing = (await c.query(
    'SELECT id FROM fitness.fitness_reports WHERE batch_id=$1 AND student_id=$2',
    [batch.id, application.student_id])).rows[0]
  if (existing) throw new BusinessError('EXEMPT_REPORT_EXISTS', '该轮次已存在免测成绩记录')

  // 提交到审核之间可能已经导入了正常成绩，认定前必须再确认一次。
  const imported = (await c.query(
    "SELECT 1 FROM fitness.fitness_reports f JOIN fitness.result_batches b ON b.id=f.batch_id" +
    " WHERE f.student_id=$1 AND f.source='import' AND b.round_id=$2 LIMIT 1",
    [application.student_id, application.round_id])).rows.length
  if (imported) throw new BusinessError('EXEMPT_HAS_REPORT', '该轮次已有成绩记录，不能认定免测')

  const reportId = randomUUID()
  await c.query(
    "INSERT INTO fitness.fitness_reports(id,batch_id,student_id,student_no_snapshot,name_snapshot," +
    "sex_snapshot,college_year_snapshot,scoring_version,standard_score,bonus_score,total_score,grade,source)" +
    " VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,0,$9,$10,'exempt')",
    [reportId, batch.id, application.student_id, String(student.student_no), String(student.name),
      sex, collegeYear, exemptScoringVersion, exemptScore, exemptGrade])

  const strength = sex === 'female' ? 'situp' : 'pullup'
  const endurance = sex === 'female' ? 'run800' : 'run1000'
  const codes: string[] = [...physicalItems, strength, endurance]
  for (const code of codes) {
    await c.query(
      "INSERT INTO fitness.report_items(report_id,item_code,unit,measured_value,status,score)" +
      " VALUES($1,$2,$3,NULL,'exempt',NULL)", [reportId, code, itemUnits[code]])
  }

  // 免测通过时同步释放一级场次名额。
  await c.query(`UPDATE fitness.booking_window_reservations h SET cancelled_at=clock_timestamp()
    FROM fitness.booking_windows w WHERE h.window_id=w.id AND w.round_id=$1
    AND h.student_id=$2 AND h.cancelled_at IS NULL`,[application.round_id,application.student_id])
  // 免测学生不再占用场次名额，释放给其他同学。
  const cancelled = (await c.query(
    "UPDATE fitness.bookings SET status='cancelled',version=version+1,updated_at=clock_timestamp()" +
    " WHERE student_id=$1 AND round_id=$2 AND status='reserved' RETURNING id,session_id",
    [application.student_id, application.round_id])).rows
  for (const booking of cancelled) {
    await c.query(
      "INSERT INTO fitness.booking_events(id,booking_id,actor_id,action,from_session_id,to_session_id,details) VALUES($1,$2,$3,'cancel',$4,$4,$5)",
      [randomUUID(), booking.id, actor.accountId, booking.session_id, JSON.stringify({reason:'approved_exemption',applicationId:application.id})])
  }
  await archiveBatch(c,String(batch.id),actor.accountId)
}

const reviewCollege = (actor: Actor) => actor.access?.level === 'school' ? null : requireCollege(actor)
const reviewerScope = (param: string) => `CASE WHEN ${param}::text IS NULL THEN e.college_reviewed_at IS NOT NULL ELSE s.college=${param} END`
const pendingStatus = (college: string | null) => college === null ? 'pending_school' : 'pending'

async function review(c: SqlClient, actor: Actor, input: unknown, college: string | null): Promise<string> {
  const value = object(input)
  const id = uuid(value.id), version = integer(value.version, 1)
  if (typeof value.approve !== 'boolean') bad()
  const reason = text(value.reason, 500)
  if (reason.length < 2) bad('请填写审核结论说明')
  const scoped = await c.query(
    'SELECT s.id FROM fitness.students s JOIN fitness.exempt_applications e ON e.student_id=s.id WHERE e.id=$1 AND '+
    reviewerScope('$2')+' FOR UPDATE OF s',[id,college])
  if (!scoped.rows.length) throw new BusinessError('NOT_FOUND','免测申请不存在或不在审核范围内')
  const row = (await c.query('SELECT * FROM fitness.exempt_applications WHERE id=$1 FOR UPDATE', [id])).rows[0]
  if (!row) throw new BusinessError('NOT_FOUND', '免测申请不存在')
  if (Number(row.version) !== version) throw new BusinessError('VERSION_CONFLICT', '申请已更新，请刷新')
  if (row.status !== pendingStatus(college)) throw new BusinessError('EXEMPT_STATE_CONFLICT', '当前阶段不可审核')
  await assertExemptWindow(c,String(row.round_id),true)
  const forwarded = college !== null && value.approve
  if (forwarded) {
    await c.query(
      "UPDATE fitness.exempt_applications SET status='pending_school',college_reviewer_id=$2,"+
      'college_reviewed_at=clock_timestamp(),college_review_reason=$3,version=version+1,updated_at=clock_timestamp() WHERE id=$1',
      [id, actor.accountId, reason])
  } else {
    if (value.approve) await applyExemptReport(c, actor, row)
    await c.query(
      'UPDATE fitness.exempt_applications SET status=$2,reviewer_id=$3,reviewed_at=clock_timestamp(),' +
      'review_reason=$4,version=version+1,updated_at=clock_timestamp() WHERE id=$1',
      [id, value.approve ? 'approved' : 'rejected', actor.accountId, reason])
  }
  const stage = college === null ? '学校' : '学院'
  await c.query(
    'INSERT INTO fitness.exempt_events(id,application_id,actor_id,action,details) VALUES($1,$2,$3,$4,$5)',
    [randomUUID(), id, actor.accountId, forwarded ? 'college_approve' : value.approve ? 'approve' : 'reject',
      JSON.stringify({ reason, stage: college === null ? 'school' : 'college' })])
  const result = forwarded ? '已通过学院初审，等待学校审核' : value.approve ? '已通过学校审核' : '被'+stage+'驳回，可修改后重新提交'
  await emitSystemNotice(c,{actorId:actor.accountId,key:'review:'+id+':'+(version+1),kind:'review',title:'免测申请审核进度',
    body:'您的免测申请'+result+'。审核说明：'+reason,destination:{page:'exemption',studentId:String(row.student_id)},recipientSql:studentReceivers,values:[row.student_id]})
  return id
}

async function listPage(c: SqlClient, args: unknown[],college:string | null): Promise<ExemptPage> {
  const q = object(args[0])
  const page = integer(q.page, 1, 100000), pageSize = integer(q.pageSize, 1, 100)
  const status = q.status === undefined || q.status === 'all' ? null : text(q.status, 20)
  if (status && !statuses.includes(status as ExemptStatus)) bad('申请状态无效')
  const search = typeof q.search === 'string' ? q.search.trim().slice(0, 100) : ''
  const filter = " FROM fitness.exempt_applications e JOIN fitness.students s ON s.id=e.student_id" +
    ' JOIN fitness.test_rounds r ON r.id=e.round_id LEFT JOIN fitness.accounts a ON a.id=e.reviewer_id' +
    ' WHERE '+reviewerScope('$3')+' AND ($1::text IS NULL OR e.status=$1)' +
    " AND ($2='' OR position(lower($2) in lower(s.student_no||' '||s.name||' '||s.college))>0)"
  const total = Number((await c.query('SELECT count(*) AS n' + filter, [status, search,college])).rows[0].n)
  const rows = (await c.query(
    'SELECT e.*,s.student_no,s.name AS student_name,s.college,s.class_name,' +
    'r.name AS round_name,r.academic_year_start AS round_year,a.subject AS reviewer_name' +
    filter + ' ORDER BY e.created_at DESC,e.id LIMIT $4 OFFSET $5',
    [status, search,college, pageSize, (page - 1) * pageSize])).rows
  const attachments = await attachmentsBy(c, rows.map(row => String(row.id)))
  const pendingTotal = Number((await c.query(
    'SELECT count(*) AS n FROM fitness.exempt_applications e JOIN fitness.students s ON s.id=e.student_id WHERE e.status=$2 AND '+reviewerScope('$1'),
    [college,pendingStatus(college)])).rows[0].n)
  return {
    items: rows.map(row => toApplication(row, attachments.get(String(row.id)) ?? [])),
    total, page, pageSize, pendingTotal,
  }
}

async function listMine(c: SqlClient, person: string): Promise<ExemptApplication[]> {
  const rows = (await c.query(exemptSelect + ' WHERE e.student_id=$1 ORDER BY e.created_at DESC,e.id',
    [person])).rows
  const attachments = await attachmentsBy(c, rows.map(row => String(row.id)))
  return rows.map(row => toApplication(row, attachments.get(String(row.id)) ?? []))
}

async function detail(c: SqlClient, id: string, person: string | null,college: string | null = null): Promise<ExemptApplication> {
  const conditions = person ? 'e.student_id=$2' : reviewerScope('$2')
  const row = (await c.query(exemptSelect+' WHERE e.id=$1 AND '+conditions,[id,person ?? college])).rows[0]
  if (!row) throw new BusinessError('NOT_FOUND', '免测申请不存在')
  return toApplication(row, await attachmentsOf(c, id))
}

interface TempUrlClient {
  getTempFileURL(param: { fileList: { fileID: string; maxAge: number }[] }):
    Promise<{ fileList: { fileID: string; tempFileURL: string }[] }>
}

/** 云存储保持私有，教师只能拿到短时链接；未配置云环境时返回空映射，页面提示无预览。 */
async function signUrls(fileIds: string[]): Promise<Map<string, string>> {
  const env = process.env.TCB_ENV
  if (!env || !fileIds.length) return new Map()
  try {
    const app = cloudbase.init({ env }) as unknown as TempUrlClient
    const result = await app.getTempFileURL({ fileList: fileIds.map(fileID => ({ fileID, maxAge: 300 })) })
    const map = new Map<string, string>()
    for (const item of result.fileList) if (item.tempFileURL) map.set(item.fileID, item.tempFileURL)
    return map
  } catch {
    return new Map()
  }
}

export function createExemptions(pool: SqlPool) {
  return {
    async dispatch(actor: Actor, action: string, args: unknown[]): Promise<unknown> {
      switch (action) {
        case 'getExemptRounds':
          return read(pool, c => roundsFor(c, studentId(actor)))
        case 'submitExemption':
          return transaction(pool, async c => {
            const id = await submit(c, actor, args[0])
            return detail(c, id, studentId(actor))
          })
        case 'withdrawExemption':
          return transaction(pool, async c => {
            const input = object(args[0])
            await withdraw(c, actor, input)
            return detail(c, uuid(input.id), studentId(actor))
          })
        case 'getMyExemptions':
          return read(pool, c => listMine(c, studentId(actor)))
        case 'getExemptionPage': {
          const college = reviewCollege(actor)
          return read(pool, c => listPage(c, args,college))
        }
        case 'getExemptionDetail': {
          const college = reviewCollege(actor)
          const id = uuid(args[0])
          const result = await read(pool, async c => {
            const application = await detail(c, id, null,college)
            return { application, fileIds: (await attachmentsOf(c, id)).map(a => a.fileId) }
          })
          const urls = await signUrls(result.fileIds)
          return {
            ...result.application,
            attachments: result.application.attachments.map((a, index) => {
              const fileId = result.fileIds[index]
              const url = fileId ? urls.get(fileId) : undefined
              return url ? { ...a, url } : a
            }),
          }
        }
        case 'reviewExemption': {
          const college = reviewCollege(actor)
          return transaction(pool, async c => {
            const id = await review(c, actor, args[0], college)
            return detail(c, id, null,college)
          })
        }
        default:
          bad('未知免测操作')
      }
    },
  }
}
