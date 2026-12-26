const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {randomUUID} = require('node:crypto')
const {PGlite} = require('@electric-sql/pglite')
const {createBackend} = require('../dist/.build/cloudfunctions/backend')
const {createAuthProvider} = require('./support/auth-provider.cjs')
const password = 'Test-only-password-123!'
async function fixture(t) {
  const db = new PGlite()
  const migrations=path.resolve(__dirname,'../../database/migrations')
  for(const file of fs.readdirSync(migrations).filter(n=>n.endsWith('.sql')).sort())await db.exec(fs.readFileSync(path.join(migrations,file),'utf8'))
  let queue = Promise.resolve()
  const pool = {async connect() {
    const before = queue
    let release
    queue = new Promise(resolve => {release=resolve})
    await before
    return {async query(sql,values) {
      const result = await db.query(sql,values)
      return {rows:result.rows,rowCount:result.affectedRows ?? result.rows.length}
    },release}
  }}
  const roundId=randomUUID()
  await db.query("INSERT INTO fitness.test_rounds(id,name,academic_year_start) VALUES($1,'导入测试轮次',2026)",[roundId])
  const provider=createAuthProvider()
  const backend = createBackend(pool,{scope:'test-school',credentialKey:'ab'.repeat(32)},provider)
  const account = randomUUID(),uid=randomUUID()
  await provider.ensureUser({uid,username:'admin',password})
  await db.query("INSERT INTO fitness.accounts(id,provider,provider_scope,subject,cloudbase_uid) VALUES($1,'cloudbase','test-school','admin',$2)",[account,uid])
  await db.query("INSERT INTO fitness.admin_roles(account_id,role) VALUES($1,'administrator')",[account])
  const systemId=randomUUID()
  await provider.ensureUser({uid:systemId,username:'system-owner',password})
  await db.query("INSERT INTO fitness.accounts(id,provider,provider_scope,subject,cloudbase_uid) VALUES($1,'cloudbase','test-school','system-owner',$2)",[systemId,systemId])
  await db.query("INSERT INTO fitness.admin_roles(account_id,role) VALUES($1,'super_administrator')",[systemId])
  const system={...await provider.login('system-owner',password),roles:['super_administrator'],access:{level:'system'}}
  t.after(()=>db.close())
  return {db,backend,provider,pool,roundId,system,systemId,api:(group,action,args=[],accessToken)=>backend.dispatch(group,{action,args,accessToken})}
}
function ok(result) {
  assert.equal(result.success,true,JSON.stringify(result))
  return result.data
}
test('预录期间的管理员停用不能被平台返回覆盖，也不能用预录重试重新启用',async t=>{
  const f=await fixture(t),admin=await login(f)
  const ensure=f.provider.ensureUser
  f.provider.ensureUser=async input=>{
    const row=(await f.db.query('SELECT id,version FROM fitness.accounts WHERE id=$1',[input.uid])).rows[0]
    ok(await f.api('auth','setAccountDisabled',[row.id,true,row.version],f.system.accessToken))
    return ensure(input)
  }
  const input={username:'race-user',password,role:'checkin_staff'}
  error(await f.api('auth','provisionAccount',[input],f.system.accessToken),'VERSION_CONFLICT')
  assert.equal((await f.db.query("SELECT disabled FROM fitness.accounts WHERE subject='race-user'")).rows[0].disabled,true)
  f.provider.ensureUser=ensure
  error(await f.api('auth','provisionAccount',[input],f.system.accessToken),'CONFLICT')
})
const error = (result,code)=>{assert.equal(result.success,false);assert.equal(result.error.code,code)}
async function login(f,name='admin',wechat) {
  return ok(await f.backend.dispatch('auth',{action:'login',args:[name,password]},wechat))
}
const futureDay=()=>new Date(Date.now()+86400000+8*3600000).toISOString().slice(0,10)

test('密码失败每天累计三次，成功不清零失败次数，次日恢复且不影响已有会话',async t=>{
 const f=await fixture(t),session=await login(f)
 error(await f.api('auth','login',['admin','incorrect']),'UNAUTHENTICATED')
 await login(f)
 assert.equal((await f.db.query('SELECT attempts FROM fitness.login_attempt_limits')).rows[0].attempts,1)
 error(await f.api('auth','login',['ADMIN','incorrect']),'UNAUTHENTICATED')
 error(await f.api('auth','login',['admin','incorrect']),'UNAUTHENTICATED')
 error(await f.api('auth','login',['admin',password]),'ACCOUNT_LOCKED')
 ok(await f.api('auth','getSession',[],session.accessToken))
 await f.db.exec("UPDATE fitness.login_attempt_limits SET attempt_day=attempt_day-1")
 await login(f)
 assert.equal((await f.db.query('SELECT attempts FROM fitness.login_attempt_limits')).rows[0].attempts,0)
})

test('登录限次跨后端实例共享，并发先占额度且网络等待不占数据库连接',async t=>{
 const f=await fixture(t),real=f.provider.login
 let release;const pending=new Promise(r=>release=r);let calls=0
 f.provider.login=async(...args)=>{calls++;await pending;return real(...args)}
 const second=createBackend(f.pool,{scope:'test-school',credentialKey:'ab'.repeat(32)},f.provider)
 const jobs=Array.from({length:12},(_,i)=>(i%2?second:f.backend).dispatch('auth',{action:'login',args:['admin','incorrect']}))
 try{
  for(let i=0;i<100&&calls<3;i++)await new Promise(r=>setTimeout(r,5))
  assert.equal(calls,3)
  const c=await f.pool.connect();c.release()
 }finally{release()}
 const results=await Promise.all(jobs)
 assert.equal(results.filter(r=>r.error?.code==='UNAUTHENTICATED').length,3)
 assert.equal(results.filter(r=>r.error?.code==='ACCOUNT_LOCKED').length,9)
 assert.equal((await f.db.query('SELECT attempts FROM fitness.login_attempt_limits')).rows[0].attempts,3)
})

