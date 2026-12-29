import type { BookingEvent, BookingRecord, MutationResult, SessionRecord } from '../../shared/booking'

export interface IdempotentResult {
  fingerprint: string
  result: MutationResult
}
/** 场次项目名额的实时占用（与 session_item_attendance 视图同口径）。 */
export interface SessionItemUsage {
  itemCode: string
  capacity: number
  occupied: number
  remaining: number
  backfillRemaining: number
}
/** 补测预约要覆盖的原成绩：必须属于该学生且所在批次已发布。 */
export interface RetestReport {
  id: string
  /** 原成绩所在轮次（补测场次须同轮次）；历史批次可能为空。 */
  roundId: string | null
  source: 'import' | 'exempt'
}
export interface BookingTransaction {
  // 此接口的所有操作必须在同一事务连接执行。锁持有到提交/回滚。
  lockRequest(accountId: string, action: string, requestId: string): Promise<void>
  lockStudent(studentId: string): Promise<void>
  lockSessions(ids: string[]): Promise<void>
  assertEligible(studentId:string,sessionId:string):Promise<void>
  now(): Promise<number>
  getRequest(key: string): Promise<IdempotentResult | null>
  putRequest(key: string, response: IdempotentResult): Promise<void>
  getSession(id: string): Promise<SessionRecord | null>
  getBooking(id: string, forUpdate?: boolean): Promise<BookingRecord | null>
  /** 本轮全部有效预约（按创建时间正序）。项目预约允许同轮多条、不同场次。 */
  findActiveBookings(studentId: string, roundId: string): Promise<BookingRecord[]>
  /** 任意轮次的预约时段冲突，忽略已失效预约和正在改约的原单。 */
  overlappingBooking(studentId: string, target: SessionRecord, excludeId?: string): Promise<string | null>
  /** 学生档案性别；缺失时为 null，不能预约项目场次。 */
  studentSex(studentId: string): Promise<'male' | 'female' | null>
  /** 补测报告（原成绩）；不存在、不属于该学生或未发布时为 null。 */
  getRetestReport(studentId: string, reportId: string): Promise<RetestReport | null>
  /** 场次已配置的项目名额；空数组表示旧整场场次。 */
  getSessionItemUsage(sessionId: string): Promise<SessionItemUsage[]>
  /** 预约单包含的项目编码；旧整场预约为空数组。 */
  getBookingItemCodes(bookingId: string): Promise<string[]>
  insertBookingItems(bookingId: string, itemCodes: string[]): Promise<void>
  hasApprovedExemption(studentId: string, roundId: string): Promise<boolean>
  countOccupied(sessionId: string): Promise<number>
  backfillRemaining(sessionId: string): Promise<number>
  countStudentCancellations(studentId: string, roundId: string): Promise<number>
  expireBooking(bookingId: string): Promise<void>
  insertBooking(booking: BookingRecord): Promise<void>
  updateBooking(booking: BookingRecord, expectedVersion: number): Promise<void>
  appendEvent(event: BookingEvent): Promise<void>
}
export interface BookingStore {
  // 回调成功后原子提交；抛错回滚业务、事件、幂等记录。不得在回调外提交部分写入。
  transaction<T>(work: (tx: BookingTransaction) => Promise<T>): Promise<T>
}
export interface Issuer {
  id(): string
  // 实际适配器必须用服务端高熵凭证和 SHA-256 摘要。
  credential(): { value: string; hash: string; encrypted?: string }
}
