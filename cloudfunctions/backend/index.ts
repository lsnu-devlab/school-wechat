import {windowAdmission} from './window-admission'
import {acceptanceWorkflows} from './acceptance-workflows'
import {automationApi} from './system-events'
import {archivesApi} from './archives'
import {runSystemTasks} from './system-scheduler'
import type { ApiResult } from '../../shared/errors'
import type { AppointmentCommand } from '../../shared/contracts'
import { createAppointmentCore } from '../core/appointment'
import { failure, BusinessError } from '../core/errors'
import { createPgBookingStore, dbNow, read, type SqlPool } from './sql'
import { createCrypto } from './crypto'
import { createAuth } from './auth'
import { createAdmin } from './admin'
import {createImpersonation} from './impersonation'
import { getPersonalAnalysis } from './analysis'
import {getAdviceStatus} from './advice-status'
import { getPeerComparison } from './peer-comparison'
import {createQueryPages} from './query-pages'
import {createExemptions} from './exemptions'
import {createNotifications} from './notifications'
import {accessLogPage,recordAccess} from './access-audit'
import {administrator, systemAdministrator} from './models'
import {createFeedback} from './feedback'
import {checkinStaff} from './models'
import {staffCampus, requireCollege, collegeCampus} from './access'
import type {Actor} from './models'
import {randomUUID} from 'node:crypto'
import {sessionEligibility} from './colleges'
import {createSlotBrowser} from './slot-browser'
import {attachRetest} from './retest'
import { envelope, object, uuid, academicYear, bad } from './validation'
import { studentId, booking, bookingSelect, activeBookingFilter, slot, sessionSelect, report, reportSelect } from './models'
import type { AuthProvider } from '../../shared/platform-auth'
import {bookingWindows} from './booking-windows'
export interface BackendConfig { scope: string; credentialKey: string }
export interface WechatIdentity { appId: string; openId: string }
export function createBackend(pool:SqlPool,config:BackendConfig,provider?:AuthProvider) {
  const unavailable=async():Promise<never>=>{throw new BusinessError('BACKEND_NOT_CONFIGURED','尚未配置 CloudBase Auth')}
  const authProvider=provider||{login:unavailable,refresh:unavailable,verify:unavailable,logout:unavailable,
    ensureUser:unavailable,resetPassword:unavailable,getUser:unavailable}
  const crypto=createCrypto(config.credentialKey),auth=createAuth(pool,config.scope,authProvider),admin=createAdmin(pool,crypto.open)
  const admission=windowAdmission(pool,crypto)
  const windows=bookingWindows(pool)
  const workflows=acceptanceWorkflows(pool)
  const core=createAppointmentCore(createPgBookingStore(pool,crypto),crypto.issuer)
  const impersonation=createImpersonation(pool,config.scope)
  const pages=createQueryPages(pool,crypto.open)
  const browseSlots=createSlotBrowser(pool,crypto.open)
  const exemptions=createExemptions(pool)
  const notifications=createNotifications(pool)
  const feedback=createFeedback(pool)
  const automation=automationApi(pool),archives=archivesApi(pool)
  const backend = {
    async dispatch(group:string,value:unknown,wechat?:WechatIdentity,trace?:(actor:Actor,operation:string)=>void):Promise<ApiResult<unknown>>{
      let auditActor:Actor|undefined, auditAction=''
      try{
        const {action,args,accessToken,impersonationId}=envelope(value)
        auditAction=group+'.'+action
        if(impersonationId&&group==='auth'&&['login','refresh','logout','startImpersonation','endImpersonation'].includes(action))bad('身份操作不能携带代入上下文')
        let data:unknown
        if(group==='auth'&&action==='login'){
          if(args.length!==2)bad()
          data=await auth.login(args,wechat)
        }else if(group==='auth'&&action==='refresh'){
          if(args.length!==1)bad()
          data=await auth.refresh(args[0])
        }else if(group==='auth'&&action==='logout'){
          if(args.length||!accessToken)bad()
          data=await auth.logout(accessToken)
        }else{
          const owner=await auth.resolve(accessToken)
          auditActor=owner
          trace?.(owner,auditAction)
          if(group==='auth'&&action==='startImpersonation')return {success:true,data:await impersonation.start(owner,args[0])}
          if(group==='auth'&&action==='endImpersonation')return {success:true,data:await impersonation.end(owner,args[0])}
          const actor=impersonationId?await impersonation.resolve(owner,impersonationId,group,action):owner
          const accountActions=['getAccounts','provisionAccount','setAccountAccess','setAccountDisabled','resetPassword','linkAccount','getAccountStudentPage','getAccessLogPage']
          if(group==='auth'&&accountActions.includes(action))systemAdministrator(actor)
          if(actor.access?.level==='system'){
            const allowed=group==='auth'&&[...accountActions,'getSession','getStudent','getAdminContact'].includes(action)||group==='admin'&&['getColleges','getAiSettings','saveAiSettings','testModelConnection','getAutomationSettings','saveAutomationSettings','getAutomationEventPage','runSystemChecks'].includes(action)
            if(!allowed)throw new BusinessError('FORBIDDEN','系统管理员仅管理账号、模型配置和日志；业务数据请使用对应业务身份')
          }
          if((group==='appointment'&&action==='getWindowAdmission')||(['admin','checkin'].includes(group)&&['findCredential','changeBooking'].includes(action))){
            const result=await admission(actor,group,action,args)
            if(result!==null)return {success:true,data:result}
          }
          if(group==='admin'&&['getBookingWindowPage','saveBookingWindow','getWindowAdmissions'].includes(action))
            return {success:true,data:await windows(actor,group,action,args[0])}
          if(group==='appointment'&&['getBookingWindowPage','reserveBookingWindow','cancelBookingWindow','rescheduleBookingWindow'].includes(action))
            return {success:true,data:await windows(actor,group,action,args[0])}
          if(group==='admin'&&action==='runSystemChecks'){systemAdministrator(actor);return {success:true,data:await runSystemTasks(pool,config.scope)}}
          if(group==='admin'&&['getAutomationSettings','saveAutomationSettings','getAutomationEventPage','getHealthAlertPage'].includes(action))return {success:true,data:await automation(actor,action,args[0])}
          if(['admin','fitness'].includes(group)&&['getArchivePage','exportArchivePage','getArchiveDetail','getArchiveVersionPage','getArchiveChangePage','archiveAcademicYear'].includes(action))return {success:true,data:await archives(actor,action,args[0])}
          if((group==='fitness'&&['getAdviceWeekLog','saveAdviceWeekLog'].includes(action))||(group==='admin'&&['getAlertFollowupPage','addAlertFollowup'].includes(action)))return {success:true,data:await workflows(actor,action,args[0])}
          if(group==='auth'&&action==='getAccessLogPage')return {success:true,data:await accessLogPage(pool,actor,args[0])}
          if(group==='auth'&&action==='getAccountStudentPage')return {success:true,data:await admin.dispatch(actor,'getStudentPage',args)}
          if(group==='auth'&&['getFeedbackQuota','submitFeedback','getMyFeedbackPage','getMyFeedbackDetail','getFeedbackPage','getFeedbackDetail','handleFeedback'].includes(action))return {success:true,data:await feedback(actor,action,args)}
          if(group==='auth'&&['getNotificationTargetPage','getMessage','getMessagePage','getNotificationPage','getNotificationReceipts','saveNotification','publishNotification'].includes(action))return {success:true,data:await notifications(actor,action,args)}
          if(group==='auth'){
            switch(action){
              case 'getStudent':data=await auth.getStudent(actor);break
              case 'getSession':data={student:await auth.getStudent(actor),roles:actor.roles,access:actor.access};break
              case 'setAccountAccess':data=await auth.setAccountAccess(actor,args[0]);break
              case 'provisionAccount':data=await auth.provision(actor,args[0]);break
              case 'resetPassword':data=await auth.resetPassword(actor,args[0],args[1]);break
              case 'linkAccount':data=await auth.linkAccount(actor,args[0]);break
              case 'getAccounts':data=await auth.getAccounts(actor,args[0]);break
              case 'setAccountDisabled':data=await auth.setAccountDisabled(actor,args[0],args[1],args[2]);break
              case 'bindStudent':throw new BusinessError('FORBIDDEN','学生身份由学校预录账号关联，请联系管理员核实名单')
              case 'getAdminContact':data=await read(pool,async c=>(await c.query("SELECT value FROM fitness.settings WHERE key='admin_contact'")).rows[0]?.value||
                {name:'',phone:'',wechat:'',email:'',office:'',hours:''});break
              default:bad('未知身份操作')
            }
          }else if(group==='admin'||group==='checkin'){
            if(group==='admin'&&['getExemptionPage','getExemptionDetail','reviewExemption'].includes(action))return {success:true,data:await exemptions.dispatch(actor,action,args)}
            if(group==='admin'&&action==='getSessionOptionPage'){checkinStaff(actor);return {success:true,data:await pages.sessionOptions(args[0],staffCampus(actor))}}
            if(group==='admin'&&action==='getWorkbenchPage'){checkinStaff(actor);return {success:true,data:await pages.workbench(args[0],staffCampus(actor))}}
            if(group==='admin'&&action==='getProjectUsage'){
              // 学校管理员看全校；有 reports.view 的学院只能看本院校区、面向本学院开放的场次。
              if(actor.access?.level==='college'){
                const college=requireCollege(actor,'reports.view')
                return {success:true,data:await pages.projectUsage(args[0],college,collegeCampus(actor))}
              }
              administrator(actor)
              return {success:true,data:await pages.projectUsage(args[0])}
            }
            if(group==='admin'&&['getCheckinExceptionPage'].includes(action)){checkinStaff(actor);return {success:true,data:await admin.dispatch(actor,action,args)}}
            if(group==='checkin'&&!['findCredential','changeBooking','getSessions','getBookingPage','addCheckinException','getCheckinExceptionPage'].includes(action))bad('未知签到操作')
            // 学院账号不得经现场签到组绕过学院/校区边界。
            if(group==='checkin'&&actor.access?.level==='college')throw new BusinessError('FORBIDDEN','学院账号不能使用现场签到接口')
            data=await admin.dispatch(actor,action,args)
          }else if(group==='appointment'){
            const person=studentId(actor)
            if(['getExemptRounds','submitExemption','withdrawExemption','getMyExemptions'].includes(action))return {success:true,data:await exemptions.dispatch(actor,action,args)}
            if(action==='getSlotBrowser')return {success:true,data:await browseSlots(person,args[0])}
            if(action==='getNextBooking')return {success:true,data:await pages.nextBooking(person)}
            if(action==='getBookingPage')return {success:true,data:await pages.bookings(person,args[0])}
            if(['getSlots','getSlot'].includes(action)){
              const id=action==='getSlot'?uuid(args[0]):null
              data=await read(pool,async c=>{
                const sexRow=(await c.query('SELECT sex FROM fitness.students WHERE id=$1',[person])).rows[0]
                const sex=sexRow&&(sexRow.sex==='male'||sexRow.sex==='female')?sexRow.sex as 'male'|'female':null
                // 普通可预约列表不包含补测场次（补考只从成绩页补考入口进入）；单场详情仍可按 id 读取（确认页用它加载）。
                const rows=(await c.query(sessionSelect+(id?' WHERE s.id=$1 AND '+sessionEligibility('$2'):" WHERE s.end_at >= (date_trunc('day',clock_timestamp() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai') AND "+sessionEligibility('$1')+' AND s.booking_window_id IS NULL AND NOT s.is_retest ORDER BY s.start_at'),id?[id,person]:[person])).rows
                const now=await dbNow(c),result=rows.map(x=>slot(x,now,sex))
                if(id&&!result.length)throw new BusinessError('NOT_FOUND','场次不存在')
                return id?result[0]:result
              })
            }else if(['getBookings','getBooking'].includes(action)){
              const id=action==='getBooking'?uuid(args[0]):null
              const query=!id&&args[0]?object(args[0]):{},values:unknown[]=[person]
              let filter=' WHERE b.student_id=$1'
              if(id){values.push(id);filter+=' AND b.id=$2'}
              else{if(query.status==='active')filter+=' AND '+activeBookingFilter+' AND s.end_at>statement_timestamp()';if(query.slotId){values.push(uuid(query.slotId));filter+=' AND b.session_id=$'+values.length}}
              data=await read(pool,async c=>{
                const rows=(await c.query(bookingSelect+filter+' ORDER BY b.created_at DESC',values)).rows
                const now=await dbNow(c),result=rows.map(x=>booking(x,now,crypto.open))
                if(id&&!result.length)throw new BusinessError('NOT_FOUND','预约不存在')
                return id?result[0]:result
              })
            }else{
              let command:AppointmentCommand
              switch(action){
                case 'createBooking':{
                  const input=object(args[0]);uuid(input.slotId)
                  command={action,input:input as unknown as Extract<AppointmentCommand,{action:'createBooking'}>['input']};break
                }
                case 'rescheduleBooking':{
                  const input=object(args[0]);uuid(input.slotId);uuid(input.bookingId)
                  command={action,input:input as unknown as Extract<AppointmentCommand,{action:'rescheduleBooking'}>['input']};break
                }
                case 'cancelBooking':case 'abandonBooking':{
                  uuid(args[0]);const input=object(args[1])
                  command={action,input:{...input,bookingId:String(args[0]),requestId:input.requestId as string}};break
                }
                default:bad('未知预约操作')
              }
              const result=await core.execute({accountId:actor.accountId,studentId:person},command)
              // 从核心结果的快照映射，重放旧 requestId 不会被当前预约状态改写。
              data=await read(pool,async c=>{
                const s=(await c.query(sessionSelect+' WHERE s.id=$1',[result.booking.sessionId])).rows[0],b=result.booking
                const items=(await c.query("SELECT bi.item_code AS code,bp.name,bp.category FROM fitness.booking_items bi JOIN fitness.booking_projects bp ON bp.code=bi.item_code WHERE bi.booking_id=$1 ORDER BY bp.sort_order",[b.id])).rows
                const dto=booking({...s,id:b.id,status:b.status,session_id:b.sessionId,credential_ciphertext:null,backfill_at:b.backfillAt,cancel_reason:b.cancelReason,retest_report_id:b.retestReportId,booking_items:items},
                  b.updatedAt,crypto.open)
                dto.credential=b.status==='reserved'?(result.credential||''):''
                return dto
              })
            }
          }else if(group==='fitness'){
            const person=studentId(actor)
            if(action==='getAdviceStatus')return {success:true,data:await getAdviceStatus(pool,person,uuid(args[0]))}
            if(action==='getMyComparison')return {success:true,data:await getPeerComparison(pool,person,uuid(args[0]),args[1]||'grade',args[2]===undefined?1:args[2])}
            if(action==='getMyAnalysis'||action==='getMyAdvice')return {success:true,data:await getPersonalAnalysis(pool,person,uuid(args[0]),action)}
            if(action==='getReportPage')return {success:true,data:await pages.reports(person,args[0])}
            if(!['getReports','getReport'].includes(action))bad('未知成绩操作')
            const id=action==='getReport'?uuid(args[0]):null
            const query=args[0]&&action==='getReports'?object(args[0]):{}
            const year=query.academicYear?academicYear(query.academicYear):null
            data=await read(pool,async c=>{
              const rows=(await c.query(reportSelect+' WHERE f.student_id=$1 AND b.published'+(id?' AND f.id=$2':' AND ($2::int IS NULL OR b.academic_year_start=$2)')+' ORDER BY b.test_date DESC,f.updated_at DESC',[person,id||year])).rows
              const ids=rows.map(r=>r.id)
              const items=ids.length?(await c.query('SELECT * FROM fitness.report_items WHERE report_id=ANY($1::uuid[]) ORDER BY report_id,item_code',[ids])).rows:[]
              const result=[]
              for(const row of rows)result.push(await report(c,row,items.filter(item=>item.report_id===row.id)))
              if(id&&!result.length)throw new BusinessError('NOT_FOUND','成绩不存在或尚未发布')
              // 补考资格（#76）由后端按本轮补测场次与有效补测预约权威下发，前端只翻译五态。
              const withRetest=await attachRetest(c,person,rows,result)
              return id?withRetest[0]:withRetest
            })
          }else bad('未知云函数')
        }
        return {success:true,data}
      }catch(error){
        if(auditActor&&error instanceof BusinessError&&error.code==='FORBIDDEN'){
          // 只记录可信身份与操作名；不记录密码、令牌、请求体或学生明细。
          try { await read(pool,c=>c.query('INSERT INTO fitness.admin_events(id,actor_id,action) VALUES($1,$2,$3)',[randomUUID(),auditActor!.accountId,'access_denied:'+auditAction])) }
          catch { return failure(new BusinessError('INTERNAL_ERROR','权限审计暂不可用，请稍后重试')) }
        }
        return failure(error)
      }
    },
  }
  return {
    runScheduled:()=>runSystemTasks(pool,config.scope),
    async dispatch(group:string,value:unknown,wechat?:WechatIdentity):Promise<ApiResult<unknown>>{
      let actor:Actor|undefined,operation=''
      const result=await backend.dispatch(group,value,wechat,(a,op)=>{actor=a;operation=op})
      if(actor){
        try{await recordAccess(pool,actor,operation,result)}
        catch{console.error(JSON.stringify({event:'access_audit_failed',operation}))}
      }
      return result
    },
  }
}
