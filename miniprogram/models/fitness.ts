/** 前端业务契约；数据字段及身份核验方式待与后端共同确认。 */
export type BookingStatus = 'reserved' | 'checked_in' | 'entered' | 'completed' | 'cancelled' | 'absent' | 'withdrawn'
export type SlotStatus = 'open' | 'full' | 'closed' | 'paused'
export interface Student {
  id: string
  name: string
  studentNo: string
  college: string
  className: string
  campus?: string
}
/** 场次内本人可见的一个预约项目：苏稽按室内/室外分属两个场地，海棠统一北校区操场。 */
export interface SlotItem {
  code: string
  name: string
  category: 'indoor' | 'outdoor'
  venue: string
  capacity: number
  remaining: number
}
/** 已预约项目及其场地；旧整场预约没有此字段。 */
export interface BookingItem {
  code: string
  name: string
  category?: 'indoor' | 'outdoor'
  venue: string
}
export interface TestSlot {
  id: string
  startAt: string
  endAt: string
  cancelUntil: string
  roundId: string
  date: string
  time: string
  location: string
  campus?: string
  remaining: number
  capacity: number
  status: SlotStatus
  statusText: string
  bookingDeadline: string
  checkInDeadline: string
  backfill?: boolean
  /** 补测场次（#76）：只在专门补测时段开放，普通场次没有该标记。 */
  isRetest?: boolean
  /** 项目场次返回本人（按性别）可预约的项目；旧整场场次没有此字段。 */
  items?: SlotItem[]
}
/** 场次页返回的本人本轮有效预约摘要（含项目名），供列表提示与二级页禁用已约项目。 */
export interface ActiveBookingBrief {
  id: string
  slotId: string
  roundId: string
  date: string
  time: string
  startAt: string
  endAt: string
  retest: boolean
  items: { code: string; name: string }[]
}
/** 场次列表（getSlotBrowser）返回结构；activeBookings 为 #74 二级预约交互新增。 */
export interface SlotBrowserResult {
  items: (TestSlot & { activeBookingId?: string })[]
  total: number
  page: number
  pageSize: number
  calendar: Pick<TestSlot, 'date' | 'status' | 'remaining'>[]
  months: { first?: string; last?: string }
  date: string
  booking: Booking | null
  bookingId: string
  activeBookings?: ActiveBookingBrief[]
}
export interface Booking {
  id: string
  slotId: string
  roundName: string
  date: string
  time: string
  location: string
  status: BookingStatus
  statusText: string
  credential: string
  notice: string
  emergencyReason?: string
  cancelReason?: 'timeout'
  cancelRemaining?: number
  startAt?: string
  checkInDeadline?: string
  actions: { cancel: boolean; reschedule: boolean; abandon: boolean }
  /** 本次预约选中的项目及各自场地；旧整场预约没有此字段。 */
  items?: BookingItem[]
  /** 补测预约（#76）：由成绩页补考入口提交，关联原成绩。 */
  retest?: boolean
}
export interface TestItem {
  scoreSource?: 'school_review'
  reviewReason?: string
  reviewBonus?: number
  id: string
  name: string
  value: number | null
  unit: string
  score: number | null
  status: 'measured' | 'missing' | 'exempt' | 'pending'
  statusText: string
}
/**
 * 成绩的群体对照数据（可选）。
 *
 * 这些不是单次体测本身的内容，而是「跟同龄人比怎么样」，
 * 由后端按批次统计后下发。没有时页面隐藏对应区块，不显示假数据。
 */
export interface ReportBaseline {
  /** 同龄中位数，key 是项目 id（height/weight/bmi/vital/...） */
  medians?: Record<string, number>
  /** 排名百分位：数值表示「前百分之几」，越小越靠前 */
  ranks?: {
    class?: number
    grade?: number
    school?: number
    city?: number
    province?: number
  }
  /** 与上一次体测相比的总分变化，正数是进步 */
  delta?: number
}

/**
 * 补考资格状态：后端给什么，前端就显示什么。
 * 前端不自己算「能不能补考」，规则全在后端（issue #52）。
 */
export type RetestStatus =
  | 'eligible'    // 有资格，可以去预约
  | 'pending'     // 已经约了，等待补测
  | 'ineligible'  // 没资格
  | 'no_session'  // 有资格但暂时没有场次
  | 'closed'      // 入口已关闭

/** 一条补考资格信息，整体挂在成绩报告上，可能不存在 */
export interface RetestEligibility {
  status: RetestStatus
  /** 直接展示给学生的话，后端写好 */
  reasonText: string
  /** 已经用掉的补考次数；规则未确认前允许后端不下发，页面自动隐藏次数 */
  attemptsUsed?: number
  /** 最多允许几次；规则未确认前允许后端不下发 */
  attemptsLimit?: number
  /** pending 时用来找到那张预约单 */
  pendingBookingId?: string
}

export interface FitnessReport {
  source?: 'import' | 'exempt'
  scoringVersion?: string
  sex?: 'male' | 'female'
  collegeYear?: 1 | 2 | 3 | 4
  id: string
  academicYear: string
  batch: string
  date: string
  totalScore: number | null
  grade: string
  updatedAt: string
  items: TestItem[]
  /** 群体对照数据；后端未提供时页面自动隐藏相关区块 */
  baseline?: ReportBaseline
  /** 补考资格；后端没下发时，页面当它不存在，不显示入口 */
  retest?: RetestEligibility
}
export interface ResultQuery { academicYear?: string }
export interface MutationContext { requestId: string }
export interface BookingInput extends MutationContext { slotId: string; itemCodes?: string[]; retestReportId?: string }
export interface BookingChange extends BookingInput { bookingId: string }
export interface BindingInput { studentNo: string; name: string }
export interface IdentityService {
  getStudent(): Promise<Student | null>
  bindStudent(input: BindingInput): Promise<Student>
}
export interface AppointmentService {
  getSlots(): Promise<TestSlot[]>
  getSlot(id: string): Promise<TestSlot>
  getBookings(query?:{status?:'active';slotId?:string}): Promise<Booking[]>
  getBooking(id: string): Promise<Booking>
  createBooking(input: BookingInput): Promise<Booking>
  cancelBooking(id: string, context: MutationContext): Promise<Booking>
  rescheduleBooking(input: BookingChange): Promise<Booking>
  abandonBooking(id: string, context: MutationContext): Promise<Booking>
}
export interface ResultService {
  getReports(query?: ResultQuery): Promise<FitnessReport[]>
  getReport(id: string): Promise<FitnessReport>
}
