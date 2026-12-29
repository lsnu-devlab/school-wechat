// 仅用于本地测试：串行 copy-on-write 事务。不能证明 PostgreSQL 多连接锁行为。
const { structuredClone } = globalThis
const { checkInDeadline } = require('../../dist/.build/shared/booking')
exports.createMemoryStore = (sessions, clock) => {
  let state = { sessions: structuredClone(sessions), bookings: [], items: [], events: [], requests: {}, students: {}, retestReports: [] }
  let queue = Promise.resolve()
  const store = {
    snapshot: () => structuredClone(state),
    setStudentSex(studentId, sex) { state.students[studentId] = sex },
    /** 测试用：登记一份已发布的原成绩（补测预约需携带其 id）。 */
    setRetestReport(studentId, report) { state.retestReports.push({ studentId, source: 'import', roundId: null, ...report }) },
    transaction(work) {
      const pending = queue.then(async () => {
        const draft = structuredClone(state)
        const isExpired = (booking, session) => booking.status === 'reserved' &&
          clock() >= checkInDeadline(session.startAt, session.endAt, booking.backfillAt)
        const isOccupied = (booking, session) => booking.status !== 'cancelled' &&
          !(session.items?.length && booking.status === 'withdrawn') && !isExpired(booking, session)
        const tx = {
          async lockRequest() {},
          async lockStudent() {},
          async lockSessions() {},
          async now() { return clock() },
          async getRequest(key) { return structuredClone(draft.requests[key] || null) },
          async putRequest(key, response) { draft.requests[key] = structuredClone(response) },
          async getSession(id) { return structuredClone(draft.sessions.find(x => x.id === id) || null) },
          async assertEligible() {},
          async getBooking(id) { return structuredClone(draft.bookings.find(x => x.id === id) || null) },
          async findActiveBookings(studentId, roundId) {
            return structuredClone(draft.bookings.filter(x => x.studentId === studentId &&
              x.roundId === roundId && ['reserved', 'checked_in'].includes(x.status))
              .sort((a, b) => a.createdAt - b.createdAt || String(a.id).localeCompare(String(b.id))))
          },
          async overlappingBooking(studentId, target, excludeId) {
            return draft.bookings.find(b => {
              const s = draft.sessions.find(row => row.id === b.sessionId)
              return s && b.studentId === studentId && b.id !== excludeId &&
                ['reserved', 'checked_in', 'entered'].includes(b.status) && !isExpired(b, s) &&
                s.endAt > clock() && s.startAt < target.endAt && target.startAt < s.endAt
            })?.id || null
          },
          async studentSex(studentId) { return draft.students[studentId] || null },
          async getRetestReport(studentId, reportId) {
            const row = draft.retestReports.find(r => r.studentId === studentId && r.id === reportId)
            return row ? { id: row.id, roundId: row.roundId ?? null, source: row.source || 'import' } : null
          },
          async getSessionItemUsage(sessionId) {
            const session = draft.sessions.find(x => x.id === sessionId)
            return (session.items || []).map(def => {
              const rows = draft.items.filter(i => i.itemCode === def.itemCode).map(i => ({
                item: i, booking: draft.bookings.find(b => b.id === i.bookingId),
              })).filter(x => x.booking && x.booking.sessionId === sessionId)
              const occupied = rows.filter(x => isOccupied(x.booking, session)).length
              const released = rows.filter(x => x.booking.backfillAt === undefined &&
                (isExpired(x.booking, session) || x.booking.cancelReason === 'timeout' ||
                  (['cancelled','withdrawn'].includes(x.booking.status) && x.booking.updatedAt >= session.bookingDeadline))).length
              const used = rows.filter(x => x.booking.backfillAt !== undefined && isOccupied(x.booking, session)).length
              return { itemCode: def.itemCode, capacity: def.capacity, occupied,
                remaining: def.capacity - occupied,
                backfillRemaining: Math.max(0, Math.min(def.capacity - occupied, released - used)) }
            })
          },
          async getBookingItemCodes(bookingId) {
            return draft.items.filter(i => i.bookingId === bookingId).map(i => i.itemCode)
          },
          async insertBookingItems(bookingId, itemCodes) {
            for (const itemCode of itemCodes) draft.items.push({ bookingId, itemCode })
          },
          async hasApprovedExemption() { return false },
          async countOccupied(sessionId) {
            const session = draft.sessions.find(x => x.id === sessionId)
            return draft.bookings.filter(x => x.sessionId === sessionId && isOccupied(x, session)).length
          },
          async backfillRemaining(sessionId) {
            const session = draft.sessions.find(x => x.id === sessionId)
            const bookings = draft.bookings.filter(x => x.sessionId === sessionId)
            const released = bookings.filter(x => x.backfillAt === undefined &&
              (isExpired(x, session) || x.cancelReason === 'timeout' ||
                (x.status === 'cancelled' && x.updatedAt >= session.bookingDeadline))).length
            const used = bookings.filter(x => x.backfillAt !== undefined && isOccupied(x, session)).length
            return Math.max(0, Math.min(session.capacity - await tx.countOccupied(sessionId), released - used))
          },
          async countStudentCancellations(studentId, roundId) {
            return draft.bookings.filter(x => x.studentId === studentId && x.roundId === roundId && x.cancelReason === 'student').length
          },
          async expireBooking(bookingId) {
            const booking = draft.bookings.find(x => x.id === bookingId)
            const session = draft.sessions.find(x => x.id === booking.sessionId)
            if (isExpired(booking, session)) {
              const deadline = checkInDeadline(session.startAt, session.endAt, booking.backfillAt)
              Object.assign(booking, { status: 'cancelled', cancelReason: 'timeout', version: booking.version + 1, updatedAt: deadline })
              draft.events.push({bookingId, action:'timeout', occurredAt:deadline})
            }
          },
          async insertBooking(booking) { draft.bookings.push(structuredClone(booking)) },
          async updateBooking(booking, expectedVersion) {
            const index = draft.bookings.findIndex(x => x.id === booking.id && x.version === expectedVersion)
            if (index < 0) throw new Error('test store: version conflict')
            draft.bookings[index] = structuredClone(booking)
          },
          async appendEvent(event) { draft.events.push(structuredClone(event)) },
        }
        const result = await work(tx)
        state = draft
        return structuredClone(result)
      })
      queue = pending.then(() => {}, () => {})
      return pending
    },
  }
  return store
}
