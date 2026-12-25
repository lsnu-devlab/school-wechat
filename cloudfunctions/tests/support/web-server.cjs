// 浏览器回归及显式本地开发：测试夹具导入本地 PostgreSQL 引擎，所有请求走正式后端。
// 不读取 DATABASE_URL、不连接外部数据库、不进入部署产物。
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const {randomUUID} = require('node:crypto')
const {PGlite} = require('@electric-sql/pglite')
const ts = require('typescript')
require.extensions['.ts'] = (mod,filename) => mod._compile(ts.transpileModule(fs.readFileSync(filename,'utf8'),
  {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText,filename)
const {createAdminMock} = require('../../../tests/fixtures/admin/mock.ts')
const {createBackend} = require('../../dist/.build/cloudfunctions/backend')
const {createCrypto,hash} = require('../../dist/.build/cloudfunctions/backend/crypto')
const {createAuthProvider}=require('./auth-provider.cjs')
const {campusOfCollege}=require('../../dist/.build/shared/campus')
const {evaluateReport} = require('../../../miniprogram/domain/scoring.ts')
const key = 'cd'.repeat(32), crypto = createCrypto(key)
let db,backend
const localDevelopment=process.env.SPORTS_LOCAL_DEV==='1'
// 管理端浏览器联调/本地预览才注入项目统计样例；正式后端与普通 SQL 测试不加载。
const projectUsagePreviewEnabled=localDevelopment||process.env.SPORTS_ADMIN_PREVIEW==='1'
// 仅本地演示：按登录令牌记录“选了哪份补测报告→约了哪张单”，模拟 #52 预约后的状态回写。
const localRetestState=new Map()
async function reset(){
  if(db)await db.close()
  localRetestState.clear()
  db = new PGlite()
  // 两种本地启动模式共用完整迁移链，避免前端可见的新功能缺少表。
  const migrationDirectory=path.resolve(__dirname,'../../../database/migrations')
  for(const file of fs.readdirSync(migrationDirectory).filter(name=>/^\d+_.+\.sql$/.test(name)).sort())
    await db.exec(fs.readFileSync(path.join(migrationDirectory,file),'utf8'))
  let queue = Promise.resolve()
  const pool={async connect(){
    const before=queue;let release
    queue=new Promise(resolve=>{release=resolve});await before
    return {query:async(sql,args)=>{const r=await db.query(sql,args);return {rows:r.rows,rowCount:r.affectedRows??r.rows.length}},release}
  }}
  const provider=createAuthProvider()
  backend=createBackend(pool,{scope:'browser-test',credentialKey:key},provider)
  const admin=randomUUID(),round=randomUUID(),uid=randomUUID()
  await provider.ensureUser({uid,username:'admin-test',password:'private-test-password'})
  await db.query("INSERT INTO fitness.accounts(id,provider,provider_scope,subject,cloudbase_uid) VALUES($1,'cloudbase','browser-test','admin-test',$2)",[admin,uid])
  await db.query("INSERT INTO fitness.admin_roles(account_id,role) VALUES($1,'administrator')",[admin])
  await db.query("INSERT INTO fitness.test_rounds(id,name,academic_year_start) VALUES($1,'浏览器回归轮次',2026)",[round])
  if(!localDevelopment){
  const systemId=randomUUID()
  await provider.ensureUser({uid:systemId,username:'system-test',password:'System-test-123!'})
  await db.query("INSERT INTO fitness.accounts(id,provider,provider_scope,subject,cloudbase_uid) VALUES($1,'cloudbase','browser-test','system-test',$2)",[systemId,systemId])
  await db.query("INSERT INTO fitness.admin_roles(account_id,role) VALUES($1,'super_administrator')",[systemId])
  }
  const fixture=createAdminMock(),studentIds=new Map(),sessionIds=new Map()
  await db.exec('BEGIN')
  for(const s of await fixture.getStudents()){
    const id=randomUUID();studentIds.set(s.id,id)
    await db.query('INSERT INTO fitness.students(id,student_no,name,sex,college_year,college,class_name,campus) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [id,s.studentNo,s.name,s.sex,s.collegeYear,s.college,s.className,campusOfCollege(s.college)||''])
  }
  for(const s of await fixture.getSessions()){
    const id=randomUUID();sessionIds.set(s.id,id)
    await db.query('INSERT INTO fitness.sessions(id,round_id,title,location,start_at,end_at,booking_deadline,cancel_until,capacity,state) VALUES($1,$2,$3,$4,$5,$6,$7,$7,$8,$9)',
      [id,round,s.title,s.location,s.date+'T'+s.startTime+':00+08:00',s.date+'T'+s.endTime+':00+08:00',s.bookingDeadline+':00+08:00',s.capacity,s.state])
  }
  for(const b of await fixture.getBookings()){
    await db.query('INSERT INTO fitness.bookings(id,student_id,round_id,session_id,status,credential_hash,credential_ciphertext,checked_in_at,checked_in_by,item_code) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
      [randomUUID(),studentIds.get(b.student.id),round,sessionIds.get(b.sessionId),b.status,hash(b.credential),crypto.seal(b.credential),
        b.checkedInAt?b.checkedInAt+'+08:00':null,b.checkedInAt?admin:null,b.itemCode||null])
  }
  for(const batch of await fixture.getResultBatches()){
    const id=randomUUID()
    await db.query('INSERT INTO fitness.result_batches(id,name,academic_year_start,test_date,published,published_at,published_by,created_by) VALUES($1,$2,2026,$3,$4,$5,$6,$7)',
      [id,batch.name,batch.date,batch.published,batch.published?new Date():null,batch.published?admin:null,admin])
    for(const record of batch.records){
      const r=record.report,a=evaluateReport(r),rid=randomUUID()
      await db.query('INSERT INTO fitness.fitness_reports(id,batch_id,student_id,student_no_snapshot,name_snapshot,sex_snapshot,college_year_snapshot,scoring_version,standard_score,bonus_score,total_score,grade) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
        [rid,id,studentIds.get(record.student.id),record.student.studentNo,record.student.name,r.sex,r.collegeYear,'college-2014-v1',a.standardScore,a.bonusScore,a.totalScore,a.grade])
      for(const item of r.items)await db.query('INSERT INTO fitness.report_items(report_id,item_code,unit,measured_value,status,score) VALUES($1,$2,$3,$4,$5,$6)',
        [rid,item.id,item.unit==='秒'?'s':item.unit==='次'?'count':item.unit,item.value,item.status,a.rows.find(x=>x.id===item.id)?.score??null])
    }
  }
  await db.exec('COMMIT')
  if(localDevelopment)await require('../../../tests/fixtures/local-development.cjs').seedLocalAccounts(db,provider,studentIds,await fixture.getStudents(),admin)
  if(localDevelopment&&process.env.SPORTS_RESTORE_PREVIEW==='1')await require('../../../tests/fixtures/restore-local-preview.cjs').restore(db,provider)
  if(localDevelopment)await db.query("UPDATE fitness.accounts SET disabled=true WHERE subject NOT IN ('super','admin','college') AND id IN (SELECT account_id FROM fitness.admin_roles WHERE role IN ('administrator','college_administrator','super_administrator'))")
}
// 仅本地开发：模拟 issue #52 尚未上线时后端随成绩下发的补考资格。
// 正式云环境和回归测试都不走这里；真实字段上线后删掉这个包装即可，页面代码不用动。
const retestStates=['eligible','pending','ineligible','no_session','closed']
// 默认给最直观的「可预约」状态；设 SPORTS_RETEST_STATE=pending 等可切状态，=rotate 时按报告 id 分配五态。
const forcedRetestState=process.env.SPORTS_RETEST_STATE||'eligible'
function localRetest(status){
  const base={status,reasonText:'',attemptsUsed:0,attemptsLimit:2}
  if(status==='eligible')return {...base,reasonText:'本次体测可申请补测，请在截止前预约'}
  if(status==='pending')return {...base,reasonText:'已预约补测，请按预约时间到场',attemptsUsed:1}
  if(status==='ineligible')return {...base,reasonText:'当前成绩不符合补测条件'}
  if(status==='no_session')return {...base,reasonText:'暂无可预约的补测场次，请稍后再看'}
  return {...base,reasonText:'补测入口已关闭'}
}
function withLocalRetest(group,event,payload){
  if(!localDevelopment)return payload
  const token=String(event&&event.accessToken||'')
  // 演示态只跟踪同一登录令牌的请求；正式后端必须按学生身份查数据库，不能依赖内存状态。
  const stateOf=()=>{
    if(!localRetestState.has(token))localRetestState.set(token,{selectedReportId:'',pendingReportId:'',pendingBookingId:''})
    return localRetestState.get(token)
  }
  if(group==='appointment'&&payload&&payload.success!==false&&payload.data){
    const action=event&&event.action
    if(action==='getSlotBrowser'){
      const query=(event.args&&event.args[0])||{}
      if(query.retestReportId)stateOf().selectedReportId=String(query.retestReportId)
      else if(localRetestState.has(token))stateOf().selectedReportId=''
      return payload
    }
    if(action==='createBooking'){
      const state=localRetestState.get(token)
      if(state&&state.selectedReportId){
        state.pendingReportId=state.selectedReportId
        state.pendingBookingId=String(payload.data.id||'')
        state.selectedReportId=''
      }
      return payload
    }
    if(['cancelBooking','abandonBooking'].includes(action)){
      const state=localRetestState.get(token)
      if(state&&state.pendingBookingId&&state.pendingBookingId===String(payload.data.id||'')){
        state.pendingReportId=''
        state.pendingBookingId=''
      }
    }
    return payload
  }
  if(group!=='fitness'||!['getReport','getReportPage','getReports'].includes(event&&event.action))return payload
  if(!payload||payload.success===false||!payload.data)return payload
  const state=localRetestState.get(token)
  const decorate=row=>{
    // 本地预约成功后模拟 #52：同一份报告变成 pending，已用 1 次，并指向真实预约单。
    if(state&&state.pendingBookingId&&state.pendingReportId===String(row.id||'')){
      return {...row,retest:{...localRetest('pending'),status:'pending',pendingBookingId:state.pendingBookingId}}
    }
    const seed=String(row.id||'').split('').reduce((sum,ch)=>sum+ch.charCodeAt(0),0)
    const status=retestStates.includes(forcedRetestState)?forcedRetestState:retestStates[seed%retestStates.length]
    return {...row,retest:localRetest(status)}
  }
  const data=payload.data
  if(Array.isArray(data))return {...payload,data:data.map(decorate)}
  // getReport 也有 items，但那是测试项目；只有分页接口的 items 才是成绩记录。
  if(event.action!=='getReport'&&Array.isArray(data.items))return {...payload,data:{...data,items:data.items.map(decorate)}}
  return {...payload,data:decorate(data)}
}
const server=http.createServer(async(req,res)=>{
  const origin=req.headers.origin
  if(localDevelopment){
    const port=Number(process.env.TEST_SQL_PORT||5190)
    if(![`127.0.0.1:${port}`,`localhost:${port}`].includes(req.headers.host)||origin&&!['http://127.0.0.1:5173','http://localhost:5173'].includes(origin)){res.writeHead(403).end();return}
  }
  res.setHeader('access-control-allow-origin',localDevelopment?(origin||'http://127.0.0.1:5173'):'*')
  res.setHeader('access-control-allow-headers','content-type,authorization')
  res.setHeader('content-type','application/json')
  if(req.method==='OPTIONS'){res.writeHead(204).end();return}
  if(req.method==='GET'){res.end(JSON.stringify({ready:true,...(localDevelopment?{localDevelopment:true}: {})}));return}
  if(req.method!=='POST'){res.writeHead(405).end();return}
  try{
    if(localDevelopment&&!['/auth','/appointment','/checkin','/fitness','/admin'].includes(req.url)){res.writeHead(404).end();return}
    if(req.url==='/__reset'){await reset();res.end('{"success":true}');return}
    let body=''
    for await(const chunk of req){body+=chunk;if(body.length>2*1024*1024)throw new Error('too large')}
    const event=JSON.parse(body)
    if(req.headers.authorization)event.accessToken=req.headers.authorization.replace(/^Bearer /i,'')
    const group=req.url.slice(1),payload=await backend.dispatch(group,event)
    let result=withLocalRetest(group,event,payload)
    if(projectUsagePreviewEnabled&&group==='admin'&&event.action==='getProjectUsage'&&result&&result.success===true){
      const session=await backend.dispatch('auth',{action:'getSession',args:[],accessToken:event.accessToken})
      const access=session&&session.success===true?session.data&&session.data.access:null
      if(access&&['school','college'].includes(access.level)){
        const {projectUsagePreview}=require('../../../tests/fixtures/local-project-usage.cjs')
        result={success:true,data:projectUsagePreview(event.args&&event.args[0],access.level==='college'?access.college:undefined)}
      }
    }
    res.end(JSON.stringify(result))
  }catch{res.writeHead(500).end('{"success":false,"error":{"code":"INTERNAL_ERROR","message":"测试服务异常"}}')}
})
if(localDevelopment)setInterval(()=>{if(backend)void backend.runScheduled().catch(()=>console.error('Local system tasks failed'))},30000).unref()
reset().then(()=>server.listen(Number(process.env.TEST_SQL_PORT||5190),'127.0.0.1',()=>console.log(localDevelopment?'Local backend ready at http://127.0.0.1:5200':'SQL browser test server ready')))
.catch(error=>{console.error(error);process.exitCode=1})