test('认证服务异常退还次数，业务权限错误不算密码错误，迟到退款不影响新一天',async t=>{
 const f=await fixture(t),real=f.provider.login
 const {BusinessError}=require('../dist/.build/cloudfunctions/core/errors')
 f.provider.login=async()=>{throw new BusinessError('AUTH_SERVICE_UNAVAILABLE','暂不可用')}
 for(let i=0;i<4;i++)error(await f.api('auth','login',['admin',password]),'AUTH_SERVICE_UNAVAILABLE')
 assert.equal((await f.db.query('SELECT attempts FROM fitness.login_attempt_limits')).rows[0].attempts,0)
 f.provider.login=real
 await f.db.exec('UPDATE fitness.accounts SET disabled=true')
 error(await f.api('auth','login',['admin',password]),'FORBIDDEN')
 assert.equal((await f.db.query('SELECT attempts FROM fitness.login_attempt_limits')).rows[0].attempts,0)
 const {createLoginLimit}=require('../dist/.build/cloudfunctions/backend/login-limit')
 const limiter=createLoginLimit(f.pool,'test-school'),reservation=await limiter.reserve('admin')
 await f.db.exec("UPDATE fitness.login_attempt_limits SET attempt_day=attempt_day+1,attempts=2")
 await limiter.refund(reservation)
 assert.equal((await f.db.query('SELECT attempts FROM fitness.login_attempt_limits')).rows[0].attempts,2)
})
test('学生预约与成绩、教师场次真正分页，摘要不读成绩明细且学生隔离',async t=>{
 const f=await fixture(t),admin=await login(f),person=await roster(f,admin.accessToken),user=await login(f,'000001')
 const owner=(await f.db.query("SELECT id FROM fitness.accounts WHERE subject='admin'")).rows[0].id
 for(let i=0;i<25;i++){
  const round=ok(await f.api('admin','createRound',[{name:'按需分页'+i,academicYear:'2026—2027'}],admin.accessToken)),slot=ok(await f.api('admin','saveSession',[{...sessionInput(),roundId:round.id}],admin.accessToken))
  await f.db.query("INSERT INTO fitness.bookings(id,student_id,round_id,session_id,status,credential_hash) VALUES($1,$2,$3,$4,'reserved',$5)",[randomUUID(),person.id,round.id,slot.id,require('node:crypto').createHash('sha256').update('page-'+i).digest('hex')])
  const batch=randomUUID();await f.db.query("INSERT INTO fitness.result_batches(id,name,academic_year_start,test_date,published,published_at,published_by,created_by) VALUES($1,$2,2026,current_date,true,clock_timestamp(),$3,$3)",[batch,'分页成绩'+i,owner])
  await f.db.query("INSERT INTO fitness.fitness_reports(id,batch_id,student_id,student_no_snapshot,name_snapshot,sex_snapshot,college_year_snapshot,scoring_version,standard_score,bonus_score,total_score,grade) VALUES($1,$2,$3,'000001','测试甲','male',1,'2014',80,0,80,'良好')",[randomUUID(),batch,person.id])
 }
 const sql=[],connect=f.pool.connect;f.pool.connect=async()=>{const c=await connect(),query=c.query;c.query=(s,a)=>{sql.push(s);return query(s,a)};return c}
 const a=ok(await f.api('appointment','getBookingPage',[{page:1,pageSize:20,status:'active'}],user.accessToken)),b=ok(await f.api('appointment','getBookingPage',[{page:2,pageSize:20,status:'active'}],user.accessToken));assert.equal(a.total,25);assert.equal(a.items.length,20);assert.equal(b.items.length,5);assert(b.items.every(x=>!a.items.some(y=>x.id===y.id)))
 sql.length=0;const reports=ok(await f.api('fitness','getReportPage',[{page:1,pageSize:20}],user.accessToken));assert.equal(reports.total,25);assert.equal(reports.items.length,20);assert(reports.items.every(r=>r.items.length===0));assert(!sql.some(s=>s.includes('report_items')));assert(sql.some(s=>s.includes('LIMIT $2 OFFSET $3')))
 const reportNext=ok(await f.api('fitness','getReportPage',[{page:2,pageSize:20}],user.accessToken));assert.equal(reportNext.items.length,5)
 const browser=ok(await f.api('appointment','getSlotBrowser',[{page:1,pageSize:20,period:'all'}],user.accessToken));assert.equal(browser.total,25);assert.equal(browser.items.length,20);assert.equal(browser.calendar.length,1);assert(browser.items.every(s=>s.activeBookingId))
 const more=ok(await f.api('appointment','getSlotBrowser',[{page:2,pageSize:20,date:browser.date,period:'all'}],user.accessToken));assert.equal(more.items.length,5)
 const changing=ok(await f.api('appointment','getSlotBrowser',[{page:1,pageSize:20,bookingId:a.items[0].id,period:'all'}],user.accessToken));assert.equal(changing.items.length,1);assert.equal(changing.bookingId,a.items[0].id);assert.equal(changing.items[0].id,a.items[0].slotId)
 const afternoon=ok(await f.api('appointment','getSlotBrowser',[{page:1,pageSize:20,date:browser.date,period:'pm'}],user.accessToken));assert.equal(afternoon.items.length,0);assert.equal(afternoon.calendar.length,1)
 const work=ok(await f.api('admin','getWorkbenchPage',[{page:1,pageSize:20}],admin.accessToken));assert.equal(work.items.length,20);assert.equal(work.total,25);assert.equal(work.counts.booked,0)
 const options=ok(await f.api('admin','getSessionOptionPage',[{page:2,pageSize:20}],admin.accessToken));assert.equal(options.items.length,5)
 error(await f.api('admin','getWorkbenchPage',[{page:1,pageSize:20}],user.accessToken),'FORBIDDEN')
 error(await f.api('appointment','getBookingPage',[{page:1,pageSize:101}],user.accessToken),'INVALID_ARGUMENT')
 const other=randomUUID();await f.db.query("INSERT INTO fitness.students(id,student_no,name,college,class_name) VALUES($1,'000002','其他学生','学院','班级')",[other]);ok(await f.api('auth','provisionAccount',[{username:'000002',password,studentId:other}],f.system.accessToken));const second=await login(f,'000002');assert.equal(ok(await f.api('fitness','getReportPage',[{page:1,pageSize:20}],second.accessToken)).total,0)
 error(await f.api('appointment','getSlotBrowser',[{page:1,pageSize:20,bookingId:a.items[0].id}],second.accessToken),'NOT_FOUND')
})
test('超管代入保持本人认证、目标权限、只读、审计、到期及结束控制',async t=>{
 const f=await fixture(t),owner=f.system,id=f.systemId,normal=await login(f)
 const staff=ok(await f.api('auth','provisionAccount',[{username:'target-staff',password,role:'checkin_staff'}],owner.accessToken))
 error(await f.api('auth','startImpersonation',[staff.id],normal.accessToken),'FORBIDDEN')
 const view=ok(await f.api('auth','startImpersonation',[staff.id],owner.accessToken))
 const invoke=(group,action,args=[],token=owner.accessToken,impersonationId=view.id)=>f.backend.dispatch(group,{action,args,accessToken:token,impersonationId})
 assert.deepEqual(ok(await invoke('auth','getSession')).roles,['checkin_staff'])
 error(await invoke('admin','getOverview'),'FORBIDDEN')
 error(await invoke('admin','createRound',[{name:'must not write',academicYear:'2026—2027'}]),'FORBIDDEN')
 error(await invoke('auth','provisionAccount',[{username:'no-write',password,role:'administrator'}]),'FORBIDDEN')
 const staffSession=await login(f,'target-staff');error(await invoke('auth','getSession',[],staffSession.accessToken),'FORBIDDEN')
 ok(await f.api('auth','endImpersonation',[view.id],owner.accessToken));error(await invoke('auth','getSession'),'FORBIDDEN')
 const expired=ok(await f.api('auth','startImpersonation',[staff.id],owner.accessToken));await f.db.query("UPDATE fitness.admin_events SET occurred_at=clock_timestamp()-interval '31 minutes' WHERE id=$1",[expired.id]);error(await invoke('auth','getSession',[],owner.accessToken,expired.id),'FORBIDDEN')
 assert.equal((await f.db.query("SELECT count(*) AS n FROM fitness.admin_events WHERE action='impersonation_start' AND actor_id=$1 AND target_id=$2",[id,staff.id])).rows[0].n,2)
 const person=randomUUID();await f.db.query("INSERT INTO fitness.students(id,student_no,name,college,class_name) VALUES($1,'999999000099','代入测试学生','测试学院','测试班')",[person])
 const student=ok(await f.api('auth','provisionAccount',[{username:'view-student',password,studentId:person}],owner.accessToken))
 const studentView=ok(await f.api('auth','startImpersonation',[student.id],owner.accessToken))
 const session=ok(await invoke('auth','getSession',[],owner.accessToken,studentView.id));assert.equal(session.student.id,person);assert.deepEqual(session.roles,[])
 assert.deepEqual(ok(await invoke('appointment','getBookings',[],owner.accessToken,studentView.id)),[])
 error(await invoke('admin','getSessions',[],owner.accessToken,studentView.id),'FORBIDDEN')
 await f.db.query('UPDATE fitness.accounts SET disabled=true WHERE id=$1',[student.id]);error(await invoke('auth','getStudent',[],owner.accessToken,studentView.id),'FORBIDDEN')
 await f.db.query("DELETE FROM fitness.admin_roles WHERE account_id=$1 AND role='super_administrator'",[id]);error(await invoke('auth','getSession',[],owner.accessToken,view.id),'FORBIDDEN')
})

test('超管唯一且学校不能停用、重置密码或重新关联超管',async t=>{
 const f=await fixture(t),normal=await login(f),owner=f.system,target=(await f.db.query('SELECT id,cloudbase_uid AS uid,version FROM fitness.accounts WHERE id=$1',[f.systemId])).rows[0]
 assert.deepEqual(owner.roles,['super_administrator']);assert.equal(owner.access.level,'system')
 let resetCalls=0;f.provider.resetPassword=async()=>{resetCalls++}
 error(await f.api('auth','setAccountDisabled',[target.id,true,target.version],normal.accessToken),'FORBIDDEN')
 error(await f.api('auth','resetPassword',[target.id,password],normal.accessToken),'FORBIDDEN');assert.equal(resetCalls,0)
 error(await f.api('auth','linkAccount',[{accountId:target.id,uid:target.uid,version:target.version}],normal.accessToken),'FORBIDDEN')
 assert.equal((await f.db.query('SELECT disabled FROM fitness.accounts WHERE id=$1',[target.id])).rows[0].disabled,false)
 ok(await f.api('auth','linkAccount',[{accountId:target.id,uid:target.uid,version:target.version}],owner.accessToken))
 error(await f.api('admin','getOverview',[],owner.accessToken),'FORBIDDEN')
 error(await f.api('auth','provisionAccount',[{username:'another-super',password,role:'super_administrator'}],owner.accessToken),'INVALID_ARGUMENT')
 const other=(await f.db.query("SELECT id FROM fitness.accounts WHERE subject='admin'")).rows[0]
 await assert.rejects(f.db.query("INSERT INTO fitness.admin_roles(account_id,role) VALUES($1,'super_administrator')",[other.id]),/unique/i)
})
const sessionInput=()=>({title:'集成测试场次',date:futureDay(),startTime:'09:00',endTime:'10:00',
  location:'测试地点',campus:'海棠校区',capacity:1,state:'open',bookingDeadline:futureDay()+'T08:00'})
