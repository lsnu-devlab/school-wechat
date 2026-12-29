import {emitSystemNotice,studentReceivers} from './system-events'
import { BusinessError } from '../core/errors'
import type { BookingStore, BookingTransaction, IdempotentResult } from '../core/ports'
import type { BookingRecord } from '../../shared/booking'
import { bookingProjectVenue } from '../../shared/booking-projects'
import { hash } from './crypto'
import {sessionEligibility} from './colleges'
export type Row = Record<string, unknown>
export interface SqlResult { rows: Row[]; rowCount: number | null }
export interface SqlClient {
  query(text: string, values?: unknown[]): Promise<SqlResult>
  release(): void
}
export interface SqlPool { connect(): Promise<SqlClient> }
export const millis = (value: unknown) => typeof value === 'number' ? value : value instanceof Date ? value.getTime() : Date.parse(String(value))
export function bookingRecord(row: Row): BookingRecord {
  return {
    id: String(row.id), studentId: String(row.student_id), roundId: String(row.round_id),
    sessionId: String(row.session_id), status: row.status as BookingRecord['status'],
    credentialHash: String(row.credential_hash), credentialCiphertext: row.credential_ciphertext ? String(row.credential_ciphertext) : undefined,
    ...(row.backfill_at ? { backfillAt: millis(row.backfill_at) } : {}),
    ...(row.cancel_reason ? { cancelReason: row.cancel_reason as BookingRecord['cancelReason'] } : {}),
    ...(row.retest_report_id ? { retestReportId: String(row.retest_report_id) } : {}),
    version: Number(row.version), createdAt: millis(row.created_at), updatedAt: millis(row.updated_at),
  }
}
function sqlError(error: unknown): never {
  const row = error as { code?: string; constraint?: string }
  if (row.code === '23505') {
    if (row.constraint === 'bookings_active_student_session_uq') throw new BusinessError('DUPLICATE_BOOKING', '该时段已有有效预约')
    if (row.constraint === 'students_student_no_key') throw new BusinessError('CONFLICT', '学号重复或已在学生名单中')
    throw new BusinessError('CONFLICT', '记录已存在或身份已关联，请刷新核实')
  }
  if (['23503','23514','22P02','22003','22007','22008'].includes(row.code || ''))
    throw new BusinessError('INVALID_ARGUMENT', '数据无效或关联记录不存在')
  throw error
}
export async function transaction<T>(pool: SqlPool, work: (client: SqlClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const client = await pool.connect()
    try {
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
      const result = await work(client)
      await client.query('COMMIT')
      return result
    } catch (error) {
      await client.query('ROLLBACK')
      const code = (error as {code?: string}).code
      if (attempt < 2 && (code === '40001' || code === '40P01')) continue
      return sqlError(error)
    } finally { client.release() }
  }
}
export async function read<T>(pool: SqlPool, work: (client: SqlClient) => Promise<T>): Promise<T> {
  const client = await pool.connect()
  try { return await work(client) } finally { client.release() }
}
export async function dbNow(client: SqlClient) {
  return Number((await client.query('SELECT extract(epoch FROM clock_timestamp()) * 1000 AS now')).rows[0].now)
}
export async function lockStudent(client: SqlClient, id: string) {
  const result = await client.query('SELECT id FROM fitness.students WHERE id=$1 FOR UPDATE', [id])
  if (!result.rows.length) throw new BusinessError('NOT_FOUND', '学生不存在')
}
export async function lockSessions(client: SqlClient, ids: string[]) {
  // 串行化场次写入，同时允许超时审计为场次外键取得 KEY SHARE 锁。
  for (const id of [...new Set(ids)].sort())
    await client.query('SELECT id FROM fitness.sessions WHERE id=$1 FOR NO KEY UPDATE', [id])
}
export async function expireBookings(client: SqlClient, bookingId?: string) {
  const result = await client.query(`
    WITH due AS (
      SELECT b.id,l.checkin_deadline
      FROM fitness.booking_lifecycle l JOIN fitness.bookings b ON b.id=l.id
      WHERE b.status='reserved' AND b.version=l.version AND l.effective_cancel_reason='timeout'
        ${bookingId ? 'AND b.id=$1' : ''}
      ORDER BY l.checkin_deadline,b.id
      ${bookingId ? 'FOR UPDATE OF b' : 'LIMIT 1000 FOR UPDATE OF b SKIP LOCKED'}
    ), expired AS (
      UPDATE fitness.bookings b SET status='cancelled',cancel_reason='timeout',version=b.version+1,updated_at=due.checkin_deadline
      FROM due WHERE b.id=due.id
      RETURNING b.id,b.session_id,b.updated_at
    )
    INSERT INTO fitness.booking_events(id,booking_id,action,from_session_id,to_session_id,occurred_at)
    SELECT gen_random_uuid(),id,'timeout',session_id,session_id,updated_at FROM expired
  `, bookingId ? [bookingId] : [])
  return result.rowCount || 0
}
/** 学校消息里的项目摘要：项目名（各自场地）。旧整场预约为空字符串。 */
export async function bookingItemSummary(client: SqlClient, bookingId: string): Promise<string> {
  const rows = (await client.query(`
    SELECT bp.name, bp.category, s.campus, s.location
    FROM fitness.booking_items bi
    JOIN fitness.booking_projects bp ON bp.code = bi.item_code
    JOIN fitness.bookings b ON b.id = bi.booking_id
    JOIN fitness.sessions s ON s.id = b.session_id
    WHERE bi.booking_id = $1 ORDER BY bp.sort_order`, [bookingId])).rows
  return rows.map(r => `${r.name}（${bookingProjectVenue(r.campus ? String(r.campus) : '', r.category as 'indoor' | 'outdoor', String(r.location || ''))}）`).join('、')
}
export function createPgBookingStore(pool: SqlPool, cipher: { seal(value:string):string; open(value:string):string }): BookingStore {
  return { transaction: work => transaction(pool, async client => {
    const tx: BookingTransaction = {
      async lockRequest(accountId, action, requestId) {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
          [JSON.stringify([accountId,action,requestId])])
      },
      lockStudent: id => lockStudent(client,id),
      lockSessions: ids => lockSessions(client,ids),
      async assertEligible(studentId,sessionId){
        if(!(await client.query('SELECT s.id FROM fitness.sessions s WHERE s.id=$2 AND '+sessionEligibility('$1'),[studentId,sessionId])).rows.length)throw new BusinessError('FORBIDDEN','该场次不面向你的学院、年级或校区开放')
        const permit=(await client.query(`SELECT s.booking_window_id, h.student_id IS NOT NULL AS reserved
          FROM fitness.sessions s LEFT JOIN fitness.booking_window_reservations h
            ON h.window_id=s.booking_window_id AND h.student_id=$1 AND h.cancelled_at IS NULL
          WHERE s.id=$2`,[studentId,sessionId])).rows[0]
        if(permit?.booking_window_id&&permit.reserved!==true)
          throw new BusinessError('BOOKING_STATE_CONFLICT','请先预约该项目所属的一级场次')
      },
      now: () => dbNow(client),
      async getRequest(key) {
        const [accountId,action,requestId] = JSON.parse(key) as string[]
        const row = (await client.query(
          'SELECT request_hash,response FROM fitness.idempotency_requests WHERE account_id=$1 AND operation=$2 AND request_id=$3',
          [accountId,action,requestId])).rows[0]
        if (!row) return null
        const saved = row.response as { encrypted?: string }
        if (typeof saved.encrypted !== 'string') throw new BusinessError('INTERNAL_ERROR','历史幂等记录需安全迁移')
        return JSON.parse(cipher.open(saved.encrypted)) as IdempotentResult
      },
      async putRequest(key, response) {
        const [accountId,action,requestId] = JSON.parse(key) as string[]
        await client.query(
          "INSERT INTO fitness.idempotency_requests(account_id,operation,request_id,request_hash,response,expires_at) VALUES($1,$2,$3,$4,$5,clock_timestamp()+interval '7 days')",
          [accountId,action,requestId,hash(response.fingerprint),JSON.stringify({encrypted:cipher.seal(JSON.stringify(response))})])
      },
      async getSession(id) {
        const row = (await client.query('SELECT * FROM fitness.sessions WHERE id=$1',[id])).rows[0]
        return row ? {id:String(row.id),roundId:String(row.round_id),startAt:millis(row.start_at),endAt:millis(row.end_at),
          bookingDeadline:millis(row.booking_deadline),cancelUntil:millis(row.cancel_until),
          ...(row.booking_open_at?{bookingOpenAt:millis(row.booking_open_at)}:{}),
          capacity:Number(row.capacity),state:row.state as 'open'|'paused'|'closed',
          isRetest:Boolean(row.is_retest),bookingWindowId:row.booking_window_id?String(row.booking_window_id):undefined} : null
      },
      async getBooking(id, forUpdate = false) {
        const row = (await client.query('SELECT * FROM fitness.bookings WHERE id=$1'+(forUpdate?' FOR UPDATE':''),[id])).rows[0]
        return row ? bookingRecord(row) : null
      },
      async findActiveBookings(studentId, roundId) {
        const rows = (await client.query("SELECT * FROM fitness.bookings WHERE student_id=$1 AND round_id=$2 AND status IN ('reserved','checked_in') ORDER BY created_at,id", [studentId, roundId])).rows
        return rows.map(bookingRecord)
      },
      async overlappingBooking(studentId, target, excludeId) {
        const row = (await client.query(
          `SELECT b.id FROM fitness.booking_lifecycle b JOIN fitness.sessions s ON s.id=b.session_id
           WHERE b.student_id=$1 AND ($4::uuid IS NULL OR b.id<>$4)
             AND b.effective_status IN ('reserved','checked_in','entered')
             AND s.end_at>statement_timestamp() AND s.start_at<$3 AND s.end_at>$2
           ORDER BY s.start_at,b.id LIMIT 1`,
          [studentId,new Date(target.startAt),new Date(target.endAt),excludeId||null])).rows[0]
        return row ? String(row.id) : null
      },
      async studentSex(studentId) {
        const row = (await client.query('SELECT sex FROM fitness.students WHERE id=$1', [studentId])).rows[0]
        return row && (row.sex === 'male' || row.sex === 'female') ? row.sex : null
      },
      async getRetestReport(studentId, reportId) {
        const row = (await client.query("SELECT f.id,f.source,b.round_id FROM fitness.fitness_reports f JOIN fitness.result_batches b ON b.id=f.batch_id WHERE f.id=$1 AND f.student_id=$2 AND b.published AND b.kind<>'retest'", [reportId, studentId])).rows[0]
        return row ? { id: String(row.id), roundId: row.round_id ? String(row.round_id) : null, source: row.source === 'exempt' ? 'exempt' : 'import' } : null
      },
      async getSessionItemUsage(sessionId) {
        const rows = (await client.query('SELECT item_code,capacity,occupied_count,remaining,backfill_remaining FROM fitness.session_item_attendance WHERE session_id=$1 ORDER BY item_code', [sessionId])).rows
        return rows.map(r => ({
          itemCode: String(r.item_code), capacity: Number(r.capacity), occupied: Number(r.occupied_count),
          remaining: Number(r.remaining), backfillRemaining: Number(r.backfill_remaining),
        }))
      },
      async getBookingItemCodes(bookingId) {
        const rows = (await client.query('SELECT item_code FROM fitness.booking_items WHERE booking_id=$1', [bookingId])).rows
        return rows.map(r => String(r.item_code))
      },
      async insertBookingItems(bookingId, itemCodes) {
        if (!itemCodes.length) return
        await client.query('INSERT INTO fitness.booking_items(booking_id,item_code) SELECT $1, unnest($2::text[])', [bookingId, itemCodes])
      },
      async hasApprovedExemption(studentId,roundId) {
        return (await client.query("SELECT 1 FROM fitness.exempt_applications WHERE student_id=$1 AND round_id=$2 AND status='approved'",[studentId,roundId])).rows.length>0
      },
      async countOccupied(id) {
        return Number((await client.query('SELECT occupied_count FROM fitness.session_attendance WHERE session_id=$1',[id])).rows[0].occupied_count)
      },
      async backfillRemaining(id) {
        return Number((await client.query('SELECT backfill_remaining FROM fitness.session_attendance WHERE session_id=$1',[id])).rows[0].backfill_remaining)
      },
      async countStudentCancellations(studentId, roundId) {
        return Number((await client.query("SELECT count(*) AS n FROM fitness.bookings WHERE student_id=$1 AND round_id=$2 AND cancel_reason='student'", [studentId,roundId])).rows[0].n)
      },
      async expireBooking(id) {
        await expireBookings(client, id)
      },
      async insertBooking(b) {
        await client.query('INSERT INTO fitness.bookings(id,student_id,round_id,session_id,status,credential_hash,credential_ciphertext,created_at,updated_at,backfill_at,retest_report_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
          [b.id,b.studentId,b.roundId,b.sessionId,b.status,b.credentialHash,b.credentialCiphertext,new Date(b.createdAt),new Date(b.updatedAt),
            b.backfillAt === undefined ? null : new Date(b.backfillAt),b.retestReportId ?? null])
      },
      async updateBooking(b, expectedVersion) {
        const result = await client.query('UPDATE fitness.bookings SET session_id=$2,status=$3,credential_hash=$4,credential_ciphertext=$5,version=version+1,updated_at=$6,backfill_at=$8,cancel_reason=$9 WHERE id=$1 AND version=$7',
          [b.id,b.sessionId,b.status,b.credentialHash,b.credentialCiphertext,new Date(b.updatedAt),expectedVersion,
            b.backfillAt === undefined ? null : new Date(b.backfillAt),b.cancelReason])
        if (!result.rowCount) throw new BusinessError('VERSION_CONFLICT','预约已变更，请刷新')
      },
      async appendEvent(e) {
        await client.query('INSERT INTO fitness.booking_events(id,booking_id,actor_id,action,from_session_id,to_session_id,occurred_at) VALUES($1,$2,$3,$4,$5,$6,$7)',
          [e.id,e.bookingId,e.actorId,e.action,e.fromSessionId,e.toSessionId,new Date(e.occurredAt)])
        const b=(await client.query('SELECT student_id FROM fitness.bookings WHERE id=$1',[e.bookingId])).rows[0]
        if(b){
          const summary=await bookingItemSummary(client,e.bookingId)
          await emitSystemNotice(client,{actorId:e.actorId,key:'booking-event:'+e.id,kind:'booking',title:({create:'体测预约成功',reschedule:'体测预约已改约',cancel:'体测预约已取消',withdraw:'体测预约状态已更新',absent:'原预约已逾期'})[e.action],body:'您的体测预约状态已更新，请在预约记录中查看最新安排。'+(summary?'预约项目：'+summary+'。':''),destination:{page:'bookings',bookingId:e.bookingId,studentId:String(b.student_id)},recipientSql:studentReceivers,values:[b.student_id]})
        }
      },
    }
    return work(tx)
  }) }
}
