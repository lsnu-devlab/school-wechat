import type { Campus } from './campus'
// 业务角色与数据范围分别建模；administrator 沿用已有学校账号标识。
export const collegePermissions = ['students.view', 'reports.view', 'reports.export'] as const
export type CollegePermission = typeof collegePermissions[number]
export const permissionLabels: Record<CollegePermission, string> = {
  'students.view': '查看本院学生名单',
  'reports.view': '查看本院体测成绩',
  'reports.export': '导出本院体测成绩',
}
export interface AccessContext {
  level: 'system' | 'school' | 'college' | 'staff' | 'student'
  college: string | null
  permissions: CollegePermission[]
  /** 学院管理员取本学院校区；现场签到人员取绑定的唯一校区；学校/系统为 null 表示不限。 */
  campus?: Campus | null
}
export interface AccountAccessInput {
  accountId: string
  version: number
  role: 'administrator' | 'college_administrator' | 'checkin_staff' | null
  college?: string
  permissions?: CollegePermission[]
  campus?: Campus
}
export function isSchool(roles: readonly string[]): boolean {
  return roles.some(role => role === 'administrator' || role === 'super_administrator')
}