const studentCsv='学号,姓名,性别,年级,学院,班级,校区\n000001,测试甲,男,1,测试学院,测试班,海棠校区'

test('体测统计同学年去重、排除未发布、空值不计比例，筛选和权限受控',async t=>{
 const f=await fixture(t),admin=await login(f),person=await roster(f,admin.accessToken)
 const owner=(await f.db.query("SELECT id FROM fitness.accounts WHERE subject='admin'")).rows[0].id
 const second=randomUUID();await f.db.query("INSERT INTO fitness.students(id,student_no,name,college,class_name) VALUES($1,'000002','待核分','测试学院','测试班')",[second])
 for(const [year,day,published,score] of [[2025,'2025-10-01',true,50],[2026,'2026-10-01',true,50],[2026,'2026-11-01',true,95],[2026,'2026-11-29',false,10]]){
  const batch=randomUUID(),rid=randomUUID()
  await f.db.query("INSERT INTO fitness.result_batches(id,name,academic_year_start,test_date,published,published_at,published_by,created_by) VALUES($1,'统计批次',$2,$3,$4,$5,$6,$7)",[batch,year,day,published,published?new Date():null,published?owner:null,owner])
  await f.db.query("INSERT INTO fitness.fitness_reports(id,batch_id,student_id,student_no_snapshot,name_snapshot,sex_snapshot,college_year_snapshot,scoring_version,standard_score,bonus_score,total_score) VALUES($1,$2,$3,'000001','测试甲','male',1,'college-2014-v1',$4,0,$4)",[rid,batch,person.id,score])
  await f.db.query("INSERT INTO fitness.report_items(report_id,item_code,unit,measured_value,status,score) VALUES($1,'sprint','s',9,'measured',50)",[rid])
  if(day==='2026-11-01')await f.db.query("INSERT INTO fitness.fitness_reports(id,batch_id,student_id,student_no_snapshot,name_snapshot,scoring_version) VALUES($1,$2,$3,'000002','待核分','college-2014-v1')",[randomUUID(),batch,second])
 }
 const stats=ok(await f.api('admin','getStatistics',[{year:2026,group:'college'}],admin.accessToken))
 assert.equal(stats.summary.count,2);assert.equal(stats.summary.scored,1);assert.equal(stats.summary.passRate,100);assert.equal(stats.summary.excellentRate,100)
 assert.equal(stats.trend.length,2);assert.equal(stats.trend[0].passRate,0);assert.equal(stats.weak[0].rate,100)
 const empty=ok(await f.api('admin','getStatistics',[{college:'不存在'}],admin.accessToken));assert.equal(empty.summary.passRate,null)
 error(await f.api('admin','getStatistics',[{group:'constructor'}],admin.accessToken),'INVALID_ARGUMENT')
 const student=await login(f,'000001');error(await f.api('admin','getStatistics',[{}],student.accessToken),'FORBIDDEN')
})

test('学院目录新增改名关联授权；场次同时限制学院年级，列表日历与预约改约均校验',async t=>{
 const f=await fixture(t),admin=await login(f),token=admin.accessToken,person=await roster(f,token),user=await login(f,'000001')
 const other=ok(await f.api('admin','saveCollege',[{name:'另一学院'}],token))
 const ownCollege=ok(await f.api('admin','getColleges',[],token)).find(r=>r.name==='测试学院')
 error(await f.api('admin','saveCollege',[{name:'另一学院'}],token),'CONFLICT')
 const teacher=ok(await f.api('auth','provisionAccount',[{username:'college-scope',password,role:'college_administrator',college:'测试学院',permissions:['students.view']}],f.system.accessToken))
 const teacherLogin=await login(f,'college-scope')
 error(await f.api('admin','getColleges',[],teacherLogin.accessToken),'FORBIDDEN')
 error(await f.api('admin','saveCollege',[{name:'越权学院'}],teacherLogin.accessToken),'FORBIDDEN')
 // 新建尚无学生的学院也能分配学院账号。
 ok(await f.api('auth','provisionAccount',[{username:'college-empty',password,role:'college_administrator',college:'另一学院',permissions:[]}],f.system.accessToken))
 const round=ok(await f.api('admin','createRound',[{name:'学院年级限定',academicYear:'2026—2027'}],token))
 const base={...sessionInput(),roundId:round.id,collegeIds:[ownCollege.id],collegeYears:[1]}
 const allowed=ok(await f.api('admin','saveSession',[base],token))
 const blocked=ok(await f.api('admin','saveSession',[{...base,collegeIds:[other.id]}],token))
 const wrongYear=ok(await f.api('admin','saveSession',[{...base,collegeYears:[2]}],token))
 const future=ok(await f.api('admin','saveSession',[{...base,bookingOpenAt:base.date+'T00:00'}],token))
 const slots=ok(await f.api('appointment','getSlots',[],user.accessToken))
 assert(slots.some(s=>s.id===allowed.id));assert(!slots.some(s=>s.id===blocked.id||s.id===wrongYear.id))
 assert.equal(slots.find(s=>s.id===future.id).statusText,'预约尚未开放')
 const browser=ok(await f.api('appointment','getSlotBrowser',[{page:1,pageSize:20,date:base.date}],user.accessToken))
 assert.equal(browser.total,2);assert.equal(browser.items.length,2)
 error(await f.api('appointment','getSlot',[blocked.id],user.accessToken),'NOT_FOUND')
 for(const slot of [blocked,wrongYear])error(await f.api('appointment','createBooking',[{slotId:slot.id,requestId:randomUUID()}],user.accessToken),'FORBIDDEN')
 error(await f.api('appointment','createBooking',[{slotId:future.id,requestId:randomUUID()}],user.accessToken),'SESSION_UNAVAILABLE')
 const booking=ok(await f.api('appointment','createBooking',[{slotId:allowed.id,requestId:randomUUID()}],user.accessToken))
 error(await f.api('appointment','rescheduleBooking',[{bookingId:booking.id,slotId:blocked.id,requestId:randomUUID(),expectedVersion:1}],user.accessToken),'FORBIDDEN')
 assert.equal(ok(await f.api('appointment','getBooking',[booking.id],user.accessToken)).slotId,allowed.id)
 error(await f.api('admin','saveSession',[{...base,collegeYears:[2]},allowed.id,allowed.version],token),'CONFLICT')
 error(await f.api('admin','saveSession',[{...base,bookingOpenAt:base.bookingDeadline}],token),'INVALID_ARGUMENT')
 error(await f.api('admin','saveSession',[{...base,collegeIds:[randomUUID()]}],token),'INVALID_ARGUMENT')
 ok(await f.api('admin','saveCollege',[{id:ownCollege.id,version:ownCollege.version,name:'更名学院'}],token))
 assert.equal(ok(await f.api('auth','getStudent',[],user.accessToken)).college,'更名学院')
 assert.equal(ok(await f.api('auth','getSession',[],teacherLogin.accessToken)).access.college,'更名学院')
 assert.equal(ok(await f.api('admin','getStudentPage',[{page:1,pageSize:20}],teacherLogin.accessToken)).total,1)
 assert.deepEqual(ok(await f.api('admin','getSession',[allowed.id],token)).collegeIds,[ownCollege.id])
 assert(ok(await f.api('appointment','getSlots',[],user.accessToken)).some(s=>s.id===allowed.id))
 error(await f.api('admin','saveCollege',[{id:ownCollege.id,version:ownCollege.version,name:'过期修改'}],token),'VERSION_CONFLICT')
 assert.equal((await f.db.query('SELECT college FROM fitness.college_access WHERE account_id=$1',[teacher.id])).rows[0].college,'更名学院')
 assert.equal((await f.db.query('SELECT count(*) AS n FROM fitness.bookings WHERE student_id=$1',[person.id])).rows[0].n,1)
})

