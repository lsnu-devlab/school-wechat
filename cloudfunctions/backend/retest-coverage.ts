import {BusinessError} from '../core/errors'
import {read, type SqlPool} from './sql'
import {object, integer, text, date, bad} from './validation'
import {BOOKING_PROJECTS, isBookingProjectCode} from '../../shared/booking-projects'
import type {RetestCoveragePage, RetestCoverageRow, RetestCoverageChange} from '../../shared/administration'

type SnapshotItem = {id: string; name?: string; value?: number | null; score?: number | null; status?: string}
type Snapshot = {items?: SnapshotItem[]; totalScore?: number | null; grade?: string}

/** 对比覆盖前后快照，列出实际变化的项目（测量值 / 分数 / 状态任一变化）。 */
function changedItems(before: Snapshot, after: Snapshot): RetestCoverageChange[] {
  const beforeItems = Array.isArray(before.items) ? before.items : []
  const afterItems = Array.isArray(after.items) ? after.items : []
  const out: RetestCoverageChange[] = []
  for (const a of afterItems) {
    const b = beforeItems.find(item => item.id === a.id)
    if (!b) continue
    if (a.value !== b.value || a.score !== b.score || a.status !== b.status) {
      out.push({code: a.id, name: a.name || b.name || a.id,
        beforeValue: b.value ?? null, afterValue: a.value ?? null,
        beforeScore: b.score ?? null, afterScore: a.score ?? null,
        beforeStatus: b.status || '', afterStatus: a.status || ''})
    }
  }
  return out
}

/**
 * 成绩覆盖记录（#76）：列出补测批次发布时自动写入的修订（report_revisions.source='retest'），
 * 支持按覆盖日期、变更项目、关键词（姓名/学号）筛选；学院账号由调用方固定本院范围。
 */
export async function retestCoveragePage(pool: SqlPool, input: unknown, scopeCollege?: string, campus?: string | null): Promise<RetestCoveragePage> {
  const q = object(input)
  const page = q.page === undefined ? 1 : integer(q.page, 1, 100000)
  const pageSize = q.pageSize === undefined ? 20 : integer(q.pageSize, 1, 100)
  if (scopeCollege && q.college !== undefined && q.college !== scopeCollege) throw new BusinessError('FORBIDDEN', '只能查看本院成绩覆盖记录')
  const day = q.date ? date(q.date) : null
  const project = q.project && q.project !== 'all' ? text(q.project, 20) : null
  if (project && !isBookingProjectCode(project)) bad('项目筛选条件有误')
  const search = q.search ? text(q.search, 100) : ''
  const college = scopeCollege || null
  return read(pool, async c => {
    const where = ` FROM fitness.report_revisions r
      JOIN fitness.fitness_reports f ON f.id=r.report_id
      JOIN fitness.students s ON s.id=f.student_id
      JOIN fitness.accounts a ON a.id=r.actor_id
      WHERE r.source='retest'
        AND ($1::date IS NULL OR (r.occurred_at AT TIME ZONE 'Asia/Shanghai')::date=$1::date)
        AND ($2::text IS NULL OR EXISTS (
          SELECT 1 FROM jsonb_array_elements(r.before_report->'items') b
          JOIN jsonb_array_elements(r.after_report->'items') ai ON ai->>'id'=b->>'id'
          WHERE ai->>'id'=$2 AND (ai->>'value' IS DISTINCT FROM b->>'value' OR ai->>'score' IS DISTINCT FROM b->>'score' OR ai->>'status' IS DISTINCT FROM b->>'status')))
        AND ($3='' OR s.name ILIKE '%'||$3||'%' OR s.student_no ILIKE '%'||$3||'%')
        AND ($4::text IS NULL OR s.college=$4)
        AND ($5::text IS NULL OR s.campus=$5)`
    const params = [day, project, search, college, campus || null]
    const total = Number((await c.query('SELECT count(*) AS n' + where, params)).rows[0].n)
    const rows = (await c.query(
      "SELECT r.id,r.report_id,r.reason,r.occurred_at,r.before_report,r.after_report,a.subject AS actor,s.id AS student_id,s.name AS student_name,s.student_no,s.college,s.class_name," +
      "(r.occurred_at AT TIME ZONE 'Asia/Shanghai')::date::text AS occurred_date," +
      "(SELECT b.name FROM fitness.fitness_reports f2 JOIN fitness.result_batches b ON b.id=f2.batch_id WHERE f2.id=r.report_id) AS batch_name," +
      "(SELECT b.test_date::text FROM fitness.fitness_reports f2 JOIN fitness.result_batches b ON b.id=f2.batch_id WHERE f2.id=r.report_id) AS test_date" +
      where + ' ORDER BY r.occurred_at DESC,r.id DESC LIMIT $6 OFFSET $7', [...params, pageSize, (page - 1) * pageSize])).rows
    const items: RetestCoverageRow[] = rows.map(r => {
      const before = (r.before_report || {}) as Snapshot
      const after = (r.after_report || {}) as Snapshot
      return {id: String(r.id), reportId: String(r.report_id), occurredAt: new Date(String(r.occurred_at)).toISOString(),
        actor: String(r.actor), reason: String(r.reason), batchName: String(r.batch_name || ''),
        student: {id: String(r.student_id), name: String(r.student_name), studentNo: String(r.student_no), college: String(r.college || ''), className: String(r.class_name || '')},
        date: String(r.occurred_date), testDate: String(r.test_date || ''),
        totalBefore: before.totalScore ?? null, totalAfter: after.totalScore ?? null,
        gradeBefore: String(before.grade || ''), gradeAfter: String(after.grade || ''),
        changed: changedItems(before, after)}
    })
    // 筛选项同样来自真实覆盖记录（并按学院范围收敛），不写死日期/项目。
    const scope = " AND ($1::text IS NULL OR EXISTS (SELECT 1 FROM fitness.fitness_reports f JOIN fitness.students s ON s.id=f.student_id WHERE f.id=r.report_id AND s.college=$1 AND ($2::text IS NULL OR s.campus=$2)))"
    const dates = (await c.query("SELECT DISTINCT (r.occurred_at AT TIME ZONE 'Asia/Shanghai')::date::text AS date FROM fitness.report_revisions r WHERE r.source='retest'" + scope + ' ORDER BY date DESC', [college, campus || null])).rows.map(r => String(r.date))
    const codes = (await c.query(
      "SELECT DISTINCT ai->>'id' AS code FROM fitness.report_revisions r CROSS JOIN LATERAL jsonb_array_elements(r.after_report->'items') ai CROSS JOIN LATERAL jsonb_array_elements(r.before_report->'items') b WHERE r.source='retest' AND b->>'id'=ai->>'id' AND (ai->>'value' IS DISTINCT FROM b->>'value' OR ai->>'score' IS DISTINCT FROM b->>'score' OR ai->>'status' IS DISTINCT FROM b->>'status')" + scope,
      [college, campus || null])).rows.map(r => String(r.code))
    const projects = BOOKING_PROJECTS.filter(row => codes.includes(row.code)).map(row => ({code: row.code, name: row.name}))
    return {items, total, page, pageSize, filters: {dates, projects}}
  })
}
