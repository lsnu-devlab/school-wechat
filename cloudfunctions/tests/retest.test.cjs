// issue #76：补考全链路（补测场次标记、资格五态、补测预约、补测成绩导入覆盖原成绩、修订历史与覆盖记录）。
// 学院口径：所有人都有补考机会（不按分数卡资格）；补考只在专门的补测时段/补测场次开放；
// 可报全部性别适用项目；不限次数；补测场次挂原成绩轮次；与原预约可共存；补测成绩发布后覆盖原成绩并自动写修订历史。
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {readFileSync,readdirSync}=require('node:fs')
const {join}=require('node:path')
const {randomUUID}=require('node:crypto')
const {PGlite}=require('@electric-sql/pglite')
const {createBackend}=require('../dist/.build/cloudfunctions/backend')
const {createAuthProvider}=require('./support/auth-provider.cjs')

const migrations=join(__dirname,'../../database/migrations')
const HEADER='学号,姓名,性别,年级,身高,体重,肺活量,50米跑,坐位体前屈,立定跳远,力量,耐力跑'
// 上海日期（相对今天 +daysAhead），避免依赖当前时刻/本地时区。
const shanghaiDay=(daysAhead=0)=>new Date(Date.now()+8*3600000+daysAhead*86400000).toISOString().slice(0,10)
const at=(day,time='09:00')=>new Date(day+'T'+time+':00+08:00').getTime()

