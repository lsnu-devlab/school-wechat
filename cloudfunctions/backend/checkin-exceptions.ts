import {randomUUID} from 'node:crypto'
import {BusinessError} from '../core/errors'
import {read, transaction, type SqlPool} from './sql'
import {object, text, uuid, integer, bad} from './validation'
import {staffCampus} from './access'
import type {Actor} from './models'

/**
 * 签到异常登记（#75）：只追加记录，不修改预约或签到状态。
 * 现场教师只能对本校区（staffCampus）的预约登记；学校管理员不限校区。
 */
export function createCheckinExceptions(pool: SqlPool) {
  return {
    async add(actor: Actor, input: unknown) {
      const q = object(input)
      const bookingId = uuid(q.bookingId)
      const reason = text(q.reason, 200)
      if (reason.length < 2) bad('请填写异常原因（2—200 字）')
      const campus = staffCampus(actor)
      return transaction(pool, async c => {
        const row = (await c.query(
          'SELECT b.id,b.student_id,b.session_id,s.campus FROM fitness.bookings b JOIN fitness.sessions s ON s.id=b.session_id WHERE b.id=$1 FOR UPDATE OF b',
          [bookingId])).rows[0]
        if (!row) throw new BusinessError('NOT_FOUND', '预约不存在')
        if (campus && row.campus && row.campus !== campus) throw new BusinessError('NOT_FOUND', '预约不存在或不在负责校区')
        const id = randomUUID()
        const inserted = (await c.query(
          'INSERT INTO fitness.checkin_exceptions(id,booking_id,session_id,student_id,reason,handled_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING created_at',
          [id, bookingId, row.session_id, row.student_id, reason, actor.accountId])).rows[0]
        await c.query('INSERT INTO fitness.admin_events(id,actor_id,action,target_id) VALUES($1,$2,$3,$4)',
          [randomUUID(), actor.accountId, 'checkin_exception', bookingId])
        return { id, bookingId, sessionId: String(row.session_id), reason, createdAt: new Date(String(inserted.created_at)).toISOString() }
      })
    },
    async page(actor: Actor, input: unknown) {
      const q = object(input)
      const page = integer(q.page === undefined ? 1 : q.page, 1, 100000)
      const pageSize = integer(q.pageSize === undefined ? 20 : q.pageSize, 1, 100)
      const sessionId = q.sessionId ? uuid(q.sessionId) : null
      const campus = staffCampus(actor)
      return read(pool, async c => {
        const filter = ' FROM fitness.checkin_exceptions e JOIN fitness.students st ON st.id=e.student_id JOIN fitness.accounts a ON a.id=e.handled_by JOIN fitness.sessions s ON s.id=e.session_id WHERE ($1::uuid IS NULL OR e.session_id=$1) AND ($2::text IS NULL OR EXISTS(SELECT 1 FROM fitness.sessions x WHERE x.id=e.session_id AND (x.campus=$2 OR x.campus=\'\')))'
        const params = [sessionId, campus || null]
        const total = Number((await c.query('SELECT count(*) AS n' + filter, params)).rows[0].n)
        const rows = (await c.query(
          'SELECT e.id,e.booking_id,e.session_id,e.reason,e.created_at,st.name AS student_name,st.student_no,st.college,st.class_name,a.subject AS handler,s.title AS session_title,(s.start_at AT TIME ZONE \'Asia/Shanghai\')::date::text AS session_date' +
          filter + ' ORDER BY e.created_at DESC,e.id DESC LIMIT $3 OFFSET $4', [...params, pageSize, (page - 1) * pageSize])).rows
        return {
          items: rows.map(r => ({
            id: String(r.id), bookingId: String(r.booking_id), sessionId: String(r.session_id), reason: String(r.reason),
            createdAt: new Date(String(r.created_at)).toISOString(),
            student: { name: String(r.student_name), studentNo: String(r.student_no), college: String(r.college), className: String(r.class_name) },
            handledBy: String(r.handler), session: { title: String(r.session_title), date: String(r.session_date) },
          })),
          total, page, pageSize,
        }
      })
    },
  }
}
