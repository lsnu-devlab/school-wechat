import type { AppointmentService, ResultService, AdminService } from './frontend'
import type { MutationResult } from './booking'
import type { BackendAuthService, TestRound } from './auth'
import type { AdminContact } from '../miniprogram/models/support'
import type { AdministrationService, ManagementReadService,PageQuery,PageResult } from './administration'
import type {College} from './colleges'
import type { ExemptService } from './exemption'
import type {FeedbackService} from './feedback'
import type {ScoreQuery,ScorePage,ScoreDetail} from './score-browser'
import type {NotificationService} from './notifications'

// 推导而非复制 Service 的所有方法签名，避免前端修改后契约静默漂移。
type Methods<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => Promise<infer R>
    ? { args: A; result: R }
    : never
}
export interface ServiceContracts {
  auth: Methods<BackendAuthService & NotificationService & FeedbackService & { getAdminContact(): Promise<AdminContact> }>
  appointment: Methods<AppointmentService & Pick<ExemptService, 'getExemptRounds' | 'submitExemption' | 'withdrawExemption' | 'getMyExemptions'>>
  fitness: Methods<ResultService>
  admin: Methods<AdminService & AdministrationService & ManagementReadService & Pick<ExemptService, 'getExemptionPage' | 'getExemptionDetail' | 'reviewExemption'> & {
    exportStatistics(query:import('./statistics').StatisticsQuery):Promise<import('./statistics').StatisticsResult>
    getStudentScorePage(query:ScoreQuery):Promise<ScorePage>
    exportStudentScorePage(query:ScoreQuery):Promise<ScorePage>
    getStudentScoreDetail(query:{id:string;page:number;pageSize:number}):Promise<ScoreDetail>
    getStudentScoreClassPage(query:PageQuery):Promise<PageResult<{college:string;className:string;students:number}>>
    getStudentScoreBatchPage(query:PageQuery):Promise<PageResult<{id:string;name:string;date:string;published:boolean}>>
    getColleges():Promise<College[]>
    saveCollege(input:{id?:string;version?:number;name:string}):Promise<{id:string;name:string}>
    createRound(input: { name: string; academicYear: string; sequence?: number }): Promise<TestRound>
    getRounds(): Promise<TestRound[]>
    setAdminContact(input: AdminContact): Promise<AdminContact>
  }>
  checkin: Pick<Methods<AdminService>, 'findCredential' | 'changeBooking'>
}
export type AppointmentCommand =
  | { action: 'createBooking'; input: { slotId: string; requestId: string; itemCodes?: string[]; retestReportId?: string } }
  | { action: 'cancelBooking' | 'abandonBooking'; input: {
      bookingId: string; requestId: string; expectedVersion?: number
    } }
  | { action: 'rescheduleBooking'; input: {
      bookingId: string; slotId: string; requestId: string; expectedVersion?: number
    } }
export interface AppointmentMutationContract {
  request: AppointmentCommand
  response: MutationResult
}
