// issue #75：项目预约运营闭环（名单项目筛选/导出条件、学院范围、项目名额与签到统计、签到异常）。
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {readFileSync,readdirSync}=require('node:fs')
const {join}=require('node:path')
const {randomUUID}=require('node:crypto')
const {PGlite}=require('@electric-sql/pglite')
const {createBackend}=require('../dist/.build/cloudfunctions/backend')
const {createAuthProvider}=require('./support/auth-provider.cjs')

const minute=60_000
const migrations=join(__dirname,'../../database/migrations')
const ALL_ITEMS=['height','weight','vital','jump','reach','situp','pullup','sprint','run800','run1000']
const items=(capacity=5,only)=>ALL_ITEMS.filter(code=>!only||only.includes(code)).map(itemCode=>({itemCode,capacity}))

// 上海的某天（相对今天 +daysAhead），避开本地时区与跨零点的不确定性。
function shanghaiDay(daysAhead){return new Date(Date.now()+8*3600000+daysAhead*86400000).toISOString().slice(0,10)}
function at(day,time='09:00'){return new Date(day+'T'+time+':00+08:00').getTime()}

async function setup(t) {
  const db=new PGlite()
  t.after(()=>db.close())
  await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE fitness_runtime;')
  for (const file of readdirSync(migrations).filter(file=>file.endsWith('.sql')).sort())
    await db.exec(readFileSync(join(migrations,file),'utf8'))
  const provider=createAuthProvider()
  let queue=Promise.resolve()
  const pool={async connect(){
    const previous=queue
    let release
    queue=new Promise(resolve=>{release=resolve})
    await previous
    return {async query(sql,args){
      const result=await db.query(sql,args)
      return {rows:result.rows,rowCount:result.affectedRows??result.rows.length}
    },release}
  }}
  const scope='test-project-operations'
  const backend=createBackend(pool,{scope,credentialKey:'13'.repeat(32)},provider)
  const tokens=new Map()
  async function account(username) {
    const id=randomUUID(),uid=randomUUID(),password='Local-only-password-123!'
    await provider.ensureUser({uid,username,password})
    await db.query("INSERT INTO fitness.accounts(id,provider,provider_scope,subject,cloudbase_uid) VALUES($1,'cloudbase',$2,$3,$4)",[id,scope,username,uid])
    return {id,username,password}
  }
  async function makeStudent(username,options={}) {
    const user=await account(username)
    const studentId=randomUUID()
    await db.query("INSERT INTO fitness.students(id,student_no,name,college,class_name,sex,campus) VALUES($1,$2,$2,$3,$4,$5,$6)",
      [studentId,username,options.college||'体育学院',options.className||'测试班级',options.sex||'male',options.campus||'苏稽校区'])
    await db.query("INSERT INTO fitness.student_bindings(id,account_id,student_id,verification_method) VALUES($1,$2,$3,'test-fixture')",[randomUUID(),user.id,studentId])
    return {...user,studentId}
  }
  async function makeAdmin(username,options={}) {
    const user=await account(username)
    if(options.college){
      await db.query("INSERT INTO fitness.admin_roles(account_id,role) VALUES($1,'college_administrator')",[user.id])
      await db.query("INSERT INTO fitness.college_access(account_id,college,permissions) VALUES($1,$2,$3::text[])",[user.id,options.college,options.permissions||[]])
    } else if(options.staff) {
      await db.query("INSERT INTO fitness.admin_roles(account_id,role) VALUES($1,'checkin_staff')",[user.id])
      await db.query("INSERT INTO fitness.staff_campuses(account_id,campus) VALUES($1,$2)",[user.id,options.staff])
    } else {
      await db.query("INSERT INTO fitness.admin_roles(account_id,role) VALUES($1,'administrator')",[user.id])
    }
    return user
  }
  async function token(user) {
    if(!tokens.has(user.username)){
      const response=ok(await backend.dispatch('auth',{action:'login',args:[user.username,user.password]}))
      tokens.set(user.username,response.accessToken)
    }
    return tokens.get(user.username)
  }
  const as=user=>async(group,action,...args)=>backend.dispatch(group,{action,args,accessToken:await token(user)})
  async function round() {
    const id=randomUUID()
    await db.query("INSERT INTO fitness.test_rounds(id,name,academic_year_start) VALUES($1,'运营闭环测试轮次',2026)",[id])
    return id
  }
  async function slot(roundId,options={}) {
    const id=randomUUID(),start=options.start??Date.now()+120*minute
    const cap=(options.items||[]).reduce((sum,row)=>sum+row.capacity,0)||options.capacity||1
    const deadline=options.deadline??start-minute
    await db.query(`INSERT INTO fitness.sessions(id,round_id,title,location,start_at,end_at,booking_deadline,cancel_until,capacity,state,campus)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'open',$10)`,
      [id,roundId,options.title||'运营场次',options.location||(options.campus==='海棠校区'?'北校区操场':'文体中心一楼 / 田径场'),new Date(start),new Date(start+60*minute),new Date(deadline),new Date(deadline),cap,options.campus||'苏稽校区'])
    for(const row of (options.items||[])) await db.query('INSERT INTO fitness.session_items(session_id,item_code,capacity) VALUES($1,$2,$3)',[id,row.itemCode,row.capacity])
    return id
  }
  async function college(name){await db.query('INSERT INTO fitness.colleges(id,name) VALUES($1,$2) ON CONFLICT DO NOTHING',[randomUUID(),name])}
  return {db,backend,provider,makeStudent,makeAdmin,as,round,slot,college}
}
function ok(response) {
  assert.equal(response.success,true,JSON.stringify(response))
  return response.data
}
const failure=(response,code)=>{assert.equal(response.success,false,JSON.stringify(response));assert.equal(response.error.code,code,JSON.stringify(response.error));return response.error}
const create=(api,slotId,codes,requestId=randomUUID())=>api('appointment','createBooking',{slotId,...(codes===undefined?{}:{itemCodes:codes}),requestId})