test('签到拒绝关闭或暂停场次，失败不写签到状态与事件，开放后可正常签到',async t=>{
 const f=await fixture(t),admin=await login(f);await roster(f,admin.accessToken)
 const user=await login(f,'000001')
 const round=ok(await f.api('admin','createRound',[{name:'签到状态边界',academicYear:'2026—2027'}],admin.accessToken))
 const slot=ok(await f.api('admin','saveSession',[{...sessionInput(),roundId:round.id}],admin.accessToken))
 const booking=ok(await f.api('appointment','createBooking',[{slotId:slot.id,requestId:'state-check'}],user.accessToken))
 await f.db.query("UPDATE fitness.sessions SET start_at=clock_timestamp()-interval '1 minute',end_at=clock_timestamp()+interval '1 hour',booking_deadline=clock_timestamp()-interval '2 minutes',cancel_until=clock_timestamp()-interval '2 minutes' WHERE id=$1",[slot.id])
 for(const state of ['closed','paused']){
  await f.db.query('UPDATE fitness.sessions SET state=$2 WHERE id=$1',[slot.id,state])
  error(await f.api('checkin','changeBooking',[booking.id,'checkin',1],admin.accessToken),'SESSION_UNAVAILABLE')
  const row=(await f.db.query('SELECT status,version,checked_in_at FROM fitness.bookings WHERE id=$1',[booking.id])).rows[0]
  assert.equal(row.status,'reserved');assert.equal(row.version,1);assert.equal(row.checked_in_at,null)
  assert.equal(Number((await f.db.query("SELECT count(*) AS n FROM fitness.booking_events WHERE booking_id=$1 AND action='checkin'",[booking.id])).rows[0].n),0)
 }
 await f.db.query("UPDATE fitness.sessions SET state='open' WHERE id=$1",[slot.id])
 assert.equal(ok(await f.api('checkin','changeBooking',[booking.id,'checkin',1],admin.accessToken)).status,'checked_in')
})

test('关联UID遵循账号版本，远端查询期间的停用不能被覆盖',async t=>{
 const f=await fixture(t),admin=await login(f),id=randomUUID(),uid=randomUUID()
 await f.db.query("INSERT INTO fitness.accounts(id,provider,provider_scope,subject,disabled) VALUES($1,'cloudbase','test-school','link-race',true)",[id])
 await f.provider.ensureUser({uid,username:'link-race',password})
 const original=f.provider.getUser
 f.provider.getUser=async value=>{ok(await f.api('auth','setAccountDisabled',[id,true,1],f.system.accessToken));return original(value)}
 error(await f.api('auth','linkAccount',[{accountId:id,uid,version:1}],f.system.accessToken),'VERSION_CONFLICT')
 const row=(await f.db.query('SELECT disabled,version,cloudbase_uid FROM fitness.accounts WHERE id=$1',[id])).rows[0]
 assert.equal(row.disabled,true);assert.equal(row.version,2);assert.equal(row.cloudbase_uid,null)
})

test('关联UID本身不启用停用账号，缺少版本被拒绝，启用须独立操作',async t=>{
 const f=await fixture(t),admin=await login(f),id=randomUUID(),uid=randomUUID()
 await f.db.query("INSERT INTO fitness.accounts(id,provider,provider_scope,subject,disabled) VALUES($1,'cloudbase','test-school','link-disabled',true)",[id])
 await f.provider.ensureUser({uid,username:'link-disabled',password})
 error(await f.api('auth','linkAccount',[{accountId:id,uid}],f.system.accessToken),'INVALID_ARGUMENT')
 ok(await f.api('auth','linkAccount',[{accountId:id,uid,version:1}],f.system.accessToken))
 const row=(await f.db.query('SELECT disabled,version,cloudbase_uid FROM fitness.accounts WHERE id=$1',[id])).rows[0]
 assert.equal(row.disabled,true);assert.equal(row.cloudbase_uid,uid);assert.equal(row.version,2)
 error(await f.api('auth','login',['link-disabled',password]),'FORBIDDEN')
 ok(await f.api('auth','setAccountDisabled',[id,false,2],f.system.accessToken))
 assert.equal(ok(await f.api('auth','login',['link-disabled',password])).uid,uid)
})

test('导入拒绝超过数据库三位小数的测量值，合法精度评分落库保持一致',async t=>{
 const f=await fixture(t),admin=await login(f);await roster(f,admin.accessToken)
 const header='学号,姓名,性别,年级,身高,体重,肺活量,50米跑,坐位体前屈,立定跳远,力量,耐力跑\n'
 const cells=['000001','测试甲','男','1','172','62','3800','6.700','12','230','12','245']
 const meta={roundId:f.roundId,name:'精度边界',academicYear:'2026—2027',date:new Date(Date.now()-86400000).toISOString().slice(0,10)}
 for(const [column,value] of [[7,'6.7004'],[7,'6.700000001'],[4,'172.0004'],[8,'-0.0004']]){
  const row=[...cells];row[column]=value
  const preview=ok(await f.api('admin','previewImport',[header+row.join(','),meta],admin.accessToken))
  assert.equal(preview.invalid,1);assert.equal(preview.valid,0);assert.match(preview.rows[0].errors.join(','),/三位小数/)
  error(await f.api('admin','confirmImport',[preview.token],admin.accessToken),'CONFLICT')
 }
 const preview=ok(await f.api('admin','previewImport',[header+cells.join(','),meta],admin.accessToken))
 const batch=ok(await f.api('admin','confirmImport',[preview.token],admin.accessToken))
 const report=batch.records[0].report,evaluate=require('../dist/.build/miniprogram/domain/scoring').evaluateReport
 assert.equal(report.items.find(x=>x.id==='sprint').value,6.7)
 assert.equal(report.items.find(x=>x.id==='sprint').score,100)
 assert.equal(report.totalScore,evaluate(report).totalScore)
})

test('确认导入重新拒绝旧预览中的超精度测量值，整批回滚',async t=>{
 const f=await fixture(t),admin=await login(f);await roster(f,admin.accessToken)
 const csv='学号,姓名,性别,年级,身高,体重,肺活量,50米跑,坐位体前屈,立定跳远,力量,耐力跑\n000001,测试甲,男,1,172,62,3800,6.7,12,230,12,245'
 const meta={roundId:f.roundId,name:'旧预览精度',academicYear:'2026—2027',date:new Date(Date.now()-86400000).toISOString().slice(0,10)}
 const preview=ok(await f.api('admin','previewImport',[csv,meta],admin.accessToken)),row=(await f.db.query('SELECT payload FROM fitness.import_rows WHERE job_id=$1',[preview.token])).rows[0].payload
 row.record.report.items.find(x=>x.id==='sprint').value=6.7004
 await f.db.query('UPDATE fitness.import_rows SET payload=$2 WHERE job_id=$1',[preview.token,JSON.stringify(row)])
 error(await f.api('admin','confirmImport',[preview.token],admin.accessToken),'INVALID_ARGUMENT')
 assert.equal(Number((await f.db.query('SELECT count(*) AS n FROM fitness.result_batches')).rows[0].n),0)
 assert.equal((await f.db.query('SELECT state FROM fitness.import_jobs WHERE id=$1',[preview.token])).rows[0].state,'preview')
})

