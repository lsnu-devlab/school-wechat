// 预约项目目录（2026-12-23 学院确认口径）。
// 与成绩评分项 scoreItems 不是同一份字典：预约目录含身高、体重两个独立项目，
// 并按性别区分引体向上/仰卧起坐、1000 米跑/800 米跑，同时带室内外场地类别。
import { campusVenue, isCampus, type VenueCategory } from './campus'

export type ProjectSex = 'male' | 'female'
export type ProjectAudience = 'all' | ProjectSex

export interface BookingProject {
  code: string
  name: string
  /** 该预约项目面向的性别；'all' 表示男女都可预约。 */
  sex: ProjectAudience
  /** 苏稽校区的场地类别：室内在文体中心一楼，室外在田径场；海棠不区分场地。 */
  category: VenueCategory
  /** 对应成绩页的测量项编码（height/weight/.../run800/run1000）。 */
  scoreCode: string
  order: number
}

export const BOOKING_PROJECTS: readonly BookingProject[] = [
  { code: 'height', name: '身高', sex: 'all', category: 'indoor', scoreCode: 'height', order: 1 },
  { code: 'weight', name: '体重', sex: 'all', category: 'indoor', scoreCode: 'weight', order: 2 },
  { code: 'vital', name: '肺活量', sex: 'all', category: 'indoor', scoreCode: 'vital', order: 3 },
  { code: 'jump', name: '立定跳远', sex: 'all', category: 'indoor', scoreCode: 'jump', order: 4 },
  { code: 'reach', name: '坐位体前屈', sex: 'all', category: 'indoor', scoreCode: 'reach', order: 5 },
  { code: 'situp', name: '仰卧起坐', sex: 'female', category: 'indoor', scoreCode: 'situp', order: 6 },
  { code: 'pullup', name: '引体向上', sex: 'male', category: 'outdoor', scoreCode: 'pullup', order: 7 },
  { code: 'sprint', name: '50米跑', sex: 'all', category: 'outdoor', scoreCode: 'sprint', order: 8 },
  { code: 'run800', name: '800米跑', sex: 'female', category: 'outdoor', scoreCode: 'run800', order: 9 },
  { code: 'run1000', name: '1000米跑', sex: 'male', category: 'outdoor', scoreCode: 'run1000', order: 10 },
]

export const BOOKING_PROJECT_CODES: readonly string[] = BOOKING_PROJECTS.map((item) => item.code)

const byCode = new Map(BOOKING_PROJECTS.map((item) => [item.code, item]))

export function isBookingProjectCode(value: unknown): value is string {
  return typeof value === 'string' && byCode.has(value)
}

export function findBookingProject(code: unknown): BookingProject | undefined {
  return typeof code === 'string' ? byCode.get(code) : undefined
}

export function bookingProjectName(code: string): string {
  return byCode.get(code)?.name ?? code
}

/** 按性别得到本人可见的预约项目（按展示顺序）。性别缺失时没有可见项目。 */
export function projectsForSex(sex: ProjectSex | null | undefined): BookingProject[] {
  if (sex !== 'male' && sex !== 'female') return []
  return BOOKING_PROJECTS.filter((item) => item.sex === 'all' || item.sex === sex)
    .slice()
    .sort((a, b) => a.order - b.order)
}

export function projectAppliesTo(code: string, sex: ProjectSex | null | undefined): boolean {
  const item = byCode.get(code)
  if (!item || (sex !== 'male' && sex !== 'female')) return false
  return item.sex === 'all' || item.sex === sex
}

/**
 * 项目场地：苏稽按室内/室外取两个场地，海棠统一北校区操场。
 * 未设校区的旧场次回退到场次自身地点，保持旧数据可读。
 */
export function bookingProjectVenue(
  campus: string | null | undefined,
  category: VenueCategory,
  fallback = '',
): string {
  if (isCampus(campus)) return campusVenue(campus, category)
  return fallback || ''
}

/**
 * 兼容 #80 合并后的旧引用：整场筛选值（多项目模型中即「没有 booking_items 的旧整场预约」）。
 */
export const wholeSessionProject = 'whole'
/** 兼容旧导出名（#80 合并兼容）：预约项目目录；同时带旧占位实现使用的 `id`（与 code 相同）字段。 */
export const bookingProjects = BOOKING_PROJECTS.map(item => ({...item, id: item.code}))
export const bookingProjectCodes = BOOKING_PROJECT_CODES