test('预约名单项目筛选：项目列、整场兼容、与场次/状态组合、非法值拒绝',async t=>{
  const {db,makeAdmin,makeStudent,as,round,slot}=await setup(t)
  const admin=await makeAdmin('ops-admin')
  const s1=await makeStudent('ops-stu-1'),s2=await makeStudent('ops-stu-2'),s3=await makeStudent('ops-stu-3')
  const roundId=await round(),day=shanghaiDay(2)
  const project=await slot(roundId,{items:items(5),start:at(day,'09:00')})
  const legacy=await slot(roundId,{capacity:2,campus:'',start:at(day,'14:00')})
  ok(await create(as(s1),project,['vital','sprint']))
  ok(await create(as(s2),project,['vital']))
  ok(await create(as(s3),legacy,undefined))
  const api=as(admin)
  const all=ok(await api('admin','getBookingPage',{page:1,pageSize:20}))
  assert.equal(all.total,3)
  const allRows=all.items
  assert.equal(allRows.find(row=>row.student.studentNo==='ops-stu-1').items.length,2)
  assert.deepEqual(allRows.find(row=>row.student.studentNo==='ops-stu-1').items.map(i=>i.name),['肺活量','50米跑'])
  assert.equal(allRows.find(row=>row.student.studentNo==='ops-stu-3').items,undefined,'旧整场预约没有项目明细')
  const vital=ok(await api('admin','getBookingPage',{page:1,pageSize:20,itemCode:'vital'}))
  assert.equal(vital.total,2)
  assert(vital.items.every(row=>row.items.some(i=>i.code==='vital')))
  assert.deepEqual(vital.items.map(row=>row.student.studentNo).sort(),['ops-stu-1','ops-stu-2'])
  assert.equal(ok(await api('admin','getBookingPage',{page:1,pageSize:20,itemCode:'sprint'})).total,1)
  assert.equal(ok(await api('admin','getBookingPage',{page:1,pageSize:20,itemCode:'run800'})).total,0)
  const whole=ok(await api('admin','getBookingPage',{page:1,pageSize:20,itemCode:'whole'}))
  assert.equal(whole.total,1)
  assert.equal(whole.items[0].student.studentNo,'ops-stu-3')
  assert.equal(whole.items[0].items,undefined)
  // 项目 + 场次 + 状态组合筛选。
  assert.equal(ok(await api('admin','getBookingPage',{page:1,pageSize:20,itemCode:'sprint',sessionId:project})).total,1)
  assert.equal(ok(await api('admin','getBookingPage',{page:1,pageSize:20,itemCode:'vital',sessionId:legacy})).total,0)
  assert.equal(ok(await api('admin','getBookingPage',{page:1,pageSize:20,itemCode:'vital',attendance:'signed'})).total,0)
  failure(await api('admin','getBookingPage',{page:1,pageSize:20,itemCode:'not-an-item'}),'INVALID_ARGUMENT')
})