test('预约分页在数据库限制读取量，学生信息批量装配且筛选在分页前生效',async t=>{
 const f=await fixture(t),admin=await login(f)
 const round=ok(await f.api('admin','createRound',[{name:'分页边界',academicYear:'2026—2027'}],admin.accessToken))
 const slot=ok(await f.api('admin','saveSession',[{...sessionInput(),capacity:30,roundId:round.id}],admin.accessToken))
 for(let i=0;i<25;i++){
  const student=randomUUID()
  await f.db.query("INSERT INTO fitness.students(id,student_no,name,college,class_name) VALUES($1,$2,$3,'学院','班级')",[student,String(900000+i),'分页学生'+i])
  const hash=require('node:crypto').createHash('sha256').update('test-booking-'+i).digest('hex')
  await f.db.query("INSERT INTO fitness.bookings(id,student_id,round_id,session_id,status,credential_hash) VALUES($1,$2,$3,$4,'reserved',$5)",[randomUUID(),student,round.id,slot.id,hash])
 }
 const queries=[],connect=f.pool.connect
 f.pool.connect=async()=>{const c=await connect(),query=c.query;c.query=(sql,args)=>{queries.push(sql);return query(sql,args)};return c}
 const first=ok(await f.api('admin','getBookingPage',[{page:1,pageSize:20}],admin.accessToken))
 assert.equal(first.total,25);assert.equal(first.items.length,20)
 assert.equal(queries.filter(sql=>sql.startsWith('SELECT * FROM fitness.students')).length,1)
 // 筛选在数据库分页前生效：列表查询带 LIMIT/OFFSET（参数随筛选动态顺延，计数与分页共用同一 WHERE）。
 assert(queries.some(sql=>/LIMIT \$\d+ OFFSET \$\d+/.test(sql)))
 const next=ok(await f.api('admin','getBookingPage',[{page:2,pageSize:20}],admin.accessToken))
 assert.equal(next.items.length,5);assert(next.items.every(row=>!first.items.some(old=>old.id===row.id)))
 const filtered=ok(await f.api('admin','getBookingPage',[{page:1,pageSize:20,search:'900024',attendance:'pending'}],admin.accessToken))
 assert.equal(filtered.total,1);assert.equal(filtered.items[0].student.studentNo,'900024')
 await f.db.query("UPDATE fitness.bookings SET status='withdrawn' WHERE id=$1",[filtered.items[0].id])
 const signed=ok(await f.api('admin','getBookingPage',[{page:1,pageSize:20,search:'900024',attendance:'signed'}],admin.accessToken))
 assert.equal(signed.total,1,'服务端分页保留原已签到筛选对历史/结束状态的兼容口径')
})
test('预约分页按模拟项目字段筛选，旧整场保持可查且条件在数据库分页前生效',async t=>{
 const f=await fixture(t),admin=await login(f)
 const round=ok(await f.api('admin','createRound',[{name:'项目分页',academicYear:'2026—2027'}],admin.accessToken))
 const slot=ok(await f.api('admin','saveSession',[{...sessionInput(),capacity:30,roundId:round.id}],admin.accessToken))
 const rows=[['vital','测试甲'],['vital','测试乙'],['sprint','测试丙'],[null,'整场丁'],[null,'整场戊']]
 for(const [index,[itemCode,name]] of rows.entries()){
   const student=randomUUID(),hash=require('node:crypto').createHash('sha256').update('project-page-'+index).digest('hex')
   await f.db.query("INSERT INTO fitness.students(id,student_no,name,college,class_name) VALUES($1,$2,$3,'学院','班级')",[student,String(910000+index),name])
   await f.db.query("INSERT INTO fitness.bookings(id,student_id,round_id,session_id,status,credential_hash,item_code) VALUES($1,$2,$3,$4,'reserved',$5,$6)",[randomUUID(),student,round.id,slot.id,hash,itemCode])
 }
 assert.equal(ok(await f.api('admin','getBookingPage',[{page:1,pageSize:20}],admin.accessToken)).total,5)
 const vital=ok(await f.api('admin','getBookingPage',[{page:1,pageSize:20,itemCode:'vital'}],admin.accessToken))
 assert.equal(vital.total,2);assert(vital.items.every(r=>r.itemCode==='vital'&&r.itemName==='肺活量'))
 const second=ok(await f.api('admin','getBookingPage',[{page:2,pageSize:1,itemCode:'vital'}],admin.accessToken))
 assert.equal(second.total,2);assert.equal(second.items.length,1);assert.equal(second.items[0].itemCode,'vital');assert.notEqual(second.items[0].id,vital.items[0].id)
 const whole=ok(await f.api('admin','getBookingPage',[{page:1,pageSize:20,itemCode:'whole'}],admin.accessToken))
 assert.equal(whole.total,2);assert(whole.items.every(r=>!r.itemCode&&r.itemName===undefined))
 const filtered=ok(await f.api('admin','getBookingPage',[{page:1,pageSize:20,itemCode:'sprint',search:'测试丙'}],admin.accessToken))
 assert.equal(filtered.total,1);assert.equal(filtered.items[0].itemName,'50米跑')
 error(await f.api('admin','getBookingPage',[{page:1,pageSize:20,itemCode:'unknown'}],admin.accessToken),'INVALID_ARGUMENT')
})
test('取消截止独立配置且不晚于场次开始',async t=>{
 const f=await fixture(t),admin=await login(f)
 const round=ok(await f.api('admin','createRound',[{name:'截止测试',academicYear:'2026—2027'}],admin.accessToken))
 const input={...sessionInput(),roundId:round.id,cancelUntil:futureDay()+'T08:30'}
 ok(await f.api('admin','saveSession',[input],admin.accessToken))
 const row=(await f.db.query('SELECT extract(epoch FROM cancel_until-booking_deadline) AS gap FROM fitness.sessions')).rows[0]
 assert.equal(Number(row.gap),1800)
  const saved=ok(await f.api('admin','getSessions',[],admin.accessToken))[0]
  ok(await f.api('admin','saveSession',[{...input,cancelUntil:futureDay()+'T08:45'},saved.id,saved.version],admin.accessToken))
 error(await f.api('admin','saveSession',[{...input,cancelUntil:futureDay()+'T09:01'}],admin.accessToken),'INVALID_ARGUMENT')
})
test('成绩分页只返回批次摘要，不装载整批报告',async t=>{
 const f=await fixture(t),admin=await login(f)
 const result=ok(await f.api('admin','getResultBatchPage',[{page:1,pageSize:20}],admin.accessToken))
 assert.equal(result.total,0);assert.deepEqual(result.items,[])
  const people=ok(await f.api('admin','getStudentPage',[{page:1,pageSize:20}],admin.accessToken))
  assert.equal(people.total,0)
  const sessions=ok(await f.api('admin','getSessionPage',[{page:1,pageSize:20}],admin.accessToken))
  assert.equal(sessions.total,0)
  const overview=ok(await f.api('admin','getOverview',[],admin.accessToken))
  assert.equal(overview.pending,0)
})
async function roster(f,adminToken) {
  assert.equal(ok(await f.api('admin','importStudents',[studentCsv],adminToken)),1)
  const students=ok(await f.api('admin','getStudents',[],adminToken))
  ok(await f.api('auth','provisionAccount',[{username:'000001',password,studentId:students[0].id}],f.system.accessToken))
  return students[0]
}
test('SQL 后端初始为空，真实密码登录、登出、账号禁用；拒绝伪造身份',async t=>{
  const f=await fixture(t)
  error(await f.api('admin','getStudents'), 'UNAUTHENTICATED')
  error(await f.api('auth','login',['admin','bad-password']), 'UNAUTHENTICATED')
  const session=await login(f)
  assert.match(session.accessToken,/^test-platform\./)
  assert.deepEqual(ok(await f.api('admin','getStudents',[],session.accessToken)),[])
  error(await f.backend.dispatch('admin',{action:'getStudents',args:[],accountId:randomUUID()}),'INVALID_ARGUMENT')
  ok(await f.api('auth','logout',[],session.accessToken))
  error(await f.api('admin','getStudents',[],session.accessToken),'UNAUTHENTICATED')
  const another=await login(f)
  await f.db.query("UPDATE fitness.accounts SET disabled=true WHERE subject='admin'")
  error(await f.api('admin','getStudents',[],another.accessToken),'FORBIDDEN')
})
test('学生名单不等于登录身份；仅管理员预录账号及关联学生，首次密码登录关联可信微信',async t=>{
  const f=await fixture(t), admin=await login(f)
  const student=await roster(f,admin.accessToken)
  const wx={appId:'test-app',openId:'verified-openid'}
  const user=await login(f,'000001',wx)
  assert.equal(ok(await f.api('auth','getStudent',[],user.accessToken)).studentNo,'000001')
  const wechat=ok(await f.api('auth','getSession',[],user.accessToken))
  assert.equal(wechat.student.id,student.id)
  error(await f.api('admin','getStudents',[],user.accessToken),'FORBIDDEN')
  error(await f.api('auth','provisionAccount',[{username:'evil',password,role:'administrator'}],user.accessToken),'FORBIDDEN')
  error(await f.api('auth','bindStudent',[{studentNo:'000001',name:'测试甲'}],user.accessToken),'FORBIDDEN')
  error(await f.backend.dispatch('auth',{action:'loginWechat',args:[],openId:'verified-openid'}),'INVALID_ARGUMENT')
  const hashRows=await f.db.query('SELECT password_hash FROM fitness.password_credentials')
  assert.equal(hashRows.rows.length,0,'平台管理密码，本地凭据表不再写入')
  const tokens=await f.db.query('SELECT token_hash FROM fitness.account_sessions')
  assert.equal(tokens.rows.length,0,'平台管理会话，本地会话表不再写入')
})
test('真实 SQL 预约、幂等、名额与改约、取消、学生归属查询形成闭环',async t=>{
  const f=await fixture(t), admin=await login(f)
  await roster(f,admin.accessToken)
  const student=await login(f,'000001')
  const round=ok(await f.api('admin','createRound',[{name:'测试轮次',academicYear:'2026—2027'}],admin.accessToken))
  const first=ok(await f.api('admin','saveSession',[{...sessionInput(),roundId:round.id}],admin.accessToken))
  const second=ok(await f.api('admin','saveSession',[{...sessionInput(),roundId:round.id,title:'第二场'}],admin.accessToken))
  const input={slotId:first.id,requestId:'create-1'}
  const booking=ok(await f.api('appointment','createBooking',[input],student.accessToken))
  assert.equal(booking.status,'reserved')
  assert.match(booking.credential,/^[a-f0-9]{64}$/)
  const stored=(await f.db.query('SELECT response FROM fitness.idempotency_requests')).rows[0].response
  assert.equal(JSON.stringify(stored).includes(booking.credential),false,'幂等记录不得保存凭证原文')
  const cipher=require('../dist/.build/cloudfunctions/backend/crypto').createCrypto('ab'.repeat(32))
  const old=JSON.parse(cipher.open(stored.encrypted))
  await f.db.query('UPDATE fitness.idempotency_requests SET response=$1',[JSON.stringify(old)])
  const c=await f.pool.connect()
  try{
    assert.equal(await require('../scripts/encrypt-idempotency.cjs').encryptLegacy(c,cipher),1)
    assert.equal(await require('../scripts/encrypt-idempotency.cjs').encryptLegacy(c,cipher),0)
  }finally{c.release()}
  assert.deepEqual(ok(await f.api('appointment','createBooking',[input],student.accessToken)),booking)
  error(await f.api('appointment','createBooking',[{slotId:second.id,requestId:'create-2'}],student.accessToken),'DUPLICATE_BOOKING')
  assert.equal(ok(await f.api('appointment','getSlot',[first.id],student.accessToken)).remaining,0)
  const moved=ok(await f.api('appointment','rescheduleBooking',[{bookingId:booking.id,slotId:second.id,requestId:'move'}],student.accessToken))
  assert.equal(moved.id,booking.id)
  assert.notEqual(moved.credential,booking.credential)
  const queried=ok(await f.api('appointment','getBooking',[booking.id],student.accessToken))
  assert.equal(queried.credential,moved.credential)
  error(await f.api('checkin','findCredential',[booking.credential],admin.accessToken),'NOT_FOUND')
  const codeSearch=ok(await f.api('admin','getBookingPage',[{page:1,pageSize:20,search:moved.credential}],admin.accessToken))
  assert.equal(codeSearch.total,1)
  assert.equal(codeSearch.items[0].id,booking.id)
  assert.equal(ok(await f.api('appointment','getSlot',[first.id],student.accessToken)).remaining,1)
  ok(await f.api('appointment','cancelBooking',[booking.id,{requestId:'cancel'}],student.accessToken))
  assert.equal(ok(await f.api('appointment','getSlot',[second.id],student.accessToken)).remaining,1)
  const events=await f.db.query('SELECT action FROM fitness.booking_events ORDER BY occurred_at')
  assert.deepEqual(events.rows.map(x=>x.action),['create','reschedule','cancel'])
})
test('名单导入整批回滚，重复学号拦截；学生批量更新及管理分页来自数据库',async t=>{
  const f=await fixture(t), admin=await login(f)
  error(await f.api('admin','importStudents',[studentCsv+'\n000001,重复,男,1,测试学院,测试班,海棠校区'],admin.accessToken),'CONFLICT')
  assert.deepEqual(ok(await f.api('admin','getStudents',[],admin.accessToken)),[])
  const student=await roster(f,admin.accessToken)
  const updated=ok(await f.api('admin','updateStudents',[[student.id],{college:'新学院',className:'新班级'}],admin.accessToken))
  assert.equal(updated[0].college,'新学院')
  const page=ok(await f.api('admin','getBookingPage',[{page:1,pageSize:20,attendance:'all'}],admin.accessToken))
  assert.deepEqual(page,{items:[],total:0,page:1,pageSize:20,sessions:[]})
})
test('成绩导入预览持久化、确认幂等、发布撤回及学生只能读取已发布本人成绩',async t=>{
  const f=await fixture(t), admin=await login(f)
  await roster(f,admin.accessToken)
  const user=await login(f,'000001')
  const csv='学号,姓名,性别,年级,身高,体重,肺活量,50米跑,坐位体前屈,立定跳远,力量,耐力跑\n000001,测试甲,男,1,172,62,3800,7.8,12,230,12,245'
  const meta={roundId:f.roundId,name:'正式测试批次',academicYear:'2026—2027',date:new Date(Date.now()-86400000).toISOString().slice(0,10)}
  const preview=ok(await f.api('admin','previewImport',[csv,meta],admin.accessToken))
  assert.equal(preview.valid,1)
  const batch=ok(await f.api('admin','confirmImport',[preview.token],admin.accessToken))
  assert.equal(batch.published,false)
  assert.deepEqual(ok(await f.api('fitness','getReports',[],user.accessToken)),[])
  assert.equal(ok(await f.api('admin','confirmImport',[preview.token],admin.accessToken)).id,batch.id)
  const published=ok(await f.api('admin','setPublished',[batch.id,true,batch.version],admin.accessToken))
  const reports=ok(await f.api('fitness','getReports',[],user.accessToken))
  assert.equal(reports.length,1)
  assert.equal(reports[0].batch,'正式测试批次')
  assert.equal(typeof reports[0].totalScore,'number')
  ok(await f.api('admin','setPublished',[batch.id,false,published.version],admin.accessToken))
  assert.deepEqual(ok(await f.api('fitness','getReports',[],user.accessToken)),[])
})
test('签到仅在时段内成功；重复扫码返回原签到，错误凭证和过期时段拒绝',async t=>{
  const f=await fixture(t), admin=await login(f)
  await roster(f,admin.accessToken)
  const student=await login(f,'000001')
  const round=ok(await f.api('admin','createRound',[{name:'测试轮次',academicYear:'2026—2027'}],admin.accessToken))
  const session=ok(await f.api('admin','saveSession',[{...sessionInput(),roundId:round.id}],admin.accessToken))
  const booking=ok(await f.api('appointment','createBooking',[{slotId:session.id,requestId:'a'}],student.accessToken))
  error(await f.api('checkin','changeBooking',[booking.id,'checkin',1],admin.accessToken),'CHECKIN_OUTSIDE_WINDOW')
  await f.db.query("UPDATE fitness.sessions SET start_at=clock_timestamp()-interval '1 minute',end_at=clock_timestamp()+interval '1 hour',booking_deadline=clock_timestamp()-interval '2 minutes',cancel_until=clock_timestamp()-interval '2 minutes' WHERE id=$1",[session.id])
  const signed=ok(await f.api('checkin','changeBooking',[booking.id,'checkin',1],admin.accessToken))
  assert.equal(signed.status,'checked_in')
  assert(signed.checkedInAt)
  assert.deepEqual(ok(await f.api('checkin','changeBooking',[booking.id,'checkin',1],admin.accessToken)),signed)
  error(await f.api('checkin','findCredential',['bad-code'],admin.accessToken),'NOT_FOUND')
  const credential=ok(await f.api('checkin','findCredential',[booking.credential],admin.accessToken))
  assert.equal(credential.status,'checked_in')
  const shortCode=booking.id.replaceAll('-','').slice(0,10).toUpperCase()
  assert.equal(ok(await f.api('checkin','findCredential',[shortCode],admin.accessToken)).id,booking.id)
  assert.equal(ok(await f.api('checkin','findCredential',[shortCode.toLowerCase()],admin.accessToken)).id,booking.id)
  error(await f.api('checkin','findCredential',[shortCode],student.accessToken),'FORBIDDEN')
  assert.equal(ok(await f.api('admin','getSessions',[],admin.accessToken))[0].checkedIn,1)
  const compact=shortCode.toLowerCase()+'f'.repeat(22)
  const collision=[compact.slice(0,8),compact.slice(8,12),compact.slice(12,16),compact.slice(16,20),compact.slice(20)].join('-')
  await f.db.query("INSERT INTO fitness.bookings(id,student_id,round_id,session_id,status,credential_hash) SELECT $2,student_id,round_id,session_id,'cancelled',$3 FROM fitness.bookings WHERE id=$1",[booking.id,collision,'f'.repeat(64)])
  error(await f.api('checkin','findCredential',[shortCode],admin.accessToken),'INVALID_ARGUMENT')
  assert.equal(ok(await f.api('checkin','findCredential',[booking.credential],admin.accessToken)).id,booking.id)
})
test('平台密码重置后拒绝旧令牌时，业务接口同步拒绝',async t=>{
  const f=await fixture(t), admin=await login(f)
  await roster(f,admin.accessToken)
  const user=await login(f,'000001')
  const row=(await f.db.query("SELECT id FROM fitness.accounts WHERE subject='000001'")).rows[0]
  ok(await f.api('auth','resetPassword',[row.id,'New-test-password-456!'],f.system.accessToken))
  error(await f.api('auth','getStudent',[],user.accessToken), 'UNAUTHENTICATED')
  const renewed=ok(await f.api('auth','login',['000001','New-test-password-456!']))
  assert.equal(renewed.student.studentNo,'000001')
})
test('低于计分档的成绩保留待核分，禁止发布；过期预览不能确认',async t=>{
  const f=await fixture(t),admin=await login(f)
  await roster(f,admin.accessToken)
  const csv='学号,姓名,性别,年级,身高,体重,肺活量,50米跑,坐位体前屈,立定跳远,力量,耐力跑\n000001,测试甲,男,1,172,62,3800,7.8,12,230,0,245'
  const meta={roundId:f.roundId,name:'待核分批次',academicYear:'2026—2027',date:new Date(Date.now()-86400000).toISOString().slice(0,10)}
  const preview=ok(await f.api('admin','previewImport',[csv,meta],admin.accessToken))
  const batch=ok(await f.api('admin','confirmImport',[preview.token],admin.accessToken))
  assert.equal(batch.records[0].report.totalScore,null)
  error(await f.api('admin','setPublished',[batch.id,true,batch.version],admin.accessToken),'CONFLICT')
  const expired=ok(await f.api('admin','previewImport',[csv,meta],admin.accessToken))
  await f.db.query("UPDATE fitness.import_jobs SET created_at=clock_timestamp()-interval '2 hours',expires_at=clock_timestamp()-interval '1 hour' WHERE id=$1",[expired.token])
  error(await f.api('admin','confirmImport',[expired.token],admin.accessToken),'IMPORT_EXPIRED')
})