async function setup(t){
  const db=new PGlite()
  t.after(()=>db.close())
  await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE fitness_runtime;')
  for(const file of readdirSync(migrations).filter(file=>file.endsWith('.sql')).sort())await db.exec(readFileSync(join(migrations,file),'utf8'))
  await db.exec('SET ROLE fitness_runtime')
  await db.query('SELECT * FROM fitness.session_attendance LIMIT 1')
  await db.exec('RESET ROLE')
  const provider=createAuthProvider()
  let queue=Promise.resolve()
  const pool={async connect(){const previous=queue;let release;queue=new Promise(resolve=>{release=resolve});await previous;return {async query(sql,args){const result=await db.query(sql,args);return {rows:result.rows,rowCount:result.affectedRows??result.rows.length}},release}}}
  const scope='test-retest',backend=createBackend(pool,{scope,credentialKey:'14'.repeat(32)},provider),tokens=new Map()
  async function account(username){const id=randomUUID(),uid=randomUUID(),password='Local-only-password-123!';await provider.ensureUser({uid,username,password});await db.query("INSERT INTO fitness.accounts(id,provider,provider_scope,subject,cloudbase_uid) VALUES($1,'cloudbase',$2,$3,$4)",[id,scope,username,uid]);return {id,username,password}}
  async function makeStudent(username,options={}){
    const user=await account(username),studentId=randomUUID(),studentNo=options.studentNo,name=options.name||username
    await db.query('INSERT INTO fitness.students(id,student_no,name,college,class_name,sex,campus,college_year) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[studentId,studentNo,name,options.college||'体育学院',options.className||'体育 2601 班',options.sex||'male',options.campus||'苏稽校区',options.collegeYear||1])
    await db.query("INSERT INTO fitness.student_bindings(id,account_id,student_id,verification_method) VALUES($1,$2,$3,'test-fixture')",[randomUUID(),user.id,studentId])
    return {...user,studentId,studentNo}
  }
  async function makeAdmin(username,options={}){
    const user=await account(username)
    if(options.college){await db.query("INSERT INTO fitness.admin_roles(account_id,role) VALUES($1,'college_administrator')",[user.id]);await db.query('INSERT INTO fitness.college_access(account_id,college,permissions) VALUES($1,$2,$3::text[])',[user.id,options.college,options.permissions||[]])}
    else await db.query("INSERT INTO fitness.admin_roles(account_id,role) VALUES($1,'administrator')",[user.id])
    return user
  }
  async function token(user){if(!tokens.has(user.username)){const r=ok(await backend.dispatch('auth',{action:'login',args:[user.username,user.password]}));tokens.set(user.username,r.accessToken)}return tokens.get(user.username)}
  // 测试便捷写法：action 参数既可以逐个传，也可以传一个数组（数组会被展开为参数列表）。
  const as=user=>async(group,action,...args)=>backend.dispatch(group,{action,args:args.length===1&&Array.isArray(args[0])?args[0]:args,accessToken:await token(user)})
  async function round(year=2026){const id=randomUUID();await db.query('INSERT INTO fitness.test_rounds(id,name,academic_year_start) VALUES($1,$2,$3)',[id,'补考测试轮次'+year,year]);return id}
  return {db,as,makeStudent,makeAdmin,round}
}
const ok=response=>{assert.equal(response.success,true,JSON.stringify(response));return response.data}
const failure=(response,code)=>{assert.equal(response.success,false,JSON.stringify(response));assert.equal(response.error.code,code,JSON.stringify(response.error));return response.error}

function sessionInput(roundId,day,extra={}){
  return {roundId,title:'补测场次',date:day,startTime:'09:00',endTime:'10:00',location:'文体中心一楼 / 田径场',campus:'苏稽校区',capacity:30,state:'open',bookingDeadline:day+' 08:00',cancelUntil:day+' 08:30',...extra}
}
// 初始成绩：甲/乙/丙 三名男生（2026900001..3），供发布原成绩用。
const ORIGINAL_ROWS=[
  '2026900001,甲同学,男,1,172,62,3800,6.7,12,230,12,245',
  '2026900002,乙同学,男,1,170,60,3600,6.9,10,225,10,250',
  '2026900003,丙同学,男,1,168,58,3500,7.1,11,220,11,255',
]
async function publishOriginal(api,roundId,day){
  const csv=[HEADER,...ORIGINAL_ROWS].join('\n')
  const preview=ok(await api('admin','previewImport',[csv,{roundId,name:'第一轮体测',academicYear:'2026—2027',date:day}]))
  assert.equal(preview.invalid,0,JSON.stringify(preview.rows.map(row=>row.errors)))
  const batch=ok(await api('admin','confirmImport',[preview.token]))
  return ok(await api('admin','setPublished',[batch.id,true,batch.version]))
}
async function reportIdOf(db,studentNo,batchId){
  const row=(await db.query('SELECT f.id FROM fitness.fitness_reports f JOIN fitness.students s ON s.id=f.student_id WHERE s.student_no=$1 AND ($2::uuid IS NULL OR f.batch_id=$2) ORDER BY f.created_at DESC LIMIT 1',[studentNo,batchId||null])).rows[0]
  return row&&String(row.id)
}
const book=(api,slotId,itemCodes,retestReportId)=>api('appointment','createBooking',{slotId,itemCodes,...(retestReportId?{retestReportId}:{}),requestId:randomUUID()})

test('补测场次标记：场次表单可设置补测，列表可见；须按项目设置名额；已有预约不能改标记',async t=>{
  const {db,as,makeAdmin,makeStudent,round}=await setup(t)
  const admin=await makeAdmin('rt-session-admin'),api=as(admin),roundId=await round(),day=shanghaiDay(3)
  // 补测场次必须按项目设置名额（不能是无项目的整场）。
  failure(await api('admin','saveSession',[sessionInput(roundId,day,{title:'无项目补测',isRetest:true})]),'INVALID_ARGUMENT')
  // 项目 + 补测标记：保存后返回并可在列表/详情读到。
  const saved=ok(await api('admin','saveSession',[sessionInput(roundId,day,{title:'补测场次',isRetest:true,items:[{itemCode:'vital',capacity:2},{itemCode:'sprint',capacity:2}]})]))
  assert.equal(saved.isRetest,true)
  assert.deepEqual(saved.items.map(row=>row.code),['vital','sprint'])
  assert.equal(ok(await api('admin','getSession',[saved.id])).isRetest,true)
  const listed=ok(await api('admin','getSessionPage',[{page:1,pageSize:20}])).items.find(row=>row.id===saved.id)
  assert.equal(listed.isRetest,true)
  // 普通场次没有补测标记；旧整场默认也不受影响。
  const normal=ok(await api('admin','saveSession',[sessionInput(roundId,day,{title:'普通项目场次',startTime:'14:00',endTime:'15:00',items:[{itemCode:'vital',capacity:2}]})]))
  assert.equal(normal.isRetest,undefined)
  const legacy=ok(await api('admin','saveSession',[sessionInput(roundId,day,{title:'旧整场场次',startTime:'16:00',endTime:'17:00'})]))
  assert.equal(legacy.isRetest,undefined)
  // 已有预约的场次不能更改补测标记（补测→普通、普通→补测都拒绝）。
  const student=await makeStudent('rt-marker',{name:'标记学生',studentNo:'2026900088'})
  const booking=randomUUID()
  await db.query("INSERT INTO fitness.bookings(id,student_id,round_id,session_id,status,credential_hash,retest_report_id) VALUES($1,$2,$3,$4,'reserved',$5,$6)",[booking,student.studentId,roundId,saved.id,'a'.repeat(64),null])
  failure(await api('admin','saveSession',[sessionInput(roundId,day,{title:'补测场次',isRetest:false,items:[{itemCode:'vital',capacity:2},{itemCode:'sprint',capacity:2}]}),saved.id,1]),'CONFLICT')
  const normalVersion=ok(await api('admin','getSession',[normal.id])).version
  await db.query("INSERT INTO fitness.bookings(id,student_id,round_id,session_id,status,credential_hash) VALUES($1,$2,$3,$4,'reserved',$5)",[randomUUID(),student.studentId,roundId,normal.id,'b'.repeat(64)])
  failure(await api('admin','saveSession',[sessionInput(roundId,day,{title:'普通项目场次',startTime:'14:00',endTime:'15:00',isRetest:true,items:[{itemCode:'vital',capacity:2}]}),normal.id,normalVersion]),'CONFLICT')
})

test('补测资格五态：无场次/可预约/待补测/已结束隐藏/免测或未挂轮次无资格；列表与详情均下发',async t=>{
  const {db,as,makeStudent,makeAdmin,round}=await setup(t)
  const admin=await makeAdmin('rt-admin'),api=as(admin),roundId=await round(),day=shanghaiDay(3)
  const a=await makeStudent('rt-stu-a',{name:'甲同学',studentNo:'2026900001'}),b=await makeStudent('rt-stu-b',{name:'乙同学',studentNo:'2026900002'}),c=await makeStudent('rt-stu-c',{name:'丙同学',studentNo:'2026900003'})
  const batch=await publishOriginal(api,roundId,shanghaiDay(-2))
  const reportA=await reportIdOf(db,'2026900001',batch.id)
  const stu=as(a)
  // 本轮尚未安排补测场次 → no_session（非可点）；列表摘要 getReportPage 也带同一状态。
  let report=ok(await stu('fitness','getReport',[reportA]))
  assert.equal(report.retest.status,'no_session')
  assert.ok(report.retest.reasonText.includes('补测'))
  assert.equal(report.retest.pendingBookingId,undefined)
  assert.equal(report.retest.attemptsUsed,undefined,'不限次数：不下发次数上限')
  assert.equal(report.retest.attemptsLimit,undefined)
  const summaries=ok(await stu('fitness','getReportPage',[{page:1,pageSize:20}])).items
  assert.equal(summaries.find(row=>row.id===reportA).retest.status,'no_session')
  // 安排本轮补测场次 → eligible；不限分数（三人都可预约，不按成绩卡资格）。
  const retest=ok(await api('admin','saveSession',[sessionInput(roundId,day,{title:'补测场次',isRetest:true,items:[{itemCode:'vital',capacity:5},{itemCode:'sprint',capacity:5}]})]))
  report=ok(await stu('fitness','getReport',[reportA]))
  assert.equal(report.retest.status,'eligible')
  assert.ok(report.retest.reasonText.includes('补测'))
  for(const student of [b,c]){
    const other=ok(await as(student)('fitness','getReport',[await reportIdOf(db,student.studentNo,batch.id)]))
    assert.equal(other.retest.status,'eligible','所有人都有补考机会，不按成绩卡资格')
  }
  // 预约补测 → pending + pendingBookingId；已签到但场次未结束仍是 pending。
  const booked=ok(await book(stu,retest.id,['vital'],reportA))
  assert.equal(booked.retest,true)
  report=ok(await stu('fitness','getReport',[reportA]))
  assert.equal(report.retest.status,'pending')
  assert.equal(report.retest.pendingBookingId,booked.id)
  await db.query("UPDATE fitness.bookings SET status='checked_in',checked_in_at=clock_timestamp(),checked_in_by=$2 WHERE id=$1",[booked.id,admin.id])
  assert.equal(ok(await stu('fitness','getReport',[reportA])).retest.status,'pending')
  // 场次结束（模拟时间过去）→ pending 消失、本轮补测全部结束 → closed（前端隐藏）。
  await db.query("UPDATE fitness.sessions SET start_at=statement_timestamp()-interval '2 hour',end_at=statement_timestamp()-interval '1 hour',booking_deadline=statement_timestamp()-interval '3 hour',cancel_until=statement_timestamp()-interval '3 hour' WHERE id=$1",[retest.id])
  assert.equal(ok(await stu('fitness','getReport',[reportA])).retest.status,'closed')
  // 免测成绩不参加补考 → ineligible。
  const exemptBatch=randomUUID(),exemptReport=randomUUID()
  await db.query("INSERT INTO fitness.result_batches(id,name,academic_year_start,test_date,created_by,round_id,kind,published,published_at,published_by) VALUES($1,'免测认定',2026,$2,$3,$4,'exempt',true,clock_timestamp(),$3)",[exemptBatch,shanghaiDay(-1),admin.id,roundId])
  await db.query("INSERT INTO fitness.fitness_reports(id,batch_id,student_id,student_no_snapshot,name_snapshot,sex_snapshot,college_year_snapshot,scoring_version,source) VALUES($1,$2,$3,'2026900001','甲同学','male',1,'college-2014-v1','exempt')",[exemptReport,exemptBatch,a.studentId])
  const exempt=ok(await stu('fitness','getReport',[exemptReport]))
  assert.equal(exempt.retest.status,'ineligible')
  assert.ok(exempt.retest.reasonText.includes('免测'))
  // 历史成绩未挂轮次 → 无法关联补测场次 → ineligible。
  const legacyBatch=randomUUID(),legacyReport=randomUUID()
  await db.query("INSERT INTO fitness.result_batches(id,name,academic_year_start,test_date,created_by,published,published_at,published_by) VALUES($1,'历史成绩',2026,$2,$3,true,clock_timestamp(),$3)",[legacyBatch,shanghaiDay(-5),admin.id])
  await db.query("INSERT INTO fitness.fitness_reports(id,batch_id,student_id,student_no_snapshot,name_snapshot,sex_snapshot,college_year_snapshot,scoring_version,total_score,standard_score,bonus_score,grade) VALUES($1,$2,$3,'2026900001','甲同学','male',1,'college-2014-v1',60,60,0,'及格')",[legacyReport,legacyBatch,a.studentId])
  const legacy=ok(await stu('fitness','getReport',[legacyReport]))
  assert.equal(legacy.retest.status,'ineligible')
  assert.ok(legacy.retest.reasonText.includes('轮次'))
})

test('补测场次与普通场次互斥；补测预约校验原成绩/项目/名额，可与原预约共存、不限次数、可取消、不可改约',async t=>{
  const {db,as,makeStudent,makeAdmin,round}=await setup(t)
  const admin=await makeAdmin('rt-rules-admin'),api=as(admin),roundId=await round(),day=shanghaiDay(3)
  const a=await makeStudent('rt-stu-a',{name:'甲同学',studentNo:'2026900001'}),b=await makeStudent('rt-stu-b',{name:'乙同学',studentNo:'2026900002'}),c=await makeStudent('rt-stu-c',{name:'丙同学',studentNo:'2026900003'})
  const batch=await publishOriginal(api,roundId,shanghaiDay(-2))
  const reportA=await reportIdOf(db,'2026900001',batch.id),reportB=await reportIdOf(db,'2026900002',batch.id),reportC=await reportIdOf(db,'2026900003',batch.id)
  const normal1=ok(await api('admin','saveSession',[sessionInput(roundId,day,{title:'普通一',startTime:'14:00',endTime:'15:00',items:[{itemCode:'vital',capacity:5},{itemCode:'sprint',capacity:5}]})]))
  const normal2=ok(await api('admin','saveSession',[sessionInput(roundId,day,{title:'普通二',startTime:'16:00',endTime:'17:00',items:[{itemCode:'vital',capacity:5},{itemCode:'sprint',capacity:5}]})]))
  const retest1=ok(await api('admin','saveSession',[sessionInput(roundId,day,{title:'补测一',startTime:'09:00',endTime:'10:00',isRetest:true,items:[{itemCode:'vital',capacity:2},{itemCode:'sprint',capacity:2},{itemCode:'jump',capacity:2}]})]))
  const retest2=ok(await api('admin','saveSession',[sessionInput(roundId,day,{title:'补测二',startTime:'11:00',endTime:'12:00',isRetest:true,items:[{itemCode:'vital',capacity:2}]})]))
  const sa=as(a),sb=as(b),sc=as(c)
  // 普通浏览（不传 retestReportId）只看到普通场次；补考上下文只看到补测场次（且限原成绩轮次）。
  const plain=ok(await sa('appointment','getSlotBrowser',[{page:1,pageSize:20,period:'all',date:day}]))
  assert(plain.items.some(row=>row.id===normal1.id))
  assert(plain.items.every(row=>row.id!==retest1.id&&row.id!==retest2.id),'普通时段不开放补测场次')
  // 用生成的文档示例直接请求已登录后端，防止必填分页参数再次漏写。
  const openapi=require('../../testing/openapi/openapi.json')
  const {sample}=openapi.paths['/appointment'].post['x-actions'].find(item=>item.action==='getSlotBrowser')
  const documented=ok(await sa('appointment','getSlotBrowser',sample))
  assert.equal(documented.pageSize,sample[0].pageSize)
  assert(Array.isArray(documented.calendar))
  const retestView=ok(await sa('appointment','getSlotBrowser',[{page:1,pageSize:20,period:'all',date:day,retestReportId:reportA}]))
  assert.deepEqual(retestView.items.map(row=>row.id).sort(),[retest1.id,retest2.id].sort())
  assert(retestView.items.every(row=>row.isRetest===true))
  const slots=ok(await sa('appointment','getSlots'))
  assert(slots.some(row=>row.id===normal1.id))
  assert(slots.every(row=>row.id!==retest1.id&&row.id!==retest2.id),'getSlots 不包含补测场次')
  // 补测上下文的原成绩校验：不存在/别人的/未发布都拒绝。
  failure(await sa('appointment','getSlotBrowser',[{page:1,pageSize:20,period:'all',date:day,retestReportId:randomUUID()}]),'INVALID_ARGUMENT')
  failure(await sa('appointment','getSlotBrowser',[{page:1,pageSize:20,period:'all',date:day,retestReportId:reportB}]),'INVALID_ARGUMENT')
  // 补测场次必须带原成绩；普通场次不能带原成绩按补考预约。
  failure(await book(sa,retest1.id,['vital']),'INVALID_ARGUMENT')
  failure(await book(sa,normal1.id,['vital'],reportA),'INVALID_ARGUMENT')
  failure(await book(sa,retest1.id,['vital'],reportB),'INVALID_ARGUMENT')
  failure(await book(sa,retest1.id,['vital'],randomUUID()),'INVALID_ARGUMENT')
  // 项目校验沿用 #74：须为场次开放且本人性别适用的项目（男性不能报女性项目）。
  failure(await book(sa,retest1.id,['situp'],reportA),'INVALID_ARGUMENT')
  failure(await book(sa,retest1.id,['pullup'],reportA),'INVALID_ARGUMENT') // 场次未开放该项目
  // 补测场次必须挂原成绩所在轮次：另一轮的补测场次不能用手上这轮成绩去约。
  const round2=await round(2027)
  const otherRound=ok(await api('admin','saveSession',[sessionInput(round2,day,{title:'另一轮补测',isRetest:true,items:[{itemCode:'vital',capacity:2}]})]))
  failure(await book(sa,otherRound.id,['vital'],reportA),'SESSION_UNAVAILABLE')
  // 补考上下文选场只返回原成绩轮次的补测场次。
  const view=ok(await sa('appointment','getSlotBrowser',[{page:1,pageSize:20,period:'all',date:day,retestReportId:reportA}]))
  assert(view.items.every(row=>row.id!==otherRound.id),'补测场次按原成绩轮次过滤')
})

test('补测预约：与原预约共存、不限次数、取消释放、项目名额与 ITEM_FULL、不可改约',async t=>{
  const {db,as,makeStudent,makeAdmin,round}=await setup(t)
  const admin=await makeAdmin('rt-book-admin'),api=as(admin),roundId=await round(),day=shanghaiDay(3)
  const a=await makeStudent('rt-stu-a',{name:'甲同学',studentNo:'2026900001'}),b=await makeStudent('rt-stu-b',{name:'乙同学',studentNo:'2026900002'}),c=await makeStudent('rt-stu-c',{name:'丙同学',studentNo:'2026900003'})
  const batch=await publishOriginal(api,roundId,shanghaiDay(-2))
  const reportA=await reportIdOf(db,'2026900001',batch.id),reportB=await reportIdOf(db,'2026900002',batch.id),reportC=await reportIdOf(db,'2026900003',batch.id)
  const normal1=ok(await api('admin','saveSession',[sessionInput(roundId,day,{title:'普通一',startTime:'14:00',endTime:'15:00',items:[{itemCode:'vital',capacity:5},{itemCode:'sprint',capacity:5}]})]))
  const normal2=ok(await api('admin','saveSession',[sessionInput(roundId,day,{title:'普通二',startTime:'16:00',endTime:'17:00',items:[{itemCode:'vital',capacity:5},{itemCode:'sprint',capacity:5}]})]))
  const retest1=ok(await api('admin','saveSession',[sessionInput(roundId,day,{title:'补测一',startTime:'09:00',endTime:'10:00',isRetest:true,items:[{itemCode:'vital',capacity:2},{itemCode:'sprint',capacity:2},{itemCode:'jump',capacity:2}]})]))
  const retest2=ok(await api('admin','saveSession',[sessionInput(roundId,day,{title:'补测二',startTime:'11:00',endTime:'12:00',isRetest:true,items:[{itemCode:'vital',capacity:2}]})]))
  const sa=as(a),sb=as(b),sc=as(c)
  // 先有普通项目预约（vital）；再约同一项目 vital 的补测 → 可共存、不限次数。
  const normalBooking=ok(await book(sa,normal1.id,['vital']))
  const first=ok(await book(sa,retest1.id,['vital','sprint'],reportA))
  assert.equal(first.retest,true)
  assert.deepEqual(first.items.map(i=>i.code),['vital','sprint'])
  const stored=(await db.query('SELECT retest_report_id FROM fitness.bookings WHERE id=$1',[first.id])).rows[0]
  assert.equal(String(stored.retest_report_id),reportA)
  // 幂等：同一 requestId 重放返回同一补测预约，不重复占名额。
  const pending=ok(await sa('fitness','getReport',[reportA])).retest
  assert.equal(pending.status,'pending')
  assert.equal(pending.pendingBookingId,first.id)
  const nextSlots=ok(await sa('appointment','getSlotBrowser',[{page:1,pageSize:20,date:day,retestReportId:reportA}]))
  assert.equal(nextSlots.items.find(row=>row.id===retest1.id).activeBookingId,first.id)
  assert.equal(nextSlots.items.find(row=>row.id===retest2.id).activeBookingId,'')
  const retest2Request=randomUUID()
  const second=ok(await sa('appointment','createBooking',{slotId:retest2.id,itemCodes:['vital'],retestReportId:reportA,requestId:retest2Request}))
  const replayed=ok(await sa('appointment','createBooking',{slotId:retest2.id,itemCodes:['vital'],retestReportId:reportA,requestId:retest2Request}))
  assert.equal(replayed.id,second.id,'同 requestId 重放返回同一补测预约')
  assert.notEqual(second.id,first.id,'同一轮次/同一项目可再次补测（不限次数）')
  // 补测预约与普通预约可共存：已有补测 vital/sprint 时，普通场次仍可新预约 sprint（补测不计入普通重复）。
  const normal2Booking=ok(await book(sa,normal2.id,['sprint']))
  // 普通预约的同轮同项目唯一仍生效（与补测无关）。
  failure(await book(sa,normal2.id,['vital']),'DUPLICATE_BOOKING')
  // 补测预约不可改约；普通预约也不能改到补测场次。
  const firstView=ok(await sa('appointment','getBooking',[first.id]))
  assert.equal(firstView.actions.reschedule,false,'补测预约不提供改约入口')
  failure(await sa('appointment','rescheduleBooking',{slotId:retest2.id,bookingId:first.id,requestId:randomUUID()}),'BOOKING_STATE_CONFLICT')
  failure(await sa('appointment','rescheduleBooking',{slotId:retest1.id,bookingId:normalBooking.id,requestId:randomUUID()}),'SESSION_UNAVAILABLE')
  // 名额：补测一 vital 容量 2；甲占 vital+sprint；乙再占 vital → vital 满；丙再报 vital → ITEM_FULL 整单失败。
  ok(await book(sb,retest1.id,['vital'],reportB))
  const fullErr=failure(await book(sc,retest1.id,['vital','jump'],reportC),'ITEM_FULL')
  assert.deepEqual(fullErr.details.itemNames,['肺活量'])
  assert.equal(String((await db.query("SELECT count(*) AS n FROM fitness.booking_items bi JOIN fitness.bookings b ON b.id=bi.booking_id WHERE b.student_id=$1 AND b.session_id=$2",[c.studentId,retest1.id])).rows[0].n),'0','满额整单失败不产生部分预约')
  // 取消补测预约释放名额：甲取消补测二的 vital → 丙可再约补测一 vital（甲补测一仍占 vital）。
  await db.query("UPDATE fitness.bookings SET status='cancelled',cancel_reason='student',version=version+1,updated_at=clock_timestamp() WHERE id=$1",[second.id])
  failure(await book(sc,retest1.id,['vital'],reportC),'ITEM_FULL')
  await db.query("UPDATE fitness.bookings SET status='cancelled',cancel_reason='student',version=version+1,updated_at=clock_timestamp() WHERE id=$1",[first.id])
  const afterCancel=ok(await book(sc,retest1.id,['vital'],reportC))
  assert.equal(afterCancel.status,'reserved')
  // 取消后资格回到可预约（仍有可约的补测场次）；已存在的普通预约不受影响。
  assert.equal(ok(await sa('fitness','getReport',[reportA])).retest.status,'eligible')
  assert.equal(ok(await sa('appointment','getBooking',[normalBooking.id])).status,'reserved')
  assert.equal(ok(await sa('appointment','getBooking',[normal2Booking.id])).status,'reserved')
  // 并发抢补测项目最后一个名额：两人同时预约同一场次同一项目，只有一人成功，另一人 ITEM_FULL。
  const retest3=ok(await api('admin','saveSession',[sessionInput(roundId,day,{title:'补测三',startTime:'13:00',endTime:'14:00',isRetest:true,items:[{itemCode:'vital',capacity:1}]})]))
  const [attemptB,attemptC]=await Promise.all([book(sb,retest3.id,['vital'],reportB),book(sc,retest3.id,['vital'],reportC)])
  const succeeded=[attemptB,attemptC].filter(r=>r.success),failed=[attemptB,attemptC].filter(r=>!r.success)
  assert.equal(succeeded.length,1,'并发补测预约只有一人占到名额')
  assert.equal(failed.length,1)
  assert.equal(failed[0].error.code,'ITEM_FULL')
})

test('补测成绩导入→发布覆盖原成绩：总分重算、修订历史保留前后值/操作人/时间/原因，覆盖记录可筛选、条数一致、学院范围',async t=>{
  const {db,as,makeStudent,makeAdmin,round}=await setup(t)
  const admin=await makeAdmin('rt-grade-admin'),api=as(admin),roundId=await round(),day=shanghaiDay(3)
  const a=await makeStudent('rt-stu-a',{name:'甲同学',studentNo:'2026900001'}),b=await makeStudent('rt-stu-b',{name:'乙同学',studentNo:'2026900002'}),c=await makeStudent('rt-stu-c',{name:'丙同学',studentNo:'2026900003'})
  const batch=await publishOriginal(api,roundId,shanghaiDay(-2))
  const reportA=await reportIdOf(db,'2026900001',batch.id)
  const beforeA=ok(await as(a)('fitness','getReport',[reportA]))
  assert.equal(beforeA.items.find(item=>item.id==='vital').value,3800)
  const beforeTotal=beforeA.totalScore
  // 补测场次：甲预约补测（发布覆盖后仍为待补测）。
  const retestSession=ok(await api('admin','saveSession',[sessionInput(roundId,day,{title:'补测场次',isRetest:true,items:[{itemCode:'vital',capacity:5},{itemCode:'sprint',capacity:5},{itemCode:'jump',capacity:5}]})]))
  ok(await book(as(a),retestSession.id,['vital','sprint'],reportA))
  assert.equal(ok(await as(a)('fitness','getReport',[reportA])).retest.status,'pending')
  // 补测成绩：甲肺活量 3800→4200、50米 6.7→6.5、立定跳远保持 230（不应算变更项）；乙肺活量 3600→3900。
  const retestRows=[
    '2026900001,甲同学,男,1,172,62,4200,6.5,14,230,12,245',
    '2026900002,乙同学,男,1,,,3900',
  ]
  const preview=ok(await api('admin','previewImport',[[HEADER,...retestRows].join('\n'),{roundId,name:'补测成绩',academicYear:'2026—2027',date:shanghaiDay(0),kind:'retest'}]))
  assert.equal(preview.invalid,0,JSON.stringify(preview.rows.map(row=>row.errors)))
  const retestBatch=ok(await api('admin','confirmImport',[preview.token]))
  assert.equal(retestBatch.kind,'retest')
  assert.equal(retestBatch.records.length,2)
  // 发布前：原成绩不变。
  assert.equal(ok(await as(a)('fitness','getReport',[reportA])).items.find(item=>item.id==='vital').value,3800)
  const draftB=retestBatch.records.find(row=>row.student.id===b.studentId).report
  const revised=ok(await api('admin','reviseReport',[{
    reportId:draftB.id,batchVersion:retestBatch.version,reason:'补测录入核对',
    items:[{id:'vital',status:'measured',value:3910}],
  }]))
  const published=ok(await api('admin','setPublished',[retestBatch.id,true,revised.version]))
  assert.equal(published.published,true)
  assert.equal(published.kind,'retest')
  assert.equal(published.records.length,0,'补测批次发布后临时报告移除，原成绩成为最新成绩')
  // 原成绩被覆盖 & 总分重算；补测预约仍为待补测。
  const afterA=ok(await as(a)('fitness','getReport',[reportA]))
  assert.equal(afterA.items.find(item=>item.id==='vital').value,4200)
  assert.equal(afterA.items.find(item=>item.id==='sprint').value,6.5)
  assert.equal(afterA.items.find(item=>item.id==='jump').value,230)
  assert.notEqual(afterA.totalScore,beforeTotal)
  const archived=await db.query('SELECT total_score FROM fitness.archive_records WHERE report_id=$1 ORDER BY report_version',[reportA])
  assert.deepEqual(archived.rows.map(row=>Number(row.total_score)),[beforeTotal,afterA.totalScore])
  const reportB=await reportIdOf(db,b.studentNo,batch.id)
  const afterB=ok(await as(b)('fitness','getReport',[reportB]))
  assert.equal(afterB.items.find(item=>item.id==='vital').value,3910)
  assert.equal(afterB.items.find(item=>item.id==='sprint').value,6.9)
  assert.ok(ok(await api('admin','getReportRevisions',[reportB])).some(row=>row.reason.includes('补测草稿修订')))
  assert.equal(afterA.retest.status,'pending')
  // 学生成绩列表不再出现补测批次临时报告（原成绩一份，已更新）。
  const list=ok(await as(a)('fitness','getReportPage',[{page:1,pageSize:20}]))
  assert.equal(list.items.filter(row=>row.batch==='补测成绩').length,0)
  assert.equal(list.items.filter(row=>row.id===reportA).length,1)
  assert.equal(list.items.find(row=>row.id===reportA).totalScore,afterA.totalScore)
  // 修订历史：before/after、操作人、时间、原因「补测覆盖」、来源 retest。
  const revisions=ok(await api('admin','getReportRevisions',[reportA]))
  assert.equal(revisions.length,1)
  const rev=revisions[0]
  assert.equal(rev.source,'retest')
  assert.equal(rev.actorId,admin.id)
  assert.ok(rev.reason.includes('补测覆盖'))
  assert.ok(rev.occurredAt)
  assert.equal(rev.before.items.find(item=>item.id==='vital').value,3800)
  assert.equal(rev.after.items.find(item=>item.id==='vital').value,4200)
  assert.equal(rev.before.totalScore,beforeTotal)
  assert.equal(rev.after.totalScore,afterA.totalScore)
  // 覆盖记录：2 条（甲、乙），含前后值、操作人、原因、学生；可按项目/日期/关键词筛选。
  const coverage=ok(await api('admin','getRetestCoveragePage',[{page:1,pageSize:20}]))
  assert.equal(coverage.total,2)
  const rowA=coverage.items.find(row=>row.student.studentNo==='2026900001')
  assert.equal(rowA.actor,'rt-grade-admin')
  assert.equal(rowA.batchName,'第一轮体测','覆盖记录挂在被覆盖的原成绩批次上；补测批次名在原因里')
  assert.ok(rowA.reason.includes('补测覆盖'))
  assert.ok(rowA.reason.includes('补测成绩'))
  assert.equal(rowA.totalBefore,beforeTotal)
  assert.equal(rowA.totalAfter,afterA.totalScore)
  assert.equal(rowA.student.name,'甲同学')
  assert.equal(rowA.student.college,'体育学院')
  const vitalChange=rowA.changed.find(change=>change.code==='vital')
  assert.equal(vitalChange.beforeValue,3800)
  assert.equal(vitalChange.afterValue,4200)
  assert.ok(typeof vitalChange.beforeScore==='number'&&typeof vitalChange.afterScore==='number')
  assert(!rowA.changed.some(change=>change.code==='jump'),'未变化的项目不算变更项')
  assert(rowA.changed.some(change=>change.code==='sprint'))
  // 筛选：项目 vital → 2 条（甲乙）；jump → 0（未变化）；日期 → 当天；关键词/学号。
  assert.equal(ok(await api('admin','getRetestCoveragePage',[{page:1,pageSize:20,project:'vital'}])).total,2)
  assert.equal(ok(await api('admin','getRetestCoveragePage',[{page:1,pageSize:20,project:'jump'}])).total,0)
  assert.equal(ok(await api('admin','getRetestCoveragePage',[{page:1,pageSize:20,date:shanghaiDay(0)}])).total,2)
  assert.equal(ok(await api('admin','getRetestCoveragePage',[{page:1,pageSize:20,date:shanghaiDay(-1)}])).total,0)
  assert.equal(ok(await api('admin','getRetestCoveragePage',[{page:1,pageSize:20,search:'2026900001'}])).total,1)
  assert.ok(coverage.filters.dates.includes(shanghaiDay(0)))
  assert.deepEqual(coverage.filters.projects.map(row=>row.code),['vital','reach','sprint'],'项目筛选项来自实际变更项（按项目目录顺序），不写死')
  // 分页；覆盖条数 = 修订历史 source=retest 条数（同条件逐项核对）。
  const firstPage=ok(await api('admin','getRetestCoveragePage',[{page:1,pageSize:1}]))
  assert.equal(firstPage.items.length,1);assert.equal(firstPage.total,2)
  const retestRevisionCount=Number((await db.query("SELECT count(*) AS n FROM fitness.report_revisions WHERE source='retest'")).rows[0].n)
  assert.equal(coverage.total,retestRevisionCount)
  // 学院范围：体育学院可看本院；另一学院看不到；缺 reports.view 拒绝；跨院参数拒绝。
  const college=await makeAdmin('rt-college',{college:'体育学院',permissions:['reports.view']})
  assert.equal(ok(await as(college)('admin','getRetestCoveragePage',[{page:1,pageSize:20}])).total,2)
  failure(await as(college)('admin','getRetestCoveragePage',[{page:1,pageSize:20,college:'人工智能与机器人学院'}]),'FORBIDDEN')
  const otherCollege=await makeAdmin('rt-other-college',{college:'人工智能与机器人学院',permissions:['reports.view']})
  assert.equal(ok(await as(otherCollege)('admin','getRetestCoveragePage',[{page:1,pageSize:20}])).total,0)
  const noPerm=await makeAdmin('rt-college-noperm',{college:'体育学院',permissions:['students.view']})
  failure(await as(noPerm)('admin','getRetestCoveragePage',[{page:1,pageSize:20}]),'FORBIDDEN')
  // 统计口径：按覆盖后的原报告计 3 人（甲乙丙），补测批次不另计、不重复，补测预约不新增报告。
  const stats=ok(await api('admin','getStatistics',[{group:'college',year:2026,includeCharts:false}]))
  assert.equal(stats.summary.count,3,'统计按覆盖后的原报告计，不重复计补测批次')
  assert.equal(stats.summary.scored,3)
  assert.deepEqual(stats.years,[2026])
  // 学院报告和筛选选项一并按学生校区收敛。
  await db.query("UPDATE fitness.students SET campus='海棠校区' WHERE id=$1",[a.studentId])
  const scoped=ok(await as(college)('admin','getRetestCoveragePage',[{page:1,pageSize:20}]))
  assert.equal(scoped.total,1)
  assert.equal(scoped.items[0].student.id,b.studentId)
  assert.deepEqual(scoped.filters.projects.map(row=>row.code),['vital'])
  // 补测批次不可撤回。
  failure(await api('admin','setPublished',[retestBatch.id,false,published.version]),'CONFLICT')
  // 没有已发布原成绩的学生不能导入补测成绩（预览行报错）。
  await makeStudent('rt-stu-d',{name:'丁同学',studentNo:'2026900040'})
  const previewMissing=ok(await api('admin','previewImport',[[HEADER,'2026900040,丁同学,男,1,170,60,3600,6.9,10,225,10,250'].join('\n'),{roundId,name:'无原成绩补测',academicYear:'2026—2027',date:shanghaiDay(0),kind:'retest'}]))
  assert(previewMissing.rows[0].errors.some(error=>error.includes('原成绩')))
  assert.equal(previewMissing.invalid,1)
})

test('补测预约同一时段按时间区间判重：跨补测场次重叠拒绝、相邻可约；普通预约不阻挡补测',async t=>{
  const {db,as,makeStudent,makeAdmin,round}=await setup(t)
  const admin=await makeAdmin('rt-overlap-admin'),api=as(admin),roundId=await round(),day=shanghaiDay(3)
  const a=await makeStudent('rt-overlap-a',{name:'甲同学',studentNo:'2026900001'})
  await makeStudent('rt-overlap-b',{name:'乙同学',studentNo:'2026900002'})
  await makeStudent('rt-overlap-c',{name:'丙同学',studentNo:'2026900003'})
  const batch=await publishOriginal(api,roundId,shanghaiDay(-2))
  const reportId=await reportIdOf(db,'2026900001',batch.id)
  const mk=extra=>api('admin','saveSession',[sessionInput(roundId,day,{title:'补测时段',isRetest:true,items:[{itemCode:'vital',capacity:3},{itemCode:'sprint',capacity:3}],...extra})])
  const first=ok(await mk({startTime:'09:00',endTime:'10:00'}))
  const overlap=ok(await mk({startTime:'09:30',endTime:'10:30'}))
  const adjacent=ok(await mk({startTime:'10:00',endTime:'11:00'}))
  const normal=ok(await api('admin','saveSession',[sessionInput(roundId,day,{title:'普通时段',startTime:'09:00',endTime:'10:00',items:[{itemCode:'vital',capacity:3}]})]))
  // 先约普通场次（同时间、同项目），补测预约仍可与之共存。
  const sa=as(a)
  const normalBooking=ok(await book(sa,normal.id,['vital']))
  const firstBooking=ok(await book(sa,first.id,['vital'],reportId))
  assert.equal(firstBooking.retest,true)
  // 补测之间的时间重叠拒绝，不产生占用。
  const conflict=failure(await book(sa,overlap.id,['sprint'],reportId),'DUPLICATE_BOOKING')
  assert.match(conflict.message,/时间重叠/)
  // 相邻（首尾相接）补测场次可约；补测不限次数、同项目可再次预约。
  const adjacentBooking=ok(await book(sa,adjacent.id,['sprint'],reportId))
  assert.equal(adjacentBooking.retest,true)
  // 场次页返回的 activeBookings 同时含普通与补测有效预约，并用 retest 区分。
  const browser=ok(await sa('appointment','getSlotBrowser',[{date:day,page:1,pageSize:20,retestReportId:reportId}]))
  assert.equal(browser.items.every(row=>row.isRetest),true)
  assert.equal(browser.activeBookings.length,3)
  assert.equal(browser.activeBookings.find(row=>row.id===normalBooking.id).retest,false)
  assert.equal(browser.activeBookings.find(row=>row.id===firstBooking.id).retest,true)
  assert.equal(browser.activeBookings.find(row=>row.id===adjacentBooking.id).retest,true)
})