test('学院预约名单：只查本院本校区、不返回预约码、跨院参数被拒并审计、checkin 组不可用',async t=>{
  const {db,makeAdmin,makeStudent,as,round,slot,makeStudent:ms}=await setup(t)
  await db.query("INSERT INTO fitness.colleges(id,name) VALUES($1,'体育学院'),($2,'人工智能与机器人学院') ON CONFLICT DO NOTHING",[randomUUID(),randomUUID()])
  const admin=await makeAdmin('ops-school')
  const collegeUser=await makeAdmin('ops-college',{college:'体育学院',permissions:['students.view','reports.view']})
  const noView=await makeAdmin('ops-college-noview',{college:'体育学院',permissions:['reports.view']})
  const other=await makeAdmin('ops-college-other',{college:'人工智能与机器人学院',permissions:['students.view','reports.view']})
  const sujiStudent=await makeStudent('ops-suji',{college:'体育学院',campus:'苏稽校区'})
  const htStudent=await makeStudent('ops-haitang',{college:'人工智能与机器人学院',campus:'海棠校区'})
  const roundId=await round(),day=shanghaiDay(2)
  const sujiSlot=await slot(roundId,{items:items(5),start:at(day,'09:00'),campus:'苏稽校区'})
  const htSlot=await slot(roundId,{items:items(5),start:at(day,'09:00'),campus:'海棠校区'})
  const sujiBooking=ok(await create(as(sujiStudent),sujiSlot,['vital']))
  ok(await create(as(htStudent),htSlot,['vital']))
  const api=as(collegeUser)
  const mine=ok(await api('admin','getBookingPage',{page:1,pageSize:20}))
  assert.equal(mine.total,1)
  assert.equal(mine.items[0].student.studentNo,'ops-suji')
  assert.equal(mine.items[0].student.college,'体育学院')
  assert.equal(mine.items[0].credential,'','学院预约名单不返回预约码')
  // 关键词匹配预约码在学院范围内也被禁用（不能借此猜其他学院的预约）。
  assert.equal(ok(await api('admin','getBookingPage',{page:1,pageSize:20,search:sujiBooking.credential})).total,0)
  assert.equal(ok(await api('admin','getBookingPage',{page:1,pageSize:20,search:'ops-suji'})).total,1)
  // 跨院参数：直接拒绝，并写入访问审计。
  failure(await api('admin','getBookingPage',{page:1,pageSize:20,college:'人工智能与机器人学院'}),'FORBIDDEN')
  const audit=(await db.query("SELECT count(*)::int AS n FROM fitness.admin_events WHERE actor_id=$1 AND action='access_denied:admin.getBookingPage'",[collegeUser.id])).rows[0].n
  assert.ok(audit>=1,'跨院访问应记审计')
  // 缺 students.view 不能看预约名单。
  failure(await as(noView)('admin','getBookingPage',{page:1,pageSize:20}),'FORBIDDEN')
  // 学院不能通过 checkin 组或其他学校专用接口绕过边界。
  failure(await api('checkin','getBookingPage',{page:1,pageSize:20}),'FORBIDDEN')
  failure(await api('admin','getSessionOptionPage',{page:1,pageSize:20}),'FORBIDDEN')
  failure(await api('admin','getSessions'),'FORBIDDEN')
  failure(await api('checkin','findCredential',sujiBooking.credential),'FORBIDDEN')
  // 另一个学院只看到自己的记录。
  const otherView=ok(await as(other)('admin','getBookingPage',{page:1,pageSize:20}))
  assert.equal(otherView.total,1)
  assert.equal(otherView.items[0].student.studentNo,'ops-haitang')
  // 学校管理员不受限，返回预约码。
  const schoolView=ok(await as(admin)('admin','getBookingPage',{page:1,pageSize:20}))
  assert.equal(schoolView.total,2)
  assert(schoolView.items.every(row=>row.credential))
})

