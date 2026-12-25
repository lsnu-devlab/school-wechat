import type { BookingStatus, FitnessReport, Student } from '../models/fitness'

export type SessionState = 'open' | 'paused' | 'closed'
export interface SessionInput {
  collegeIds?: string[]
  collegeYears?: number[]
  bookingOpenAt?: string | null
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
}
export interface AdminSession extends SessionInput {
  id: string
  version: number
  booked: number
  checkedIn: number
  entered: number
  completed: number
}
export interface AdminStudent extends Student {
  major?: string
  sex: 'male' | 'female'
  collegeYear: 1 | 2 | 3 | 4
}
export interface AdminBooking {
  id: string
  sessionId: string
  student: AdminStudent
  credential: string
  status: BookingStatus
  version: number
  checkedInAt?: string
  /** 预约项目字段：旧整场预约不返回这两个字段 */
  itemCode?: string
  itemName?: string
}
export interface BookingPageQuery {
  sessionId?: string
  search?: string
  attendance?: 'all' | 'pending' | 'signed'
  campus?: string
  /** 项目筛选：不传或 all 为全部，whole 为旧整场，其余为项目编码 */
  itemCode?: string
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
}
export interface ImportMeta {
  roundId: string
  name: string
  academicYear: string
  date: string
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