test('账号分页查询、停用即时阻断及自我停用保护',async t=>{
  const f=await fixture(t),admin=await login(f)
  await roster(f,admin.accessToken)
  const user=await login(f,'000001')
  const page=ok(await f.api('auth','getAccounts',[{page:1,pageSize:20,search:'000001'}],f.system.accessToken))
  assert.equal(page.total,1)
  assert.equal(page.items[0].studentNo,'000001')
  assert.equal(JSON.stringify(page).includes(password),false)
  error(await f.api('auth','getAccounts',[{page:1,pageSize:20}],user.accessToken),'FORBIDDEN')
  const a=page.items[0]
  ok(await f.api('auth','setAccountDisabled',[a.id,true,a.version],f.system.accessToken))
  error(await f.api('auth','getStudent',[],user.accessToken),'FORBIDDEN')
  error(await f.api('auth','setAccountDisabled',[a.id,false,a.version],f.system.accessToken),'VERSION_CONFLICT')
  ok(await f.api('auth','setAccountDisabled',[a.id,false,a.version+1],f.system.accessToken))
  assert.equal(ok(await f.api('auth','getStudent',[],user.accessToken)).studentNo,'000001')
  const me=ok(await f.api('auth','getAccounts',[{page:1,pageSize:20,search:'system-owner'}],f.system.accessToken)).items[0]
  error(await f.api('auth','setAccountDisabled',[me.id,true,me.version],f.system.accessToken),'CONFLICT')
})

