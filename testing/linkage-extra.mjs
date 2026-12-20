// 补充链路测试：用 PGlite 内存库跑「真实的云函数实现」，验证跨身份数据流通。
//
// 与 role-flow.py 的分工：
//   role-flow.py   打 mock 服务器（8787），覆盖广、验证协议与权限矩阵
//   本文件         直接 require cloudfunctions/dist 里的真实 backend，覆盖深、验证业务规则
//
// 补的是 role-flow.py 里没有的 3 条链路：
//   链路A 轮次规则：大一只看到第 1 次，大三看到两次
//   链路B 驳回重提：管理员驳回 → 学生看到理由 → 可重新提交
//   链路C 数据隔离：学生 A 查不到学生 B 的成绩，直接拿 ID 查报 NOT_FOUND
// 另含 3 条与 role-flow 重叠但用真代码复核的链路：
//   发布可见性、预约签到跨端、免测闭环
//
// 用法：
//   cd cloudfunctions && npm run build        # 生成 dist/.build
//   node testing/linkage-extra.mjs

import { createRequire } from 'node:module'
import { randomUUID, createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const CF_DIR = path.resolve(__dirname, '../cloudfunctions')
const DIST = path.join(CF_DIR, 'dist/.build/cloudfunctions/backend')

if (!fs.existsSync(path.join(DIST, 'index.js'))) {
  console.error('')
  console.error('  × 缺少编译产物：' + DIST)
  console.error('    先执行：cd cloudfunctions && npm run build')
  console.error('')
  process.exit(2)
}

const requireFromCf = createRequire(path.join(CF_DIR, 'package.json'))
const { PGlite } = requireFromCf('@electric-sql/pglite')
const { createBackend } = requireFromCf(path.join(DIST, 'index.js'))
const { csvHeaders } = requireFromCf(path.join(CF_DIR, 'dist/.build/miniprogram/admin/services/csv.js'))

const PASS = []
const FAIL = []
const WARN = []
const ok = (label, detail = '') => {
  PASS.push(label)
  console.log(`  √ ${label}${detail ? ' — ' + detail : ''}`)
}
const bad = (label, message) => {
  FAIL.push([label, message])
  console.log(`  × ${label} — ${message}`)
}
const note = (label, message = '') => {
  WARN.push([label, message])
  console.log(`  · ${label}${message ? ' — ' + message : ''}`)
}
const check = (label, condition, detail = '') => {
  if (condition) ok(label, detail)
  else bad(label, detail || '断言失败')
}

// ─────────────── 夹具：内存库 + 真实迁移 + 真实 backend ───────────────
async function fixture() {
  const db = new PGlite()
  const migrations = path.resolve(__dirname, '../database/migrations')
  for (const name of fs.readdirSync(migrations).filter(n => /^\d+_.+\.sql$/.test(n)).sort()) {
    await db.exec(fs.readFileSync(path.join(migrations, name), 'utf8'))
  }

  // PGlite 串行化：同一时刻只允许一个连接持有
  let queue = Promise.resolve()
  const pool = {
    async connect() {
      const before = queue
      let release
      queue = new Promise(resolve => { release = resolve })
      await before
      return {
        async query(sql, values) {
          const result = await db.query(sql, values)
          return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length }
        },
        release,
      }
    },
  }

  const backend = createBackend(pool, { scope: 'linkage-extra', credentialKey: 'ef'.repeat(32) }, {
    async verify(token) { return { uid: token } },
  })

  const api = (who, group, action, args = []) =>
    backend.dispatch(group, { action, args, accessToken: who.token })

  async function account(role, studentId) {
    const id = randomUUID(), uid = randomUUID()
    await db.query(
      "INSERT INTO fitness.accounts(id,provider,provider_scope,subject,cloudbase_uid) VALUES($1,'cloudbase','linkage-extra',$2,$2)",
      [id, uid])
    if (role) await db.query('INSERT INTO fitness.admin_roles(account_id,role) VALUES($1,$2)', [id, role])
    // 现场签到人员按人×校区绑定负责校区。
    if (role === 'checkin_staff') {
      await db.query(
        "INSERT INTO fitness.staff_campuses(account_id,campus) VALUES($1,'海棠校区')", [id])
    }
    // 学院初审依赖 college_access 中的本院数据范围。
    if (role === 'college_administrator') {
      await db.query(
        'INSERT INTO fitness.college_access(account_id,college,permissions) VALUES($1,$2,$3)',
        [id, '体育学院', ['students.view', 'reports.view', 'reports.export']])
    }
    if (studentId) {
      await db.query(
        "INSERT INTO fitness.student_bindings(id,account_id,student_id,verification_method) VALUES($1,$2,$3,'school')",
        [randomUUID(), id, studentId])
    }
    return { token: uid, actor: { accountId: id, studentId, roles: role ? [role] : [] } }
  }

  async function student(no, name, year, sex = 'male') {
    const id = randomUUID()
    await db.query(
      'INSERT INTO fitness.students(id,student_no,name,college,class_name,sex,college_year) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [id, no, name, '体育学院', '一班', sex, year])
    return id
  }

  const academicYear = Number((await db.query(
    "SELECT extract(year FROM (clock_timestamp() AT TIME ZONE 'Asia/Shanghai') - interval '8 months')::int AS year")).rows[0].year)
  const today = (await db.query(
    "SELECT (clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date::text AS day")).rows[0].day

  return { db, pool, backend, api, account, student, academicYear, today, close: () => db.close() }
}

const data = result => {
  if (!result.success) throw new Error(JSON.stringify(result.error))
  return result.data
}
const codeOf = result => (result.success ? 'OK' : result.error.code)

// ─────────────── 链路 A：轮次规则 ───────────────
async function chainRoundRule() {
  console.log('')
  console.log('  ▍链路A 轮次规则（大一大二 1 次 / 大三 2 次）')
  const f = await fixture()
  try {
    const freshmanId = await f.student('LX001', '大一学生', 1)
    const juniorId = await f.student('LX002', '大三学生', 3)
    const freshman = await f.account(null, freshmanId)
    const junior = await f.account(null, juniorId)
    const admin = await f.account('administrator')

    const year = `${f.academicYear}—${f.academicYear + 1}`
    const r1 = data(await f.api(admin, 'admin', 'createRound', [{ name: '秋季体测', academicYear: year, sequence: 1 }]))
    const r2 = data(await f.api(admin, 'admin', 'createRound', [{ name: '春季体测', academicYear: year, sequence: 2 }]))
    check('建两个轮次（第 1 次 / 第 2 次）', r1.sequence === 1 && r2.sequence === 2, `sequence=${r1.sequence}/${r2.sequence}`)

    const freshmanRounds = data(await f.api(freshman, 'appointment', 'getExemptRounds'))
    check('大一只看到第 1 次', freshmanRounds.length === 1 && freshmanRounds[0].sequence === 1,
      `返回 ${freshmanRounds.length} 条`)

    const juniorRounds = data(await f.api(junior, 'appointment', 'getExemptRounds'))
    check('大三看到第 1、2 次', juniorRounds.length === 2, `返回 ${juniorRounds.length} 条`)
  } catch (e) {
    bad('链路A 轮次规则', e.message)
  } finally {
    await f.close()
  }
}

// ─────────────── 链路 B：驳回重提 ───────────────
async function chainRejectResubmit() {
  console.log('')
  console.log('  ▍链路B 驳回重提（管理员驳回 → 学生看到理由 → 重新提交）')
  const f = await fixture()
  try {
    const sid = await f.student('LX003', '被驳回学生', 3)
    const student = await f.account(null, sid)
    const college = await f.account('college_administrator')
    const school = await f.account('administrator')

    const roundId = randomUUID()
    await f.db.query(
      'INSERT INTO fitness.test_rounds(id,name,academic_year_start,sequence) VALUES($1,$2,$3,1)',
      [roundId, '本学年体测', f.academicYear])

    const attachment = {
      fileId: `cloud://test-env/exempt/${sid}/proof.pdf`,
      fileName: '诊断.pdf', mime: 'application/pdf', sizeBytes: 1234,
    }
    const submitted = data(await f.api(student, 'appointment', 'submitExemption', [{
      roundId, reasonCode: 'injury', reasonText: '第一次提交', attachments: [attachment],
    }]))
    check('学生提交成功', submitted.status === 'pending', submitted.statusText)

    const pending = data(await f.api(college, 'admin', 'reviewExemption', [{
      id: submitted.id, approve: true, reason: '学院初审通过', version: submitted.version,
    }]))
    data(await f.api(school, 'admin', 'reviewExemption', [{
      id: pending.id, approve: false, reason: '诊断证明缺少医院盖章', version: pending.version,
    }]))

    const mine = data(await f.api(student, 'appointment', 'getMyExemptions'))
    check('学生看到已驳回', mine.length === 1 && mine[0].status === 'rejected', mine[0] && mine[0].statusText)
    check('学生看到驳回理由', mine[0] && mine[0].reviewReason === '诊断证明缺少医院盖章',
      mine[0] && mine[0].reviewReason)

    const resubmitted = data(await f.api(student, 'appointment', 'submitExemption', [{
      roundId, reasonCode: 'injury', reasonText: '已补充盖章证明', attachments: [attachment], previousApplicationId:submitted.id,
    }]))
    check('驳回后可重新提交', resubmitted.status === 'pending', resubmitted.statusText)
  } catch (e) {
    bad('链路B 驳回重提', e.message)
  } finally {
    await f.close()
  }
}

// ─────────────── 链路 C：数据隔离 ───────────────
async function chainIsolation() {
  console.log('')
  console.log('  ▍链路C 数据隔离（学生 A 查不到学生 B 的成绩）')
  const f = await fixture()
  try {
    const sidA = await f.student('LX004', '学生A', 3)
    const sidB = await f.student('LX005', '学生B', 3)
    const studentA = await f.account(null, sidA)
    const studentB = await f.account(null, sidB)

    const batchId = randomUUID(), reportB = randomUUID()
    await f.db.query(
      `INSERT INTO fitness.result_batches(id,name,academic_year_start,test_date,published,published_at,published_by,created_by)
       VALUES($1,'已发布批次',$2,$3,true,clock_timestamp(),
              (SELECT id FROM fitness.accounts WHERE provider_scope='linkage-extra' LIMIT 1),
              (SELECT id FROM fitness.accounts WHERE provider_scope='linkage-extra' LIMIT 1))`,
      [batchId, f.academicYear, f.today])
    await f.db.query(
      `INSERT INTO fitness.fitness_reports(id,batch_id,student_id,student_no_snapshot,name_snapshot,sex_snapshot,college_year_snapshot,scoring_version,standard_score,bonus_score,total_score,grade)
       VALUES($1,$2,$3,'LX005','学生B','male',3,'college-2014',88,0,88,'良好')`,
      [reportB, batchId, sidB])

    const bReports = data(await f.api(studentB, 'fitness', 'getReports'))
    check('学生B 能看到自己的成绩', bReports.length === 1, `${bReports.length} 条`)

    const aReports = data(await f.api(studentA, 'fitness', 'getReports'))
    check('学生A 列表看不到 B 的成绩', aReports.length === 0, `${aReports.length} 条`)

    const direct = await f.api(studentA, 'fitness', 'getReport', [reportB])
    check('学生A 直接用 B 的报告 ID 查被拒', codeOf(direct) === 'NOT_FOUND', codeOf(direct))
  } catch (e) {
    bad('链路C 数据隔离', e.message)
  } finally {
    await f.close()
  }
}

// ─────────────── 链路 D：发布可见性（真代码复核）───────────────
async function chainPublishVisibility() {
  console.log('')
  console.log('  ▍链路D 发布可见性（与 role-flow 重叠，此处用真代码复核）')
  const f = await fixture()
  try {
    const sid = await f.student('LX006', '待发布学生', 3)
    const student = await f.account(null, sid)
    const admin = await f.account('administrator')

    const roundId = randomUUID()
    await f.db.query(
      'INSERT INTO fitness.test_rounds(id,name,academic_year_start,sequence) VALUES($1,$2,$3,1)',
      [roundId, '本学年体测', f.academicYear])

    const csv = csvHeaders.join(',') + '\nLX006,待发布学生,男,3,175,65,4000,7.5,15,230,10,240'
    const preview = data(await f.api(admin, 'admin', 'previewImport', [csv, {
      name: '秋季体测', academicYear: `${f.academicYear}—${f.academicYear + 1}`, date: f.today, roundId,
    }]))
    check('导入预览无无效行', preview.invalid === 0, `invalid=${preview.invalid}`)

    const batch = data(await f.api(admin, 'admin', 'confirmImport', [preview.token]))
    check('确认导入后为未发布', batch.published === false, `published=${batch.published}`)

    check('未发布时学生看不到', data(await f.api(student, 'fitness', 'getReports')).length === 0)

    data(await f.api(admin, 'admin', 'setPublished', [batch.id, true, batch.version]))
    const after = data(await f.api(student, 'fitness', 'getReports'))
    check('发布后学生可见', after.length === 1, `总分 ${after[0] && after[0].totalScore}`)
  } catch (e) {
    bad('链路D 发布可见性', e.message)
  } finally {
    await f.close()
  }
}

// ─────────────── 链路 E：免测闭环（真代码复核）───────────────
async function chainExemptFlow() {
  console.log('')
  console.log('  ▍链路E 免测闭环（提交 → 审核 → 学生看到 60 分 + 预约释放）')
  const f = await fixture()
  try {
    const sid = await f.student('LX007', '免测学生', 3)
    const student = await f.account(null, sid)
    const admin = await f.account('college_administrator')
    const school = await f.account('administrator')

    const roundId = randomUUID(), sessionId = randomUUID(), bookingId = randomUUID()
    await f.db.query(
      'INSERT INTO fitness.test_rounds(id,name,academic_year_start,sequence) VALUES($1,$2,$3,1)',
      [roundId, '本学年体测', f.academicYear])
    await f.db.query(
      `INSERT INTO fitness.sessions(id,round_id,title,location,start_at,end_at,booking_deadline,cancel_until,capacity,state)
       VALUES($1,$2,'下午场','体育馆',clock_timestamp()+interval '1 day',clock_timestamp()+interval '1 day 2 hours',
              clock_timestamp()+interval '12 hours',clock_timestamp()+interval '20 hours',50,'open')`,
      [sessionId, roundId])

    const { createHash } = await import('node:crypto')
    await f.db.query(
      "INSERT INTO fitness.bookings(id,student_id,round_id,session_id,status,credential_hash) VALUES($1,$2,$3,$4,'reserved',$5)",
      [bookingId, sid, roundId, sessionId, createHash('sha256').update('lx-cred-1').digest('hex')])

    const application = data(await f.api(student, 'appointment', 'submitExemption', [{
      roundId, reasonCode: 'injury', reasonText: '膝关节损伤，医生建议免测',
      attachments: [{
        fileId: `cloud://test-env/exempt/${sid}/proof.pdf`,
        fileName: '诊断.pdf', mime: 'application/pdf', sizeBytes: 1234,
      }],
    }]))
    check('学生提交申请', application.status === 'pending', application.statusText)

    const pending = data(await f.api(admin, 'admin', 'getExemptionPage', [{ page: 1, pageSize: 10, status: 'pending' }]))
    check('管理端待审数为 1', pending.pendingTotal === 1, `pendingTotal=${pending.pendingTotal}`)

    const forwarded = data(await f.api(admin, 'admin', 'reviewExemption', [{
      id: application.id, approve: true, reason: '材料齐全', version: application.version,
    }]))
    data(await f.api(school, 'admin', 'reviewExemption', [{
      id: forwarded.id, approve: true, reason: '学校复审通过', version: forwarded.version,
    }]))

    const reports = data(await f.api(student, 'fitness', 'getReports'))
    check('学生成绩页出现免测报告', reports.length === 1, `${reports.length} 条`)
    check('总分 60 且等级及格', reports[0] && reports[0].totalScore === 60 && reports[0].grade === '及格',
      reports[0] && `${reports[0].totalScore} ${reports[0].grade}`)
    check('8 个测试项全部免测', reports[0] && reports[0].items.length === 8
      && reports[0].items.every(i => i.status === 'exempt'), reports[0] && `${reports[0].items.length} 项`)

    const booking = data(await f.api(student, 'appointment', 'getBooking', [bookingId]))
    check('原预约被取消', booking.status === 'cancelled', booking.status)

    const after = data(await f.api(admin, 'admin', 'getExemptionPage', [{ page: 1, pageSize: 10, status: 'pending' }]))
    check('待审数归零', after.pendingTotal === 0, `pendingTotal=${after.pendingTotal}`)
  } catch (e) {
    bad('链路E 免测闭环', e.message)
  } finally {
    await f.close()
  }
}

// ─────────────── 链路 F：预约签到跨端（真代码复核）───────────────
async function chainCheckin() {
  console.log('')
  console.log('  ▍链路F 预约签到跨端（学生预约记录 → 签到员签到 → 管理端看到）')
  const f = await fixture()
  try {
    const sid = await f.student('LX008', '签到学生', 3)
    const student = await f.account(null, sid)
    const staff = await f.account('checkin_staff')
    const admin = await f.account('administrator')

    const roundId = randomUUID(), sessionId = randomUUID(), bookingId = randomUUID()
    await f.db.query(
      'INSERT INTO fitness.test_rounds(id,name,academic_year_start,sequence) VALUES($1,$2,$3,1)',
      [roundId, '本学年体测', f.academicYear])
    await f.db.query(
      `INSERT INTO fitness.sessions(id,round_id,title,location,start_at,end_at,booking_deadline,cancel_until,capacity,state)
       VALUES($1,$2,'上午场','体育馆',clock_timestamp()-interval '10 minutes',clock_timestamp()+interval '2 hours',
              clock_timestamp()-interval '1 day',clock_timestamp()-interval '1 hour',50,'open')`,
      [sessionId, roundId])

    const { createHash } = await import('node:crypto')
    await f.db.query(
      "INSERT INTO fitness.bookings(id,student_id,round_id,session_id,status,credential_hash) VALUES($1,$2,$3,$4,'reserved',$5)",
      [bookingId, sid, roundId, sessionId, createHash('sha256').update('lx-cred-2').digest('hex')])

    check('学生端看到已预约', data(await f.api(student, 'appointment', 'getBooking', [bookingId])).status === 'reserved')

    const checked = data(await f.api(staff, 'checkin', 'changeBooking', [bookingId, 'checkin', 1]))
    check('签到员签到成功', checked.status === 'checked_in', checked.status)

    const adminView = data(await f.api(admin, 'admin', 'getBookingPage', [{ page: 1, pageSize: 10 }]))
    check('管理端看到已签到', adminView.items[0] && adminView.items[0].status === 'checked_in',
      adminView.items[0] && adminView.items[0].status)

    check('学生端同步为已签到',
      data(await f.api(student, 'appointment', 'getBooking', [bookingId])).status === 'checked_in')
  } catch (e) {
    bad('链路F 预约签到跨端', e.message)
  } finally {
    await f.close()
  }
}

// ─────────────── 主流程 ───────────────
async function main() {
  console.log('')
  console.log('════ 补充链路测试（真实后端 + 内存库）════')
  console.log('  产物:', DIST)
  console.log('  说明: 与 role-flow.py 互补，role-flow 打 mock，本脚本跑真实实现')
  console.log('')

  await chainRoundRule()
  await chainRejectResubmit()
  await chainIsolation()
  await chainPublishVisibility()
  await chainExemptFlow()
  await chainCheckin()

  console.log('')
  console.log('═'.repeat(66))
  console.log(`  通过 ${PASS.length} 项 · 失败 ${FAIL.length} 项${WARN.length ? ' · 跳过 ' + WARN.length : ''}`)
  if (FAIL.length) {
    console.log('')
    for (const [label, msg] of FAIL) console.log(`  × ${label} — ${msg}`)
  }
  console.log('═'.repeat(66))
  process.exit(FAIL.length ? 1 : 0)
}

main().catch(e => {
  console.error('  致命错误:', e)
  process.exit(2)
})