test('项目名额与签到统计：真实占用口径、筛选、动态选项、无样本与分页',async t=>{
  const {db,makeAdmin,makeStudent,as,round,slot}=await setup(t)
  const admin=await makeAdmin('usage-admin')
  const s1=await makeStudent('usage-s1'),s2=await makeStudent('usage-s2'),s3=await makeStudent('usage-s3',{campus:'海棠校区',college:'人工智能与机器人学院'})
  const roundId=await round(),day1=shanghaiDay(2),day2=shanghaiDay(3)
  const suji=await slot(roundId,{items:[{itemCode:'vital',capacity:2},{itemCode:'sprint',capacity:1},{itemCode:'jump',capacity:1}],start:at(day1,'09:00')})
  const hat=await slot(roundId,{items:[{itemCode:'vital',capacity:1},{itemCode:'sprint',capacity:1}],start:at(day2,'09:00'),campus:'海棠校区'})
  ok(await create(as(s1),suji,['vital','sprint']))
  ok(await create(as(s2),suji,['vital']))
  ok(await create(as(s3),hat,['vital']))
  const api=as(admin)
  const all=ok(await api('admin','getProjectUsage',{page:1,pageSize:20}))
  assert.equal(all.total,5)
  const row=(date,campus,project)=>all.rows.find(r=>r.date===date&&r.campus===campus&&r.project===project)
  assert.deepEqual(row(day1,'苏稽校区','vital'),{key:`${day1}|苏稽校区|vital`,date:day1,campus:'苏稽校区',project:'vital',projectName:'肺活量',quota:2,occupied:2,remaining:0,checkedIn:0,checkInRate:0})
  assert.deepEqual(row(day1,'苏稽校区','sprint'),{key:`${day1}|苏稽校区|sprint`,date:day1,campus:'苏稽校区',project:'sprint',projectName:'50米跑',quota:1,occupied:1,remaining:0,checkedIn:0,checkInRate:0})
  // 占用为 0 → 签到率 null（页面显示「无样本」）。
  assert.equal(row(day1,'苏稽校区','jump').occupied,0)
  assert.equal(row(day1,'苏稽校区','jump').checkInRate,null)
  assert.equal(row(day1,'苏稽校区','jump').remaining,1)
  assert.equal(row(day2,'海棠校区','sprint').checkInRate,null)
  // 汇总与行一致。
  assert.deepEqual(all.summary,{quota:6,occupied:4,remaining:2,checkedIn:0,checkInRate:0})
  // 日期与项目选项来自真实数据，不写死。
  assert.deepEqual(all.filters.dates,[day2,day1])
  assert.deepEqual(all.filters.projects.map(p=>p.code),['vital','jump','sprint'])
  // 筛选。
  const oneDay=ok(await api('admin','getProjectUsage',{page:1,pageSize:20,date:day1}))
  assert.equal(oneDay.total,3)
  assert.deepEqual(oneDay.summary,{quota:4,occupied:3,remaining:1,checkedIn:0,checkInRate:0})
  const oneProject=ok(await api('admin','getProjectUsage',{page:1,pageSize:20,project:'vital'}))
  assert.equal(oneProject.total,2)
  assert.deepEqual(oneProject.summary,{quota:3,occupied:3,remaining:0,checkedIn:0,checkInRate:0})
  const oneCampus=ok(await api('admin','getProjectUsage',{page:1,pageSize:20,campus:'海棠校区'}))
  assert.equal(oneCampus.total,2)
  assert.deepEqual(oneCampus.summary,{quota:2,occupied:1,remaining:1,checkedIn:0,checkInRate:0})
  // 分页。
  const page1=ok(await api('admin','getProjectUsage',{page:1,pageSize:2}))
  const page3=ok(await api('admin','getProjectUsage',{page:3,pageSize:2}))
  assert.equal(page1.rows.length,2); assert.equal(page3.rows.length,1); assert.equal(page1.total,5)
  failure(await api('admin','getProjectUsage',{page:1,pageSize:20,project:'bogus'}),'INVALID_ARGUMENT')
  failure(await api('admin','getProjectUsage',{page:1,pageSize:20,campus:'东校区'}),'INVALID_ARGUMENT')
  // 与同条件预约名单核对：未取消时，按项目筛选的名单条数 = 该项目的占用。
  for(const code of ['vital','sprint']){
    const listed=ok(await api('admin','getBookingPage',{page:1,pageSize:100,itemCode:code}))
    const occupied=all.rows.filter(r=>r.project===code).reduce((sum,r)=>sum+r.occupied,0)
    assert.equal(listed.total,occupied,`${code} 名单条数与统计占用一致`)
  }
})

