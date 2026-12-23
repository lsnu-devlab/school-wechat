import { randomUUID } from 'node:crypto'
import { BusinessError } from '../core/errors'
import { transaction, read, type SqlPool, type SqlClient } from './sql'
import { object, text, uuid, integer, bad } from './validation'
import { systemAdministrator, student, type Actor } from './models'
import type { WechatIdentity } from './index'
import type { AuthProvider, PlatformSession } from '../../shared/platform-auth'
import type { AccountPage, SchoolAccount } from '../../shared/administration'
import { createLoginLimit } from './login-limit'
import { loadAccess } from './access'
import { collegePermissions, type CollegePermission } from '../../shared/access'
import { campusOfCollege, isCampus, type Campus } from '../../shared/campus'

export function schoolUsername(value:unknown):string {
  const username=text(value,24)
  if(!/^[A-Za-z0-9][A-Za-z0-9._-]{4,23}$/.test(username))bad('账号须为5至24位字母、数字或 ._-，并以字母或数字开头')
  return username
}
export function schoolPassword(value:unknown):string {
  if(typeof value!=='string'||value.length<10||value.length>32)bad('密码长度应为10至32位')
  const groups=[/[a-z]/.test(value),/[A-Z]/.test(value),/[0-9]/.test(value),/[^A-Za-z0-9]/.test(value)].filter(Boolean).length
  if(!/^[A-Za-z0-9]/.test(value)||groups<3)bad('密码须以字母或数字开头，并包含至少三类字符')
  return value
}
export function createAuth(pool:SqlPool,scope:string,provider:AuthProvider) {
  const loginLimit = createLoginLimit(pool, scope)
  function grantInput(value: Record<string, unknown>) {
    const role=value.role ?? null
    if(role!==null&&(typeof role!=='string'||!['administrator','college_administrator','checkin_staff'].includes(role)))bad('管理角色无效')
    if(role!=='college_administrator') {
      if(value.college || (Array.isArray(value.permissions)&&value.permissions.length))bad('仅学院管理员可以设置学院范围')
      if(role!=='checkin_staff' && value.campus!==undefined && value.campus!==null && value.campus!=='')bad('仅现场签到人员可以设置负责校区')
      let campus:Campus|null=null
      if(role==='checkin_staff' && value.campus!==undefined && value.campus!==null && value.campus!=='') {
        if(!isCampus(value.campus))bad('请选择有效的负责校区')
        campus=value.campus
      }
      return {role,college:null,permissions:[] as CollegePermission[],campus}
    }
    const college=text(value.college,60)
    if(value.campus!==undefined && value.campus!==null && value.campus!=='')bad('学院校区由学院对应关系确定')
    if(!Array.isArray(value.permissions)||value.permissions.some(p=>!collegePermissions.includes(p as CollegePermission)))bad('请选择有效的学院权限')
    const permissions=[...new Set(value.permissions)] as CollegePermission[]
    if(permissions.includes('reports.export')&&!permissions.includes('reports.view'))bad('导出成绩必须同时具有查看成绩权限')
    return {role,college,permissions,campus:null as Campus|null}
  }
  async function validateCollege(c:SqlClient,college:string|null) {
    if(college && !(await c.query('SELECT 1 FROM fitness.colleges WHERE name=$1 FOR SHARE',[college])).rows.length)bad('请选择学院管理中已有的学院')
  }
  async function protectSuperAccount(c:SqlClient,actor:Actor,id:string){
    const target=(await c.query("SELECT 1 FROM fitness.admin_roles WHERE account_id=$1 AND role='super_administrator'",[id])).rows.length>0
    if(target&&!actor.roles.includes('super_administrator'))throw new BusinessError('FORBIDDEN','只有超级管理员可以维护此账号')
  }
  async function actorByUid(uid:string):Promise<Actor>{
    return read(pool,async c=>{
      const row=(await c.query("SELECT a.id,b.student_id FROM fitness.accounts a LEFT JOIN fitness.student_bindings b ON b.account_id=a.id AND b.revoked_at IS NULL WHERE a.cloudbase_uid=$1 AND a.provider_scope=$2 AND a.provider='cloudbase' AND NOT a.disabled",[uid,scope])).rows[0]
      if(!row)throw new BusinessError('FORBIDDEN','该平台账号尚未关联学校名单或已停用，请联系管理员')
      const roles=(await c.query('SELECT role FROM fitness.admin_roles WHERE account_id=$1',[row.id])).rows.map(r=>String(r.role))
      const actor:Actor={accountId:String(row.id),studentId:row.student_id?String(row.student_id):undefined,roles}
      actor.access=await loadAccess(c,actor)
      return actor
    })
  }
  async function getStudent(actor:Actor){
    return read(pool,async c=>{
      if(!actor.studentId)return null
      const row=(await c.query('SELECT * FROM fitness.students WHERE id=$1',[actor.studentId])).rows[0]
      return row?student(row):null
    })
  }
  async function sessionResult(session:PlatformSession,wx?:WechatIdentity){
    try{
      const actor=await actorByUid(session.uid)
      if(wx)await transaction(pool,async c=>{
        await c.query('INSERT INTO fitness.wechat_identities(app_id,open_id,account_id) VALUES($1,$2,$3) ON CONFLICT(app_id,open_id) DO NOTHING',[wx.appId,wx.openId,actor.accountId])
        const row=(await c.query('SELECT account_id FROM fitness.wechat_identities WHERE app_id=$1 AND open_id=$2',[wx.appId,wx.openId])).rows[0]
        if(row.account_id!==actor.accountId)throw new BusinessError('CONFLICT','当前微信已关联其他学校账号')
      })
      return {...session,expiresAt:Date.now()+session.expiresIn*1000,student:await getStudent(actor),roles:actor.roles,access:actor.access}
    }catch(error){await provider.logout(session.accessToken).catch(()=>{});throw error}
  }
  async function cloudUid(c:SqlClient,id:string){
    const row=(await c.query("SELECT cloudbase_uid FROM fitness.accounts WHERE id=$1 AND provider_scope=$2 AND provider='cloudbase'",[id,scope])).rows[0]
    if(!row?.cloudbase_uid)throw new BusinessError('NOT_FOUND','账号尚未关联 CloudBase UID')
    return String(row.cloudbase_uid)
  }
  return {
    async resolve(token:unknown):Promise<Actor>{
      if(typeof token!=='string'||!token||token.length>8192)throw new BusinessError('UNAUTHENTICATED','请先登录')
      const identity=await provider.verify(token)
      return actorByUid(identity.uid)
    },
    async login(args:unknown[],wx?:WechatIdentity){
      const username=schoolUsername(args[0])
      if(typeof args[1]!=='string'||!args[1]||args[1].length>128)bad('请填写账号密码')
      const reservation = await loginLimit.reserve(username)
      let session: PlatformSession
      try {
        session = await provider.login(reservation?.username || username, args[1])
      } catch (error) {
        if (!(error instanceof BusinessError) || error.code !== 'UNAUTHENTICATED') await loginLimit.refund(reservation)
        throw error
      }
      try { await loginLimit.refund(reservation) }
      catch (error) { await provider.logout(session.accessToken).catch(()=>{}); throw error }
      return sessionResult(session,wx)
    },
    async refresh(token:unknown){
      const value=text(token,8192)
      return sessionResult(await provider.refresh(value))
    },
    async logout(token:string){await provider.logout(token);return null},
    getStudent,
    async getAccounts(actor:Actor,input:unknown):Promise<AccountPage>{
      systemAdministrator(actor)
      const q=object(input),page=integer(q.page,1,100000),pageSize=integer(q.pageSize,1,100)
      const search=q.search===undefined?'':typeof q.search==='string'&&q.search.length<=100?q.search.trim():bad()
      if(q.kind!==undefined&&!['managers','students'].includes(String(q.kind)))bad('账号分类无效')
      const kindFilter=q.kind==='managers'?' AND EXISTS(SELECT 1 FROM fitness.admin_roles k WHERE k.account_id=a.id)':q.kind==='students'?' AND NOT EXISTS(SELECT 1 FROM fitness.admin_roles k WHERE k.account_id=a.id)':''
      return read(pool,async c=>{
        const filter=" FROM fitness.accounts a LEFT JOIN fitness.student_bindings b ON b.account_id=a.id AND b.revoked_at IS NULL LEFT JOIN fitness.students s ON s.id=b.student_id WHERE a.provider_scope=$1 AND ($2='' OR position(lower($2) in lower(a.subject))>0 OR position(lower($2) in lower(coalesce(s.student_no,'')||' '||coalesce(s.name,'')))>0)"
        const total=Number((await c.query('SELECT count(*) AS n'+filter+kindFilter,[scope,search])).rows[0].n)
        const rows=(await c.query('SELECT a.id,a.subject,a.cloudbase_uid,a.disabled,a.version,b.student_id,s.student_no,s.name'+filter+kindFilter+' ORDER BY a.created_at,a.id LIMIT $3 OFFSET $4',[scope,search,pageSize,(page-1)*pageSize])).rows
        const roleRows=(await c.query('SELECT account_id,role FROM fitness.admin_roles WHERE account_id=ANY($1::uuid[]) ORDER BY role',[rows.map(r=>r.id)])).rows
        const collegeIds=roleRows.filter(r=>r.role==='college_administrator').map(r=>r.account_id)
        const colleges=collegeIds.length?(await c.query('SELECT account_id,college,permissions FROM fitness.college_access WHERE account_id=ANY($1::uuid[])',[collegeIds])).rows:[]
        const items:SchoolAccount[]=[]
        for(const r of rows){
          const roles=roleRows.filter(x=>x.account_id===r.id).map(x=>x.role as SchoolAccount['roles'][number])
          const college=colleges.find(x=>x.account_id===r.id)
          items.push({id:String(r.id),username:String(r.subject),uid:r.cloudbase_uid?String(r.cloudbase_uid):null,
            disabled:Boolean(r.disabled),version:Number(r.version),studentId:r.student_id?String(r.student_id):null,
            studentNo:r.student_no?String(r.student_no):null,studentName:r.name?String(r.name):null,roles,
            access:roles.includes('college_administrator')&&!roles.some(role=>['administrator','super_administrator'].includes(role))?
              {level:'college',college:college?String(college.college):null,campus:campusOfCollege(college?String(college.college):null),permissions:college?college.permissions as CollegePermission[]:[]}:
              await loadAccess(c,{accountId:String(r.id),roles})})
        }
        return {items,total,page,pageSize}
      })
    },
    async setAccountAccess(actor:Actor,input:unknown){
      systemAdministrator(actor)
      const value=object(input),id=uuid(value.accountId),version=integer(value.version),grant=grantInput(value)
      if(id===actor.accountId)throw new BusinessError('CONFLICT','不能变更当前登录账号的权限')
      return transaction(pool,async c=>{
        const row=(await c.query('SELECT * FROM fitness.accounts WHERE id=$1 AND provider_scope=$2 FOR UPDATE',[id,scope])).rows[0]
        if(!row)throw new BusinessError('NOT_FOUND','学校账号不存在')
        if(Number(row.version)!==version)throw new BusinessError('VERSION_CONFLICT','账号已更新，请刷新后授权')
        if((await c.query("SELECT 1 FROM fitness.admin_roles WHERE account_id=$1 AND role='super_administrator'",[id])).rows.length)throw new BusinessError('FORBIDDEN','超级管理员角色由系统维护，不能在此变更')
        const bound=(await c.query('SELECT 1 FROM fitness.student_bindings WHERE account_id=$1 AND revoked_at IS NULL',[id])).rows.length>0
        if(grant.role==='college_administrator'&&bound)bad('学生账号不能兼任学院管理员，请使用独立教师账号')
        if(!grant.role&&!bound)bad('未关联学生的账号须保留一个管理角色；撤销访问可清空学院权限或停用账号')
        await validateCollege(c,grant.college)
        await c.query('DELETE FROM fitness.college_access WHERE account_id=$1',[id])
        await c.query('DELETE FROM fitness.staff_campuses WHERE account_id=$1',[id])
        await c.query('DELETE FROM fitness.admin_roles WHERE account_id=$1',[id])
        if(grant.role)await c.query('INSERT INTO fitness.admin_roles(account_id,role,granted_by) VALUES($1,$2,$3)',[id,grant.role,actor.accountId])
        if(grant.college)await c.query('INSERT INTO fitness.college_access(account_id,college,permissions) VALUES($1,$2,$3)',[id,grant.college,grant.permissions])
        if(grant.campus)await c.query('INSERT INTO fitness.staff_campuses(account_id,campus,granted_by) VALUES($1,$2,$3)',[id,grant.campus,actor.accountId])
        await c.query('UPDATE fitness.accounts SET version=version+1 WHERE id=$1',[id])
        await c.query("INSERT INTO fitness.admin_events(id,actor_id,action,target_id) VALUES($1,$2,'set_account_access',$3)",[randomUUID(),actor.accountId,id])
        return {id,version:version+1}
      })
    },
    async setAccountDisabled(actor:Actor,accountId:unknown,disabled:unknown,version:unknown){
      systemAdministrator(actor)
      const id=uuid(accountId),expected=integer(version)
      if(typeof disabled!=='boolean')bad()
      if(id===actor.accountId&&disabled)throw new BusinessError('CONFLICT','不能停用当前登录账号')
      return transaction(pool,async c=>{
        const row=(await c.query('SELECT * FROM fitness.accounts WHERE id=$1 AND provider_scope=$2 FOR UPDATE',[id,scope])).rows[0]
        if(!row)throw new BusinessError('NOT_FOUND','学校账号不存在')
        await protectSuperAccount(c,actor,id)
        if(Number(row.version)!==expected)throw new BusinessError('VERSION_CONFLICT','账号已更新，请刷新')
        if(!disabled&&(row.provider!=='cloudbase'||!row.cloudbase_uid))throw new BusinessError('CONFLICT','请先关联平台 UID')
        await c.query('UPDATE fitness.accounts SET disabled=$2,version=version+1 WHERE id=$1',[id,disabled])
        await c.query('INSERT INTO fitness.admin_events(id,actor_id,action,target_id) VALUES($1,$2,$3,$4)',[randomUUID(),actor.accountId,disabled?'disable_account':'enable_account',id])
        return {id,disabled,version:expected+1}
      })
    },
    async resetPassword(actor:Actor,accountId:unknown,newPassword:unknown){
      systemAdministrator(actor)
      const id=uuid(accountId),password=schoolPassword(newPassword)
      const uid=await read(pool,async c=>{await protectSuperAccount(c,actor,id);return cloudUid(c,id)})
      await provider.resetPassword(uid,password)
      await transaction(pool,c=>c.query('INSERT INTO fitness.admin_events(id,actor_id,action,target_id) VALUES($1,$2,$3,$4)',
        [randomUUID(),actor.accountId,'platform_reset_password',id]))
      return null
    },
    async linkAccount(actor:Actor,input:unknown){
      systemAdministrator(actor)
      const value=object(input),id=uuid(value.accountId),uid=text(value.uid,64),version=integer(value.version)
      const remote=await provider.getUser(uid)
      return transaction(pool,async c=>{
        const row=(await c.query('SELECT * FROM fitness.accounts WHERE id=$1 AND provider_scope=$2 FOR UPDATE',[id,scope])).rows[0]
        if(!row)throw new BusinessError('NOT_FOUND','学校账号不存在')
        await protectSuperAccount(c,actor,id)
        if(Number(row.version)!==version)throw new BusinessError('VERSION_CONFLICT','账号已更新，请刷新后关联')
        if(row.subject!==remote.username)throw new BusinessError('CONFLICT','平台用户名与预录账号不一致')
        if(row.cloudbase_uid&&row.cloudbase_uid!==uid)throw new BusinessError('CONFLICT','该学校账号已关联其他平台身份')
        await c.query("UPDATE fitness.accounts SET provider='cloudbase',cloudbase_uid=$2,version=version+1 WHERE id=$1",[id,uid])
        await c.query('INSERT INTO fitness.admin_events(id,actor_id,action,target_id) VALUES($1,$2,$3,$4)',
          [randomUUID(),actor.accountId,'link_platform_uid',id])
        return {id,uid}
      })
    },
    async provision(actor:Actor,input:unknown){
      systemAdministrator(actor)
      const value=object(input),username=schoolUsername(value.username),password=schoolPassword(value.password)
      const person=value.studentId===undefined?null:uuid(value.studentId),grant=grantInput(value),role=grant.role
      if(!person&&!role)bad('账号须关联学生或分配管理角色')
      if(person&&role==='college_administrator')bad('学生账号不能兼任学院管理员，请使用独立教师账号')
      // 本地先保留禁用的预录记录；远端成功后启用。网络错误后可用同一用户名重试。
      const id=await transaction(pool,async c=>{
        await validateCollege(c,grant.college)
        await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['provision:'+scope+':'+username])
        const existing=(await c.query('SELECT * FROM fitness.accounts WHERE provider_scope=$1 AND subject=$2 FOR UPDATE',[scope,username])).rows[0]
        if(existing){
          if(existing.provider!=='cloudbase'||existing.cloudbase_uid||!existing.disabled||Number(existing.version)!==1)throw new BusinessError('CONFLICT','账号已存在，请使用 UID 关联或密码重置')
          const binding=(await c.query('SELECT student_id FROM fitness.student_bindings WHERE account_id=$1 AND revoked_at IS NULL',[existing.id])).rows[0]
          const roles=(await c.query('SELECT role FROM fitness.admin_roles WHERE account_id=$1',[existing.id])).rows.map(r=>r.role)
          if((binding?.student_id||null)!==person||roles.join(',')!==(role||''))throw new BusinessError('CONFLICT','待预录账号的学生或角色不同')
          if(grant.college){
            const saved=(await c.query('SELECT college,permissions FROM fitness.college_access WHERE account_id=$1',[existing.id])).rows[0]
            if(saved?.college!==grant.college||JSON.stringify([...(saved.permissions as string[])].sort())!==JSON.stringify([...grant.permissions].sort()))throw new BusinessError('CONFLICT','待预录账号的学院权限不同')
          }
          if(grant.role==='checkin_staff'&&grant.campus){
            const saved=(await c.query('SELECT campus FROM fitness.staff_campuses WHERE account_id=$1',[existing.id])).rows[0]
            if(saved?.campus!==grant.campus)throw new BusinessError('CONFLICT','待预录账号的负责校区不同')
          }
          return String(existing.id)
        }
        const accountId=randomUUID()
        await c.query("INSERT INTO fitness.accounts(id,provider,provider_scope,subject,disabled) VALUES($1,'cloudbase',$2,$3,true)",[accountId,scope,username])
        if(person)await c.query("INSERT INTO fitness.student_bindings(id,account_id,student_id,verified_by,verification_method) VALUES($1,$2,$3,$4,'roster_provisioned')",[randomUUID(),accountId,person,actor.accountId])
        if(role)await c.query('INSERT INTO fitness.admin_roles(account_id,role,granted_by) VALUES($1,$2,$3)',[accountId,role,actor.accountId])
        if(grant.college)await c.query('INSERT INTO fitness.college_access(account_id,college,permissions) VALUES($1,$2,$3)',[accountId,grant.college,grant.permissions])
        if(grant.campus)await c.query('INSERT INTO fitness.staff_campuses(account_id,campus,granted_by) VALUES($1,$2,$3)',[accountId,grant.campus,actor.accountId])
        return accountId
      })
      const remote=await provider.ensureUser({uid:id,username,password})
      if(remote.uid!==id)throw new BusinessError('CONFLICT','平台返回的预录 UID 不一致')
      await transaction(pool,async c=>{
        const changed=await c.query("UPDATE fitness.accounts SET cloudbase_uid=$2,disabled=false,version=version+1 WHERE id=$1 AND provider='cloudbase' AND cloudbase_uid IS NULL AND disabled AND version=1",[id,remote.uid])
        if(!changed.rowCount)throw new BusinessError('VERSION_CONFLICT','预录账号已被其他操作更新，请核对平台 UID 后由管理员处理')
        await c.query('INSERT INTO fitness.admin_events(id,actor_id,action,target_id) VALUES($1,$2,$3,$4)',[randomUUID(),actor.accountId,'provision_platform_account',id])
      })
      return {id,username,uid:remote.uid,studentId:person,role:role||null}
    },
  }
}

