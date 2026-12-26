import type { AdminRole } from './auth'
import type { AccessContext } from './access'
import type { FitnessReport, TestItem } from '../miniprogram/models/fitness'
import type { ResultBatch, AdminSession, AdminStudent } from '../miniprogram/admin/models'

export interface SchoolAccount {
  id: string
  username: string
  uid: string | null
  disabled: boolean
  version: number
  studentId: string | null
  studentNo: string | null
  studentName: string | null
  roles: AdminRole[]
  access?: AccessContext
}
export interface AccountPageQuery { page: number; pageSize: number; search?: string; kind?:'managers'|'students' }
export interface AccountPage { items: SchoolAccount[]; total: number; page: number; pageSize: number }
export interface ReportRevisionInput {
  reportId: string
  batchVersion: number
  reason: string
  items: {
    id: string
    status: TestItem['status']
    value: number | null
    review?: { score: number; bonus: number }
  }[]
}
export interface ReportRevision {
  id: string
  reportId: string
  actorId: string
  reason: string
  occurredAt: string
  before: FitnessReport
  after: FitnessReport
  /** 修订来源：revise 人工修订；retest 补测成绩发布自动覆盖（#76）。 */
  source?: 'revise' | 'retest'
}
/** 成绩覆盖记录（#76）：补测成绩发布时自动写入的修订（report_revisions.source='retest'）。 */
export interface RetestCoverageQuery { page: number; pageSize: number; date?: string; project?: string; search?: string; college?: string }
export interface RetestCoverageChange {
  code: string; name: string
  beforeValue: number | null; afterValue: number | null
  beforeScore: number | null; afterScore: number | null
  beforeStatus: string; afterStatus: string
}
export interface RetestCoverageRow {
  id: string; reportId: string; occurredAt: string; actor: string; reason: string; batchName: string
  student: { id: string; name: string; studentNo: string; college: string; className: string }
  /** 覆盖日期（上海时区）与原成绩测试日期。 */
  date: string; testDate: string
  totalBefore: number | null; totalAfter: number | null; gradeBefore: string; gradeAfter: string
  changed: RetestCoverageChange[]
}
export interface RetestCoveragePage {
  items: RetestCoverageRow[]; total: number; page: number; pageSize: number
  filters: { dates: string[]; projects: { code: string; name: string }[] }
}
export interface CleanupCounts { importJobs: number; importRows: number; idempotencyRequests: number }
export interface PageQuery { page:number; pageSize:number; search?:string }
export interface PageResult<T> { items:T[]; total:number }
export interface CollegeReportRow { student: AdminStudent; report: FitnessReport }
export interface CollegeOverview {
  college: string
  students: number | null
  reports: number | null
  failed: number | null
}
export interface ManagementReadService {
  getStudentClassPage(query:PageQuery & {college?:string}):Promise<PageResult<{college:string;className:string;students:number}>>
  getStudentPage(query:PageQuery & {college?:string;className?:string}):Promise<PageResult<AdminStudent> & {colleges:string[]}>
  getSessionPage(query:PageQuery & {state?:string;date?:string;campus?:string}):Promise<PageResult<AdminSession>>
  getResultBatchPage(query:PageQuery & {published?:boolean}):Promise<PageResult<ResultBatch & {recordCount:number}>>
  getResultBatch(id:string):Promise<ResultBatch>
  getOverview(query?:{campus?:string}):Promise<{
    day:string;booked:number;signed:number;pending:number;pendingBatches:number
    sessions:AdminSession[];colleges:{name:string;count:number}[]
  }>
}
export interface AdministrationService {
  reviseReport(input: ReportRevisionInput): Promise<ResultBatch>
  getReportRevisions(reportId: string): Promise<ReportRevision[]>
  cleanupExpired(input: { limit?: number }): Promise<CleanupCounts>
}