test('签到后已签到数与签到率更新，且与预约名单筛选一致',async t=>{
  const {db,makeAdmin,makeStudent,as,round,slot}=await setup(t)
  const admin=await makeAdmin('checkin-admin')
  const staff=await makeAdmin('checkin-staff',{staff:'苏稽校区'})
  const s1=await makeStudent('ck-s1'),s2=await makeStudent('ck-s2')
  const roundId=await round()
  const slotId=await slot(roundId,{items:[{itemCode:'vital',capacity:3},{itemCode:'sprint',capacity:2},{itemCode:'jump',capacity:1}]})
  const b1=ok(await create(as(s1),slotId,['vital','sprint']))
  const b2=ok(await create(as(s2),slotId,['vital']))
  // 把场次时间调到当前签到窗口内（不改项目配置）。
  await db.query("UPDATE fitness.sessions SET start_at=statement_timestamp()-interval '1 minute',end_at=statement_timestamp()+interval '1 hour',booking_deadline=statement_timestamp()-interval '2 hour',cancel_until=statement_timestamp()-interval '2 hour' WHERE id=$1",[slotId])
  const versionOf=async id=>ok(await as(admin)('admin','getBookingPage',{page:1,pageSize:20})).items.find(row=>row.id===id).version
  const v1=await versionOf(b1.id)
  ok(await as(staff)('checkin','changeBooking',b1.id,'checkin',v1))
  // 重复签到不重复计数。
  const again=ok(await as(staff)('checkin','changeBooking',b1.id,'checkin',v1+1))
  assert.equal(again.status,'checked_in')
  const otherCampus=await makeAdmin('checkin-other-campus',{staff:'海棠校区'})
  failure(await as(otherCampus)('checkin','changeBooking',b1.id,'checkin',v1+1),'NOT_FOUND')
  const overview=ok(await as(admin)('admin','getOverview'))
  assert.deepEqual([overview.booked,overview.signed,overview.pending],[2,1,1])
  const usage=ok(await as(admin)('admin','getProjectUsage',{page:1,pageSize:20}))
  const vital=usage.rows.find(r=>r.project==='vital'),sprint=usage.rows.find(r=>r.project==='sprint'),jump=usage.rows.find(r=>r.project==='jump')
  assert.equal(vital.occupied,2); assert.equal(vital.checkedIn,1); assert.equal(vital.checkInRate,50)
  assert.equal(sprint.occupied,1); assert.equal(sprint.checkedIn,1); assert.equal(sprint.checkInRate,100)
  assert.equal(jump.occupied,0); assert.equal(jump.checkedIn,0); assert.equal(jump.checkInRate,null)
  assert.deepEqual(usage.summary,{quota:6,occupied:3,remaining:3,checkedIn:2,checkInRate:66.7})
  // 同条件预约名单：vital 2 条，其中已签到 1 条；sprint 1 条全签到。
  assert.equal(ok(await as(admin)('admin','getBookingPage',{page:1,pageSize:20,itemCode:'vital'})).total,2)
  assert.equal(ok(await as(admin)('admin','getBookingPage',{page:1,pageSize:20,itemCode:'vital',attendance:'signed'})).total,1)
  assert.equal(ok(await as(admin)('admin','getBookingPage',{page:1,pageSize:20,itemCode:'sprint',attendance:'signed'})).total,1)
  // 学院端同一统计：仅本院校区、有 reports.view；缺权限或跨校区被拒。
  const college=await makeAdmin('ck-college',{college:'体育学院',permissions:['reports.view']})
  const collegeUsage=ok(await as(college)('admin','getProjectUsage',{page:1,pageSize:20}))
  assert.equal(collegeUsage.total,3)
  assert(collegeUsage.rows.every(r=>r.campus==='苏稽校区'))
  failure(await as(college)('admin','getProjectUsage',{page:1,pageSize:20,campus:'海棠校区'}),'FORBIDDEN')
  const noPerm=await makeAdmin('ck-college-noperm',{college:'体育学院',permissions:['students.view']})
  failure(await as(noPerm)('admin','getProjectUsage',{page:1,pageSize:20}),'FORBIDDEN')
  ok(await as(s2)('appointment','abandonBooking',b2.id,{requestId:randomUUID()}))
  const abandoned=ok(await as(admin)('admin','getBookingPage',{page:1,pageSize:20})).items.find(row=>row.id===b2.id)
  assert.equal(abandoned.status,'withdrawn')
  assert.equal(abandoned.checkedInAt,undefined)
  const released=ok(await as(admin)('admin','getProjectUsage',{page:1,pageSize:20}))
  assert.deepEqual(released.summary,{quota:6,occupied:2,remaining:4,checkedIn:2,checkInRate:100})
  const remaining=(await db.query("SELECT remaining,backfill_remaining FROM fitness.session_item_attendance WHERE session_id=$1 AND item_code='vital'",[slotId])).rows[0]
  assert.equal(Number(remaining.backfill_remaining),1)
  assert.equal(ok(await as(admin)('admin','getBookingPage',{page:1,pageSize:20,attendance:'signed'})).total,1)
})

