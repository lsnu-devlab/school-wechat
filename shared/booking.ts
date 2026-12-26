export type BackendBookingStatus = 'reserved' | 'checked_in' | 'cancelled' | 'absent' | 'withdrawn'
export const studentCancellationLimit = 3
export const emergencyCancellationSessionLimit = 1000
export const checkInGraceMs = 15 * 60 * 1000
export const checkInDeadline = (startAt: number, endAt: number, backfillAt = startAt) =>
  Math.min(endAt, Math.max(startAt, backfillAt) + checkInGraceMs)
/** 两个预约时段是否重叠：同一时段只允许一条有效预约（不同场次时间重叠同样拒绝）。 */
export const timeRangesOverlap = (aStart: number, aEnd: number, bStart: number, bEnd: number) =>
  aStart < bEnd && bStart < aEnd
export interface SessionRecord {
  id: string
  roundId: string
  startAt: number
  endAt: number
  bookingDeadline: number
  bookingOpenAt?: number
  cancelUntil: number
  capacity: number
  state: 'open' | 'paused' | 'closed'
  /** 补测场次：只在专门补测时段开放，普通场次不出现补考选项（#76）。 */
  isRetest?: boolean
}
export interface BookingRecord {
  id: string
  studentId: string
  roundId: string
  sessionId: string
  status: BackendBookingStatus
  credentialHash: string
  credentialCiphertext?: string
  backfillAt?: number
  cancelReason?: 'student' | 'timeout'
  /** 补测预约关联的原成绩；普通预约为空。 */
  retestReportId?: string
  version: number
  createdAt: number
  updatedAt: number
}
export interface MutationResult {
  booking: BookingRecord
  credential: string | null
}
export interface StudentActor {
  accountId: string
  studentId: string
}
export interface BookingEvent {
  id: string
  bookingId: string
  actorId: string
  action: 'create' | 'cancel' | 'reschedule' | 'withdraw' | 'absent'
  fromSessionId: string | null
  toSessionId: string
  occurredAt: number
}
