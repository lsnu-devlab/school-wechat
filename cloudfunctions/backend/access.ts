import { BusinessError } from '../core/errors'
import { isSchool, collegePermissions, type AccessContext, type CollegePermission } from '../../shared/access'
import { campusOfCollege, isCampus } from '../../shared/campus'
import type { Actor } from './models'
import type { SqlClient } from './sql'

export async function loadAccess(c: SqlClient, actor: Actor): Promise<AccessContext> {
  if(actor.roles.includes('super_administrator'))return {level:'system',college:null,permissions:[],campus:null}
  if (isSchool(actor.roles)) return { level: 'school', college: null, permissions: [...collegePermissions], campus: null }
  if (actor.roles.includes('college_administrator')) {
    const row = (await c.query('SELECT college,permissions FROM fitness.college_access WHERE account_id=$1', [actor.accountId])).rows[0]
    const college = row ? String(row.college) : null
    // 缺失范围时不能扩大成全校权限。
    return { level: 'college', college,
      permissions: row ? row.permissions as CollegePermission[] : [],
      campus: campusOfCollege(college) }
  }
  if (actor.roles.includes('checkin_staff')) {
    const row = (await c.query('SELECT campus FROM fitness.staff_campuses WHERE account_id=$1', [actor.accountId])).rows[0]
    return { level: 'staff', college: null, permissions: [], campus: row && isCampus(row.campus) ? row.campus : null }
  }
  return { level: 'student', college: null, permissions: [], campus: null }
}
export function requireCollege(actor: Actor, permission?: CollegePermission): string {
  if (actor.access?.level !== 'college' || !actor.access.college ||
    (permission && !actor.access.permissions.includes(permission))) {
    throw new BusinessError('FORBIDDEN', '未获得本院数据访问权限，请联系学校管理员')
  }
  return actor.access.college
}