test('签到异常登记：留记录不改签到状态、按校区限制、列表与处理人可查',async t=>{
  const {db,makeAdmin,makeStudent,as,round,slot}=await setup(t)
  const staff=await makeAdmin('exc-staff',{staff:'苏稽校区'})
  const otherStaff=await makeAdmin('exc-staff-other',{staff:'海棠校区'})
  const admin=await makeAdmin('exc-admin')
  const college=await makeAdmin('exc-college',{college:'体育学院',permissions:['students.view','reports.view']})
  const student=await makeStudent('exc-student')
  const roundId=await round(),slotId=await slot(roundId,{items:items(3)})
  const booked=ok(await create(as(student),slotId,['vital','sprint']))
  const teacher=as(staff)
  // 原因校验。
  failure(await teacher('checkin','addCheckinException',{bookingId:booked.id,reason:''}),'INVALID_ARGUMENT')
  failure(await teacher('checkin','addCheckinException',{bookingId:booked.id,reason:'x'}),'INVALID_ARGUMENT')
  // 负责校区教师登记成功；预约状态不变。
  const saved=ok(await teacher('checkin','addCheckinException',{bookingId:booked.id,reason:'学生迟到 10 分钟，已口头提醒'}))
  assert.equal(saved.bookingId,booked.id)
  const row=(await db.query('SELECT * FROM fitness.checkin_exceptions WHERE id=$1',[saved.id])).rows[0]
  assert.equal(row.booking_id,booked.id)
  assert.equal(row.handled_by,staff.id)
  assert.equal((await db.query('SELECT status FROM fitness.bookings WHERE id=$1',[booked.id])).rows[0].status,'reserved')
  // 其他校区教师不能登记这条预约，也看不到它。
  failure(await as(otherStaff)('checkin','addCheckinException',{bookingId:booked.id,reason:'越权登记'}),'NOT_FOUND')
  assert.equal(ok(await as(otherStaff)('checkin','getCheckinExceptionPage',{page:1,pageSize:20})).total,0)
  // 学院不能使用签到异常接口。
  failure(await as(college)('checkin','addCheckinException',{bookingId:booked.id,reason:'学院登记'}),'FORBIDDEN')
  failure(await as(college)('checkin','getCheckinExceptionPage',{page:1,pageSize:20}),'FORBIDDEN')
  // 列表：教师按本校区分页查，学校管理员可查全部。
  const page=ok(await teacher('checkin','getCheckinExceptionPage',{page:1,pageSize:20}))
  assert.equal(page.total,1)
  assert.equal(page.items[0].reason,'学生迟到 10 分钟，已口头提醒')
  assert.equal(page.items[0].student.studentNo,'exc-student')
  assert.equal(page.items[0].handledBy,'exc-staff')
  assert.equal(page.items[0].session.date,ok(await teacher('checkin','getSessions')).find(row=>row.id===slotId).date)
  assert.equal(ok(await as(admin)('admin','getCheckinExceptionPage',{page:1,pageSize:20})).total,1)
  // 按场次过滤。
  const another=await slot(roundId,{items:items(2)})
  assert.equal(ok(await teacher('checkin','getCheckinExceptionPage',{page:1,pageSize:20,sessionId:another})).total,0)
  assert.equal(ok(await teacher('checkin','getCheckinExceptionPage',{page:1,pageSize:20,sessionId:slotId})).total,1)
  // 签到之后异常记录仍保留，签到状态不受影响。
  await db.query("UPDATE fitness.sessions SET start_at=statement_timestamp()-interval '1 minute',end_at=statement_timestamp()+interval '1 hour',booking_deadline=statement_timestamp()-interval '2 hour',cancel_until=statement_timestamp()-interval '2 hour' WHERE id=$1",[slotId])
  const current=ok(await as(admin)('admin','getBookingPage',{page:1,pageSize:20})).items.find(row=>row.id===booked.id)
  ok(await teacher('checkin','changeBooking',booked.id,'checkin',current.version))
  assert.equal((await db.query('SELECT status FROM fitness.bookings WHERE id=$1',[booked.id])).rows[0].status,'checked_in')
  assert.equal(ok(await teacher('checkin','getCheckinExceptionPage',{page:1,pageSize:20})).total,1)
})
