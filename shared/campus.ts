// 校区口径来自学院确认：海棠校区室内外项目都在北校区操场，不区分场地；
// 苏稽校区室内项目在文体中心一楼、室外项目在田径场。项目预约按「校区 + 项目类别」取场地。
export const CAMPUSES = ['海棠校区', '苏稽校区'] as const
export type Campus = typeof CAMPUSES[number]
export type VenueCategory = 'indoor' | 'outdoor'
export const CAMPUS_VENUES: Record<Campus, Record<VenueCategory | 'all', string>> = {
  '海棠校区': { indoor: '北校区操场', outdoor: '北校区操场', all: '北校区操场' },
  '苏稽校区': { indoor: '文体中心一楼', outdoor: '田径场', all: '文体中心一楼 / 田径场' },
}
export function campusVenue(campus: Campus, category?: VenueCategory): string {
  return CAMPUS_VENUES[campus][category || 'all']
}
// 兼容旧调用：整场展示沿用场地汇总口径。
export const CAMPUS_LOCATIONS: Record<Campus, string> = {
  '海棠校区': CAMPUS_VENUES['海棠校区'].all,
  '苏稽校区': CAMPUS_VENUES['苏稽校区'].all,
}
// 学院与校区为一对一映射；学院管理员的数据范围取本学院的校区。
export const COLLEGE_CAMPUSES: Record<string, Campus> = {
  '生命科学学院': '苏稽校区',
  '新能源材料与化学学院': '苏稽校区',
  '物理与光电工程学院': '苏稽校区',
  '体育学院': '苏稽校区',
  '音乐学院': '苏稽校区',
  '马克思主义学院': '苏稽校区',
  '文学与历史文化学院': '苏稽校区',
  '外国语学院': '苏稽校区',
  '食品工程与营养科学学院': '苏稽校区',
  '教育科学学院': '苏稽校区',
  '特殊教育学院': '海棠校区',
  '新闻与传媒学院': '海棠校区',
  '旅游与地理科学学院': '海棠校区',
  '法学与公共管理学院': '海棠校区',
  '经济管理学院': '海棠校区',
  '美术与设计学院': '海棠校区',
  '数学与统计学院': '海棠校区',
  '人工智能与机器人学院': '海棠校区',
  '智能控制与低空技术学院': '海棠校区',
}
export function isCampus(value: unknown): value is Campus {
  return typeof value === 'string' && (CAMPUSES as readonly string[]).includes(value)
}
export function campusOfCollege(college: string | null | undefined): Campus | null {
  return college ? COLLEGE_CAMPUSES[college] || null : null
}
