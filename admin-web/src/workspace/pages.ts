import Automation from '../views/Automation.vue'
import HealthAlerts from '../views/HealthAlerts.vue'
import HealthArchives from '../views/HealthArchives.vue'
import {
  CalendarIcon,
  ChartBarIcon,
  UserIcon,
  FileImportIcon,
  HomeIcon,
  ViewListIcon,
} from 'tdesign-icons-vue-next'
import AccessLogs from '../views/AccessLogs.vue'
import Accounts from '../views/Accounts.vue'
import AiSettings from '../views/AiSettings.vue'
import Notifications from '../views/Notifications.vue'
import Feedback from '../views/Feedback.vue'
import Overview from '../views/Overview.vue'
import Sessions from '../views/Sessions.vue'
import Bookings from '../views/Bookings.vue'
import Students from '../views/Students.vue'
import Results from '../views/Results.vue'
import ImportResults from '../views/ImportResults.vue'
import CollegeReports from '../views/StudentScores.vue'
import CollegeStatistics from '../views/CollegeStatistics.vue'
import RetestCoverage from '../views/RetestCoverage.vue'
import Colleges from '../views/Colleges.vue'
import {defineAsyncComponent} from 'vue'
const Statistics=defineAsyncComponent(()=>import('../views/ReportsWorkspace.vue'))
import type {AccessContext} from '../../../shared/access'
import Exemptions from '../views/Exemptions.vue'

export const pages = [
  {id:'automation',title:'自动通知',icon:ViewListIcon,component:Automation,cacheName:'AutomationPage'},
  {id:'health-alerts',title:'异常预警',icon:ViewListIcon,component:HealthAlerts,cacheName:'HealthAlertsPage'},
  {id:'health-archives',title:'学年档案',icon:ViewListIcon,component:HealthArchives,cacheName:'HealthArchivesPage'},
  {id:'access-logs',title:'访问日志',icon:ViewListIcon,component:AccessLogs,cacheName:'AccessLogsPage'},
  {id:'college-statistics',title:'本院体测统计',icon:ChartBarIcon,component:CollegeStatistics,cacheName:'CollegeStatisticsPage'},
  {id:'ai-settings',title:'模型配置',icon:ChartBarIcon,component:AiSettings,cacheName:'AiSettingsPage'},
  {id:'feedback',title:'学生反馈',icon:ViewListIcon,component:Feedback,cacheName:'FeedbackPage'},
  {id:'notifications',title:'消息中心',icon:ViewListIcon,component:Notifications,cacheName:'NotificationsPage'},
  {id:'statistics',title:'体测统计',icon:ChartBarIcon,component:Statistics,cacheName:'StatisticsPage'},
  {id:'retest-coverage',title:'成绩覆盖记录',icon:ChartBarIcon,component:RetestCoverage,cacheName:'RetestCoveragePage'},
  {id:'colleges',title:'学院管理',icon:UserIcon,component:Colleges,cacheName:'CollegesPage'},
  {id:'college-reports',title:'本院体测成绩',icon:ChartBarIcon,component:CollegeReports,cacheName:'StudentScoresPage'},
  {id:'accounts',title:'账号管理',icon:UserIcon,component:Accounts,cacheName:'AccountsPage'},
  {
    id: 'overview',
    title: '工作概览',
    icon: HomeIcon,
    component: Overview,
    cacheName: 'OverviewPage',
  },
  {
    id: 'sessions',
    title: '场次配置',
    icon: CalendarIcon,
    component: Sessions,
    cacheName: 'SessionsPage',
  },
  {
    id: 'bookings',
    title: '预约查询',
    icon: ViewListIcon,
    component: Bookings,
    cacheName: 'BookingsPage',
  },
  {
    id: 'students',
    title: '学生名单',
    icon: UserIcon,
    component: Students,
    cacheName: 'StudentsPage',
  },
  {
    id: 'results',
    title: '成绩管理',
    icon: ChartBarIcon,
    component: Results,
    cacheName: 'ResultsPage',
  },
  {
    id: 'import',
    title: '成绩导入',
    icon: FileImportIcon,
    component: ImportResults,
    cacheName: 'ImportPage',
  },
  {
    id: 'exemptions',
    title: '免测审核',
    icon: ViewListIcon,
    component: Exemptions,
    cacheName: 'ExemptionsPage',
  },
] as const
export type PageId = (typeof pages)[number]['id']
export function canOpenPage(id:PageId,access:AccessContext|null):boolean {
  if(access?.level==='system')return ['overview','accounts','ai-settings','access-logs','automation'].includes(id)
  if(['accounts','ai-settings','access-logs','automation'].includes(id))return false
  if(access?.level==='school')return id!=='college-statistics'&&id!=='college-reports'
  if(access?.level!=='college')return false
  return id==='health-alerts'||(id==='health-archives'&&access.permissions.includes('reports.view'))||id==='exemptions'||id==='notifications'||id==='overview'||(id==='students'&&access.permissions.includes('students.view'))||(id==='bookings'&&access.permissions.includes('students.view'))||(['college-reports','college-statistics','retest-coverage'].includes(id)&&access.permissions.includes('reports.view'))
}
export function isPageId(value: unknown): value is PageId {
  return pages.some((page) => page.id === value)
}