test('成绩核分、修订版本、发布保护和原始值审计形成闭环',async t=>{
  const f=await fixture(t),admin=await login(f)
  await roster(f,admin.accessToken)
  const csv='学号,姓名,性别,年级,身高,体重,肺活量,50米跑,坐位体前屈,立定跳远,力量,耐力跑\n000001,测试甲,男,1,172,62,3800,7.8,12,230,0,245'
  const meta={roundId:f.roundId,name:'核分批次',academicYear:'2026—2027',date:new Date(Date.now()-86400000).toISOString().slice(0,10)}
  const preview=ok(await f.api('admin','previewImport',[csv,meta],admin.accessToken))
  let batch=ok(await f.api('admin','confirmImport',[preview.token],admin.accessToken))
  const reportId=batch.records[0].report.id
  const patch={reportId,batchVersion:batch.version,reason:'依据学校核分通知第1号',items:[{id:'pullup',status:'measured',value:0,review:{score:0,bonus:0}}]}
  error(await f.api('admin','reviseReport',[{...patch,reason:''}],admin.accessToken),'INVALID_ARGUMENT')
  batch=ok(await f.api('admin','reviseReport',[{...patch,responseScope:'report'}],admin.accessToken))
  assert.equal(batch.records.length,1)
  assert.equal(typeof batch.records[0].report.totalScore,'number')
  assert.equal(batch.records[0].report.items.find(x=>x.id==='pullup').scoreSource,'school_review')
  const user=await login(f,'000001')
  error(await f.api('admin','reviseReport',[{...patch,batchVersion:batch.version}],user.accessToken),'FORBIDDEN')
  const invalid={reportId,batchVersion:batch.version,reason:'校验失败整批回滚',items:[{id:'pullup',status:'measured',value:12},{id:'sprint',status:'measured',value:-1}]}
  error(await f.api('admin','reviseReport',[invalid],admin.accessToken),'INVALID_ARGUMENT')
  assert.deepEqual(ok(await f.api('admin','getResultBatches',[],admin.accessToken))[0],batch)
  error(await f.api('admin','reviseReport',[patch],admin.accessToken),'VERSION_CONFLICT')
  batch=ok(await f.api('admin','setPublished',[batch.id,true,batch.version],admin.accessToken))
  const visible=ok(await f.api('fitness','getReports',[],user.accessToken))[0]
  const {evaluateReport}=require('../dist/.build/miniprogram/domain/scoring')
  assert.equal(evaluateReport(visible).totalScore,visible.totalScore)
  error(await f.api('admin','reviseReport',[{...patch,batchVersion:batch.version}],admin.accessToken),'CONFLICT')
  batch=ok(await f.api('admin','setPublished',[batch.id,false,batch.version],admin.accessToken))
  batch=ok(await f.api('admin','reviseReport',[{reportId,batchVersion:batch.version,reason:'核实为免测，保留审批依据',items:[{id:'pullup',status:'exempt',value:null}]}],admin.accessToken))
  assert.equal(batch.records[0].report.totalScore,null)
  error(await f.api('admin','setPublished',[batch.id,true,batch.version],admin.accessToken),'CONFLICT')
  const history=ok(await f.api('admin','getReportRevisions',[reportId],admin.accessToken))
  assert.equal(history.length,2)
  assert.equal(history[0].before.items.find(x=>x.id==='pullup').value,0)
  assert.equal(history[0].after.items.find(x=>x.id==='pullup').status,'exempt')
  batch=ok(await f.api('admin','reviseReport',[{reportId,batchVersion:batch.version,reason:'补测录入',items:[{id:'pullup',status:'measured',value:12}]}],admin.accessToken))
  const corrected=batch.records[0].report.items.find(x=>x.id==='pullup')
  assert.equal(corrected.scoreSource,undefined)
  assert.equal(typeof batch.records[0].report.totalScore,'number')
})

