import type {SqlClient, Row} from './sql'
import {sessionEligibility} from './colleges'
import type {RetestEligibility} from '../../miniprogram/models/fitness'

/**
 * 补考资格（#76）：学院口径「所有人都有补考机会」——不按分数卡资格。
 * 资格只看本轮是否安排了补测场次、是否有待补测的有效补测预约：
 *  - pending：本轮补测场次中有尚未结束的有效补测预约（reserved/checked_in），直到该场次结束；
 *  - eligible：本轮可见的补测场次里有可预约名额（补测只在这些专门场次开放）；
 *  - no_session：本轮补测场次尚不可约（未开放/已满/未安排）；
 *  - closed：本轮补测场次已全部结束（入口隐藏）；
 *  - ineligible：免测成绩不参加补考 / 历史成绩未关联轮次。
 * 不限次数：不返回 attemptsUsed/attemptsLimit，前端自动隐藏次数。
 */
export async function retestForReport(c: SqlClient, studentId: string, row: Row): Promise<RetestEligibility> {
  if (String(row.source || 'import') === 'exempt') return {status: 'ineligible', reasonText: '免测成绩不参加补考'}
  const roundId = row.batch_round_id ? String(row.batch_round_id) : ''
  if (!roundId) return {status: 'ineligible', reasonText: '该成绩未关联体测轮次，暂不能预约补测'}
  // 待补测：本轮补测场次中尚未结束的有效补测预约（已签到也算，直到该场次结束）。
  const pending = (await c.query(
    "SELECT b.id FROM fitness.booking_lifecycle b JOIN fitness.sessions s ON s.id=b.session_id WHERE b.student_id=$1 AND b.round_id=$2 AND s.is_retest AND b.effective_status IN ('reserved','checked_in') AND s.end_at>statement_timestamp() ORDER BY b.created_at DESC,b.id DESC LIMIT 1",
    [studentId, roundId])).rows[0]
  if (pending) return {status: 'pending', reasonText: '已预约补测，请按预约时间到场', pendingBookingId: String(pending.id)}
  // 本轮该学生可见的补测场次：是否还可预约、是否尚未结束。
  const sessions = (await c.query(
    `SELECT s.id,
       (s.state='open' AND (s.booking_open_at IS NULL OR s.booking_open_at<=statement_timestamp())
         AND CASE WHEN s.booking_deadline>statement_timestamp() THEN vis.remaining>0
                  ELSE s.end_at>statement_timestamp() AND vis.backfill>0 END) AS bookable,
       (s.end_at>statement_timestamp()) AS upcoming
     FROM fitness.sessions s
     CROSS JOIN LATERAL (
       SELECT coalesce(sum(sia.remaining),0)::bigint AS remaining, coalesce(sum(sia.backfill_remaining),0)::bigint AS backfill
       FROM fitness.session_items si
       JOIN fitness.session_item_attendance sia ON sia.session_id=si.session_id AND sia.item_code=si.item_code
       JOIN fitness.booking_projects bp ON bp.code=si.item_code
       WHERE si.session_id=s.id AND (bp.sex='all' OR bp.sex=(SELECT sex FROM fitness.students WHERE id=$3))
     ) vis
     WHERE s.round_id=$1 AND s.is_retest AND ${sessionEligibility('$2')}`,
    [roundId, studentId, studentId])).rows as Array<{id: string; bookable: boolean; upcoming: boolean}>
  if (sessions.some(s => s.bookable === true)) return {status: 'eligible', reasonText: '本次体测可申请补测，请在补测时段内预约'}
  if (sessions.some(s => s.upcoming === true)) return {status: 'no_session', reasonText: '补测场次暂无可预约名额（未开放或已约满），请稍后再看'}
  if (sessions.length) return {status: 'closed', reasonText: '本轮补测已结束'}
  return {status: 'no_session', reasonText: '本轮暂未安排补测场次'}
}

/**
 * 给成绩报告附加 retest（按原成绩所在轮次缓存，同一轮次的报告共享同一资格状态）。
 * rows 为 reportSelect 的原始行（含 batch_round_id / batch_kind / source），与 reports 一一对应。
 */
export async function attachRetest<T extends {id: string}>(c: SqlClient, studentId: string, rows: Row[], reports: T[]): Promise<Array<T & {retest?: RetestEligibility}>> {
  const cache = new Map<string, RetestEligibility>()
  return Promise.all(reports.map(async (report, index) => {
    const row = rows[index]
    if (!row || String(row.id) !== String(report.id) || String(row.batch_kind || 'import') === 'retest') return report
    const key = `${row.batch_round_id || ''}|${row.source || ''}`
    let info = cache.get(key)
    if (!info) { info = await retestForReport(c, studentId, row); cache.set(key, info) }
    return {...report, retest: info}
  }))
}
