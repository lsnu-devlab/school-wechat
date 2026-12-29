import type { BookingStatus, FitnessReport, Student } from '../models/fitness'

export type SessionState = 'open' | 'paused' | 'closed'
/** 场次项目名额配置：选了哪些项目、每项名额多少。 */
export interface SessionItemInput {
  itemCode: string
  capacity: number
}
export interface AdminSessionItem {
  code: string
  name: string
  category: 'indoor' | 'outdoor'
  venue: string
  capacity: number
  occupied: number
  remaining: number
}
export interface SessionInput {
  collegeIds?: string[]
  collegeYears?: number[]
  bookingOpenAt?: string | null
  bookingWindowId?: string
  roundId?: string
  title: string
  date: string
  startTime: string
  endTime: string
  location: string
  campus?: string
  capacity: number
  state: SessionState
  cancelUntil?: string
  bookingDeadline: string
  checkInDeadline: string
  /** 配置后的场次按项目独立名额预约；不传或为空表示旧整场场次。 */
  items?: SessionItemInput[]
  /** 补测场次（#76）：只在专门补测时段开放，须按项目设置名额；其他场次不开放补考选项。 */
  isRetest?: boolean
}
export interface AdminSession extends Omit<SessionInput, 'items'> {
  id: string
  version: number
  booked: number
  checkedIn: number
  entered: number
  completed: number
  items?: AdminSessionItem[]
}
export interface AdminStudent extends Student {
  major?: string
  sex: 'male' | 'female'
  collegeYear: 1 | 2 | 3 | 4
}
export interface AdminBookingItem {
  code: string
  name: string
  venue: string
}
export interface AdminBooking {
  admissionSession?: AdminSession
  id: string
  sessionId: string
  student: AdminStudent
  credential: string
  status: BookingStatus
  version: number
  checkedInAt?: string
  items?: AdminBookingItem[]
  /** 预约项目字段（旧单项目口径兼容字段；多项目预约以 items 为准） */
  itemCode?: string
  itemName?: string
}
/** 签到异常记录（#75）：只追加记录，不改变签到状态。 */
export interface CheckinException {
  id: string
  bookingId: string
  sessionId: string
  reason: string
  createdAt: string
  student: { name: string; studentNo: string; college: string; className: string }
  handledBy: string
  session: { title: string; date: string }
}
export interface CheckinExceptionPage {
  items: CheckinException[]
  total: number
  page: number
  pageSize: number
}
export interface BookingPageQuery {
  sessionId?: string
  search?: string
  attendance?: 'all' | 'pending' | 'signed'
  /** 项目筛选：项目编码、'whole'（旧整场）或 'all'。 */
  itemCode?: string
  /** 仅学院账号：传别院会被拒绝。 */
  college?: string
  /** 学校账号按校区筛选（'苏稽校区' / '海棠校区'）；不传为全部。 */
  campus?: string
  page: number
  pageSize: number
}
export interface BookingPage {
  sessions?:AdminSession[]
  items: AdminBooking[]
  total: number
  page: number
  pageSize: number
}
export type BookingAction = 'checkin' | 'cancel'
export interface ResultRecord {
  student: AdminStudent
  report: FitnessReport
}
export interface ResultBatch {
  id: string
  name: string
  academicYear: string
  date: string
  published: boolean
  version: number
  records: ResultRecord[]
  /** 批次类型：import 普通成绩；exempt 免测认定；retest 补测成绩（发布后覆盖原成绩并写覆盖记录，不单独出现在学生成绩列表）。 */
  kind?: 'import' | 'exempt' | 'retest'
}
export interface ImportMeta {
  roundId: string
  name: string
  academicYear: string
  date: string
  /** 导入补测成绩（#76）：发布时覆盖同一学生原成绩并写修订历史；默认普通成绩。 */
  kind?: 'import' | 'retest'
}
export interface ImportRow {
  line: number
  studentNo: string
  name: string
  errors: string[]
  record: ResultRecord | null
}
export interface ImportPreview {
  token: string
  rows: ImportRow[]
  valid: number
  invalid: number
}
export interface AdminService {
  getSessions(): Promise<AdminSession[]>
  getSession(id: string): Promise<AdminSession>
  saveSession(
    input: SessionInput,
    id?: string,
    version?: number,
  ): Promise<AdminSession>
  setSessionState(
    id: string,
    state: SessionState,
    version: number,
  ): Promise<AdminSession>
  getBookings(sessionId?: string): Promise<AdminBooking[]>
  getBookingPage(query: BookingPageQuery): Promise<BookingPage>
  findCredential(credential: string): Promise<AdminBooking>
  changeBooking(
    id: string,
    action: BookingAction,
    version: number,
  ): Promise<AdminBooking>
  getStudents(): Promise<AdminStudent[]>
  updateStudents(
    ids: string[],
    patch: { college: string; className: string },
  ): Promise<AdminStudent[]>
  importStudents(csv: string): Promise<number>
  getResultBatches(): Promise<ResultBatch[]>
  setPublished(
    id: string,
    published: boolean,
    version: number,
  ): Promise<ResultBatch>
  previewImport(csv: string, meta: ImportMeta): Promise<ImportPreview>
  confirmImport(token: string): Promise<ResultBatch>
}