test('轮次归属返回、联系方式保存和过期清理保留已确认任务与有效数据',async t=>{
  const f=await fixture(t),admin=await login(f)
  const round=ok(await f.api('admin','createRound',[{name:'第一轮',academicYear:'2026—2027'}],admin.accessToken))
  assert.equal(ok(await f.api('admin','saveSession',[{...sessionInput(),roundId:round.id}],admin.accessToken)).roundId,round.id)
  const contact={name:'体测办公室',phone:'12345678',wechat:'',email:'',office:'体育馆',hours:'工作日'}
  ok(await f.api('admin','setAdminContact',[contact],admin.accessToken))
  assert.deepEqual(ok(await f.api('auth','getAdminContact',[],admin.accessToken)),contact)
  await roster(f,admin.accessToken)
  const csv='学号,姓名,性别,年级,身高,体重,肺活量,50米跑,坐位体前屈,立定跳远,力量,耐力跑\n000001,测试甲,男,1,172,62,3800,7.8,12,230,12,245'
  const meta={roundId:f.roundId,name:'清理测试',academicYear:'2026—2027',date:new Date(Date.now()-86400000).toISOString().slice(0,10)}
  const old=ok(await f.api('admin','previewImport',[csv,meta],admin.accessToken))
  const committed=ok(await f.api('admin','previewImport',[csv,meta],admin.accessToken))
  ok(await f.api('admin','confirmImport',[committed.token],admin.accessToken))
  const active=ok(await f.api('admin','previewImport',[csv,meta],admin.accessToken))
  await f.db.query("UPDATE fitness.import_jobs SET created_at=clock_timestamp()-interval '2 hours',expires_at=clock_timestamp()-interval '1 hour' WHERE id=ANY($1::uuid[])",[[old.token,committed.token]])
  const account=(await f.db.query("SELECT id FROM fitness.accounts WHERE subject='admin'")).rows[0].id
  for(const [id,expired] of [['expired',true],['active',false]])await f.db.query("INSERT INTO fitness.idempotency_requests(account_id,operation,request_id,request_hash,response,created_at,expires_at) VALUES($1,'createBooking',$2,$3,'{}',clock_timestamp()-interval '2 days',clock_timestamp()+($4::int * interval '1 day'))",[account,id,'a'.repeat(64),expired?-1:1])
  const user=await login(f,'000001')
  error(await f.api('admin','cleanupExpired',[{limit:100}],user.accessToken),'FORBIDDEN')
  error(await f.api('admin','cleanupExpired',[{limit:501}],admin.accessToken),'INVALID_ARGUMENT')
  const cleanup=ok(await f.api('admin','cleanupExpired',[{limit:100}],admin.accessToken))
  assert.equal(cleanup.importJobs,1)
  assert.equal(cleanup.idempotencyRequests,1)
  assert.equal((await f.db.query('SELECT request_id FROM fitness.idempotency_requests')).rows[0].request_id,'active')
  assert.equal((await f.db.query('SELECT count(*) AS n FROM fitness.import_rows WHERE job_id=$1',[old.token])).rows[0].n,0)
  assert.equal((await f.db.query('SELECT count(*) AS n FROM fitness.import_jobs WHERE id=ANY($1::uuid[])',[[committed.token,active.token]])).rows[0].n,2)
  assert.equal(ok(await f.api('admin','confirmImport',[committed.token],admin.accessToken)).records.length,1)
})
test('SQL 审计写入失败使预约与幂等结果一并回滚，原请求可以重试',async t=>{
  const f=await fixture(t),admin=await login(f)
  await roster(f,admin.accessToken)
  const user=await login(f,'000001')
  const round=ok(await f.api('admin','createRound',[{name:'测试轮次',academicYear:'2026—2027'}],admin.accessToken))
  const session=ok(await f.api('admin','saveSession',[{...sessionInput(),roundId:round.id}],admin.accessToken))
  await f.db.exec("CREATE FUNCTION fitness.fail_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test-only-event-failure'; END $$; CREATE TRIGGER fail_event BEFORE INSERT ON fitness.booking_events FOR EACH ROW EXECUTE FUNCTION fitness.fail_event();")
  const input={slotId:session.id,requestId:'retry-after-rollback'}
  error(await f.api('appointment','createBooking',[input],user.accessToken),'INTERNAL_ERROR')
  assert.equal((await f.db.query('SELECT * FROM fitness.bookings')).rows.length,0)
  assert.equal((await f.db.query('SELECT * FROM fitness.idempotency_requests')).rows.length,0)
  await f.db.exec('DROP TRIGGER fail_event ON fitness.booking_events')
  assert.equal(ok(await f.api('appointment','createBooking',[input],user.accessToken)).status,'reserved')
})

test('平台 UID 必须预录关联，不能凭用户名、角色或伪造令牌认领业务身份',async t=>{
 const f=await fixture(t)
 const uid=randomUUID()
 await f.provider.ensureUser({uid,username:'unlisted-user',password})
 const outside=await f.provider.login('unlisted-user',password)
 error(await f.api('admin','getStudents',[],outside.accessToken),'FORBIDDEN')
 error(await f.api('auth','login',['unlisted-user',password]),'FORBIDDEN')
 error(await f.api('admin','getStudents',[],'forged-platform-token'),'UNAUTHENTICATED')
 assert.equal((await f.db.query('SELECT * FROM fitness.accounts')).rows.length,2)
})
test('平台刷新令牌轮换，登录态数据来自平台，原本地会话表始终为空',async t=>{
 const f=await fixture(t),admin=await login(f)
 const next=ok(await f.api('auth','refresh',[admin.refreshToken]))
 assert.equal(next.uid,admin.uid)
 assert.notEqual(next.accessToken,admin.accessToken)
 assert.notEqual(next.refreshToken,admin.refreshToken)
 assert(next.expiresAt>Date.now())
 error(await f.api('auth','refresh',[admin.refreshToken]),'UNAUTHENTICATED')
 assert.deepEqual(ok(await f.api('admin','getStudents',[],next.accessToken)),[])
 assert.equal((await f.db.query('SELECT * FROM fitness.account_sessions')).rows.length,0)
})
test('远端预录失败时本地账号保持禁用，重试沿用原业务 ID 且不存密码',async t=>{
 const f=await fixture(t),admin=await login(f)
 ok(await f.api('admin','importStudents',[studentCsv],admin.accessToken))
 const person=ok(await f.api('admin','getStudents',[],admin.accessToken))[0]
 const ensure=f.provider.ensureUser
 const {BusinessError}=require('../dist/.build/cloudfunctions/core/errors')
 f.provider.ensureUser=async()=>{throw new BusinessError('AUTH_SERVICE_UNAVAILABLE','test-only-network')}
 const input={username:'000001',password,studentId:person.id}
 error(await f.api('auth','provisionAccount',[input],f.system.accessToken),'AUTH_SERVICE_UNAVAILABLE')
 const pending=(await f.db.query("SELECT * FROM fitness.accounts WHERE subject='000001'")).rows[0]
 assert.equal(pending.disabled,true)
 assert.equal(pending.cloudbase_uid,null)
 f.provider.ensureUser=ensure
 const result=ok(await f.api('auth','provisionAccount',[input],f.system.accessToken))
 assert.equal(result.id,pending.id)
 assert.equal(result.uid,pending.id)
 assert.equal((await f.db.query('SELECT * FROM fitness.password_credentials')).rows.length,0)
})
test('退出直接由平台撤销会话，过期 access token 不阻止清理对应 refresh token',async t=>{
 const f=await fixture(t),admin=await login(f)
 const verify=f.provider.verify
 const {BusinessError}=require('../dist/.build/cloudfunctions/core/errors')
 f.provider.verify=async()=>{throw new BusinessError('UNAUTHENTICATED','test-only-expired-access')}
 ok(await f.api('auth','logout',[],admin.accessToken))
 f.provider.verify=verify
 error(await f.api('auth','refresh',[admin.refreshToken]),'UNAUTHENTICATED')
})
