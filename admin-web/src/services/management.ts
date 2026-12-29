import { callCloud } from './cloud-client'
import type { AccountPage, ReportRevision, ReportRevisionInput, ManagementReadService, PageQuery, PageResult, CollegeReportRow, CollegeOverview, RetestCoverageQuery, RetestCoveragePage } from '../../../shared/administration'
import type { AccountAccessInput } from '../../../shared/access'
import type {College} from '../../../shared/colleges'
import type {StatisticsQuery,StatisticsResult,ProjectUsageQuery,ProjectUsageResult} from '../../../shared/statistics'
import type { ResultBatch } from './admin'
export interface Round { id:string; name:string; academicYear:string; sequence:number;windowVersion:number;opens:string|null;closes:string|null;reviewUntil:string|null }
type ReadResult<K extends keyof ManagementReadService> = Awaited<ReturnType<ManagementReadService[K]>>
export const managementService = {
  getAccountStudentPage:(query:PageQuery)=>callCloud<ReadResult<'getStudentPage'>>('auth','getAccountStudentPage',[query]),
  getStudentClassPage:(query:PageQuery & {college?:string})=>callCloud<PageResult<{college:string;className:string;students:number}>>('admin','getStudentClassPage',[query]),
  getStatistics:(query:StatisticsQuery,exporting=false)=>callCloud<StatisticsResult>('admin',exporting?'exportStatistics':'getStatistics',[query]),
  getProjectUsage:(query:ProjectUsageQuery)=>callCloud<ProjectUsageResult>('admin','getProjectUsage',[query]),
  getRetestCoveragePage:(query:RetestCoverageQuery)=>callCloud<RetestCoveragePage>('admin','getRetestCoveragePage',[query]),
  getColleges:()=>callCloud<College[]>('admin','getColleges'),
  saveCollege:(input:{id?:string;version?:number;name:string})=>callCloud<{id:string;name:string}>('admin','saveCollege',[input]),
  getCollegeClassPage:(query:PageQuery)=>callCloud<PageResult<{className:string;students:number}>>('admin','getCollegeClassPage',[query]),
  getCollegeOverview:()=>callCloud<CollegeOverview>('admin','getCollegeOverview'),
  getCollegeReportPage:(query:PageQuery & {academicYear?:string;className?:string},exporting=false)=>callCloud<PageResult<CollegeReportRow>>('admin',exporting?'exportCollegeReportPage':'getCollegeReportPage',[query]),
  setAccountAccess:(input:AccountAccessInput)=>callCloud<{id:string;version:number}>('auth','setAccountAccess',[input]),
  getOverview: (campus?:string) => callCloud<ReadResult<'getOverview'>>('admin','getOverview',campus?[{campus}]:[]),
  getStudentPage: (query:PageQuery & {college?:string;className?:string}) => callCloud<ReadResult<'getStudentPage'>>('admin','getStudentPage',[query]),
  getSessionPage: (query:PageQuery & {state?:string;date?:string;campus?:string;isRetest?:boolean}) => callCloud<ReadResult<'getSessionPage'>>('admin','getSessionPage',[query]),
  getResultBatchPage: (query:PageQuery & {published?:boolean}) => callCloud<ReadResult<'getResultBatchPage'>>('admin','getResultBatchPage',[query]),
  getResultBatch: (id:string) => callCloud<ResultBatch>('admin','getResultBatch',[id]),
  setExemptWindow:(input:{id:string;version:number;opens:string;closes:string;reviewUntil:string})=>callCloud('admin','setExemptWindow',[input]),
  getRounds: () => callCloud<Round[]>('admin','getRounds'),
  createRound: (input:{name:string;academicYear:string;sequence:number}) => callCloud<Round>('admin','createRound',[input]),
  getAccounts: (query:{page:number;pageSize:number;search?:string;kind?:'managers'|'students'}) => callCloud<AccountPage>('auth','getAccounts',[query]),
  provisionAccount: (input:{username:string;password:string;studentId?:string;role?:string;college?:string;permissions?:AccountAccessInput['permissions'];campus?:AccountAccessInput['campus']}) => callCloud('auth','provisionAccount',[input]),
  linkAccount: (accountId:string,uid:string,version:number) => callCloud('auth','linkAccount',[{accountId,uid,version}]),
  resetPassword: (id:string,password:string) => callCloud('auth','resetPassword',[id,password]),
  setDisabled: (id:string,disabled:boolean,version:number) => callCloud('auth','setAccountDisabled',[id,disabled,version]),
  reviseReport: (input:ReportRevisionInput) => callCloud<ResultBatch>('admin','reviseReport',[{...input,responseScope:'report'}]),
  getRevisions: (id:string) => callCloud<ReportRevision[]>('admin','getReportRevisions',[id]),
}
