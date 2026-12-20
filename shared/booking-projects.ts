import { scoreItems } from './score-browser'

// 项目预约接口接入前，复用体测项目编码作为模拟项目目录。
export const bookingProjects = scoreItems
export const bookingProjectCodes = scoreItems.map((item) => item.id)
// 项目筛选中的整场值，仅匹配升级前未记录项目的旧整场预约。
export const wholeSessionProject = 'whole'

export function isBookingProjectCode(value: string): boolean {
  return bookingProjectCodes.includes(value)
}

export function bookingProjectName(code: string): string {
  return scoreItems.find((item) => item.id === code)?.name ?? code
}
