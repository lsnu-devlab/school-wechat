// issue #74：按项目预约主流程（项目目录、性别/场地、多项目一单、项目名额、满额整单失败、改约/取消/补位）。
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

async function setup(t) {
  const db=new PGlite()
  t.after(()=>db.close())
  await db.exec('CREATE ROLE fitness_runtime')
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
  const scope='test-project-booking'
  const backend=createBackend(pool,{scope,credentialKey:'12'.repeat(32)},provider)
  const tokens=new Map()
  async function makeUser(username,options={}) {
    const id=randomUUID(),uid=randomUUID(),password='Local-only-password-123!'
    await provider.ensureUser({uid,username,password})
    await db.query("INSERT INTO fitness.accounts(id,provider,provider_scope,subject,cloudbase_uid) VALUES($1,'cloudbase',$2,$3,$4)",[id,scope,username,uid])
    let studentId=null
    if(options.staff) await db.query("INSERT INTO fitness.admin_roles(account_id,role) VALUES($1,'administrator')",[id])
    else {
      studentId=randomUUID()
      await db.query("INSERT INTO fitness.students(id,student_no,name,college,class_name,sex,campus) VALUES($1,$2,$2,'测试学院','测试班级',$3,$4)",
        [studentId,username,options.sex||'male',options.campus||'苏稽校区'])
      await db.query("INSERT INTO fitness.student_bindings(id,account_id,student_id,verification_method) VALUES($1,$2,$3,'test-fixture')",[randomUUID(),id,studentId])
    }
    return {id,username,password,studentId}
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
    await db.query("INSERT INTO fitness.test_rounds(id,name,academic_year_start) VALUES($1,'项目预约测试轮次',2026)",[id])
    return id
  }
  async function slot(roundId,options={}) {
    const id=randomUUID(),start=options.start??Date.now()+120*minute
    const cap=(options.items||[]).reduce((sum,row)=>sum+row.capacity,0)||options.capacity||1
    const deadline=options.deadline??start-minute
    await db.query(`INSERT INTO fitness.sessions(id,round_id,title,location,start_at,end_at,booking_deadline,cancel_until,capacity,state,campus)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'open',$10)`,
      [id,roundId,options.title||'项目场次',options.location||(options.campus==='海棠校区'?'北校区操场':'文体中心一楼 / 田径场'),new Date(start),new Date(start+60*minute),new Date(deadline),new Date(deadline),cap,options.campus||'苏稽校区'])
    for(const row of (options.items||[])) await db.query('INSERT INTO fitness.session_items(session_id,item_code,capacity) VALUES($1,$2,$3)',[id,row.itemCode,row.capacity])
    return id
  }
  return {db,backend,provider,makeUser,as,round,slot}
}
function ok(response) {
  assert.equal(response.success,true,JSON.stringify(response))
  return response.data
}
const failure=(response,code)=>{assert.equal(response.success,false,JSON.stringify(response));assert.equal(response.error.code,code,JSON.stringify(response.error));return response.error}
const create=(api,slotId,itemCodes,requestId=randomUUID())=>api('appointment','createBooking',{slotId,...(itemCodes===undefined?{}:{itemCodes}),requestId})
const cancel=(api,bookingId)=>api('appointment','cancelBooking',bookingId,{requestId:randomUUID()})
const slotDate=async(db,slotId)=>String((await db.query("SELECT (start_at AT TIME ZONE 'Asia/Shanghai')::date::text AS day FROM fitness.sessions WHERE id=$1",[slotId])).rows[0].day)
// 固定取「上海今天 + N 天」，避免测试依赖当前时刻（如 09:00 后当天 08:00 截止已过）。
const shanghaiDay=(daysAhead=2)=>new Date(Date.now()+8*3600000+daysAhead*86400000).toISOString().slice(0,10)
const usage=async(db,slotId,itemCode)=>Number((await db.query('SELECT remaining FROM fitness.session_item_attendance WHERE session_id=$1 AND item_code=$2',[slotId,itemCode])).rows[0].remaining)

test('项目目录按性别返回：苏稽分室内外场地，海棠统一北校区操场',async t=>{
  const {db,makeUser,as,round,slot}=await setup(t)
  const male=await makeUser('male-suji',{sex:'male',campus:'苏稽校区'})
  const female=await makeUser('female-suji',{sex:'female',campus:'苏稽校区'})
  const haitang=await makeUser('male-haitang',{sex:'male',campus:'海棠校区'})
  const roundId=await round()
  const suji=await slot(roundId,{items:items(5)})
  const hat=await slot(roundId,{items:items(5),campus:'海棠校区',start:Date.now()+180*minute})
  const date=await slotDate(db,suji)
  const maleItems=ok(await as(male)('appointment','getSlotBrowser',{date,page:1,pageSize:20})).items.find(row=>row.id===suji).items
  assert.deepEqual(maleItems.map(row=>row.name),['身高','体重','肺活量','立定跳远','坐位体前屈','引体向上','50米跑','1000米跑'])
  assert.deepEqual(maleItems.map(row=>row.venue),['文体中心一楼','文体中心一楼','文体中心一楼','文体中心一楼','文体中心一楼','田径场','田径场','田径场'])
  assert(maleItems.every(row=>row.remaining===5))
  const slotView=ok(await as(male)('appointment','getSlot',suji))
  assert.equal(slotView.items.length,8)
  assert.equal(slotView.remaining,40)
  const femaleItems=ok(await as(female)('appointment','getSlot',suji)).items
  assert.deepEqual(femaleItems.map(row=>row.name),['身高','体重','肺活量','立定跳远','坐位体前屈','仰卧起坐','50米跑','800米跑'])
  assert.deepEqual(femaleItems.map(row=>row.venue),['文体中心一楼','文体中心一楼','文体中心一楼','文体中心一楼','文体中心一楼','文体中心一楼','田径场','田径场'])
  assert(!femaleItems.some(row=>row.code==='pullup'||row.code==='run1000'))
  assert(!maleItems.some(row=>row.code==='situp'||row.code==='run800'))
  const hatDate=await slotDate(db,hat)
  const hatItems=ok(await as(haitang)('appointment','getSlotBrowser',{date:hatDate,page:1,pageSize:20})).items.find(row=>row.id===hat).items
  assert.equal(hatItems.length,8)
  assert(hatItems.every(row=>row.venue==='北校区操场'),'海棠全部项目统一在北校区操场')
  // 校区隔离：海棠学生看不到苏稽场次。
  assert.equal(ok(await as(haitang)('appointment','getSlotBrowser',{date,page:1,pageSize:20})).items.some(row=>row.id===suji),false)
})

test('一次提交多个项目占各自名额，取消后按项目释放',async t=>{
  const {db,makeUser,as,round,slot}=await setup(t)
  const student=await makeUser('multi-item',{sex:'male',campus:'苏稽校区'})
  const roundId=await round()
  const slotId=await slot(roundId,{items:[{itemCode:'vital',capacity:1},{itemCode:'sprint',capacity:1},{itemCode:'jump',capacity:2}]})
  const booked=ok(await create(as(student),slotId,['vital','sprint']))
  assert.equal(booked.status,'reserved')
  assert.deepEqual(booked.items.map(row=>row.name),['肺活量','50米跑'])
  assert.deepEqual(booked.items.map(row=>row.venue),['文体中心一楼','田径场'])
  assert.equal(await usage(db,slotId,'vital'),0)
  assert.equal(await usage(db,slotId,'sprint'),0)
  assert.equal(await usage(db,slotId,'jump'),2)
  const view=ok(await as(student)('appointment','getSlot',slotId))
  assert.equal(view.remaining,2)
  assert.equal(view.items.find(row=>row.code==='vital').remaining,0)
  // 详情、我的预约、消息都带项目与各自场地。
  const detail=ok(await as(student)('appointment','getBooking',booked.id))
  assert.deepEqual(detail.items.map(row=>row.name),['肺活量','50米跑'])
  assert.equal(ok(await as(student)('appointment','getBookings',{})).length,1)
  const notice=ok(await as(student)('auth','getMessagePage',{page:1,pageSize:20})).items.find(row=>row.title==='体测预约成功')
  assert.match(notice.body,/肺活量（文体中心一楼）.*50米跑（田径场）/)
  // 取消释放两个项目的名额。
  const cancelled=ok(await cancel(as(student),booked.id))
  assert.equal(cancelled.status,'cancelled')
  assert.equal(await usage(db,slotId,'vital'),1)
  assert.equal(await usage(db,slotId,'sprint'),1)
  assert.equal(ok(await as(student)('appointment','getSlot',slotId)).remaining,4)
})

test('任一项目满额则整单失败并返回满额项目名称，不产生部分预约',async t=>{
  const {db,makeUser,as,round,slot}=await setup(t)
  const first=await makeUser('full-first',{sex:'male'})
  const second=await makeUser('full-second',{sex:'male'})
  const roundId=await round()
  const slotId=await slot(roundId,{items:[{itemCode:'vital',capacity:1},{itemCode:'sprint',capacity:1},{itemCode:'jump',capacity:2}]})
  ok(await create(as(first),slotId,['vital']))
  const error=failure(await create(as(second),slotId,['vital','sprint']),'ITEM_FULL')
  assert.deepEqual(error.details.itemCodes,['vital'])
  assert.deepEqual(error.details.itemNames,['肺活量'])
  assert.match(error.message,/肺活量.*请预约下一场/)
  // 整单失败：既不占 sprint，也不留下任何预约单。
  assert.equal(ok(await as(second)('appointment','getBookings',{})).length,0)
  assert.equal(await usage(db,slotId,'sprint'),1)
  assert.equal(await usage(db,slotId,'jump'),2)
  // 改选未满的单项可以成功。
  const single=ok(await create(as(second),slotId,['sprint']))
  assert.equal(single.status,'reserved')
  assert.equal(await usage(db,slotId,'sprint'),0)
})

test('同轮不同场次可预约不同项目；同项目或同一时段重复被拒绝',async t=>{
  const {db,makeUser,as,round,slot}=await setup(t)
  const student=await makeUser('cross-session',{sex:'male'})
  const roundId=await round()
  // 固定到「上海今天 + 2 天」的同一天内，避免临近午夜时后续场次落到次日导致按日期查询取不到。
  const day=shanghaiDay(2),base=Date.parse(day+'T08:00:00+08:00')
  const first=await slot(roundId,{items:items(3),start:base})
  const second=await slot(roundId,{items:items(3),start:base+120*minute})
  const third=await slot(roundId,{items:items(3),start:base+240*minute})
  const a=ok(await create(as(student),first,['vital']))
  const b=ok(await create(as(student),second,['sprint']))
  assert.equal(ok(await as(student)('appointment','getBookings',{})).length,2)
  failure(await create(as(student),second,['vital']),'DUPLICATE_BOOKING')
  failure(await create(as(student),second,['jump']),'DUPLICATE_BOOKING')
  failure(await create(as(student),first,['jump']),'DUPLICATE_BOOKING')
  failure(await create(as(student),third,['vital','jump']),'DUPLICATE_BOOKING')
  // 场次页：已约的场次显示「查看预约」，其他项目场次仍可继续预约未约项目。
  const browser=ok(await as(student)('appointment','getSlotBrowser',{date:day,page:1,pageSize:20}))
  assert.equal(browser.items.find(row=>row.id===first).activeBookingId,a.id)
  assert.equal(browser.items.find(row=>row.id===second).activeBookingId,b.id)
  assert.equal(browser.items.find(row=>row.id===third).activeBookingId,'')
  // 同一请求号重放返回同一结果；改内容后同号冲突。
  const requestId=randomUUID()
  const result=await as(student)('appointment','createBooking',{slotId:third,itemCodes:['jump'],requestId})
  assert.equal(ok(result).status,'reserved')
  assert.deepEqual(ok(await as(student)('appointment','createBooking',{slotId:third,itemCodes:['jump'],requestId})).id,ok(result).id)
  failure(await as(student)('appointment','createBooking',{slotId:third,itemCodes:['reach'],requestId}),'IDEMPOTENCY_CONFLICT')
})

test('同一时段按时间区间判重：跨场次重叠拒绝、相邻可约、改约同样校验；场次页返回本轮有效预约摘要',async t=>{
  const {db,makeUser,as,round,slot}=await setup(t)
  const student=await makeUser('time-overlap-a',{sex:'male'}),other=await makeUser('time-overlap-b',{sex:'male'})
  const roundId=await round(),day=shanghaiDay(2),base=Date.parse(day+'T08:00:00+08:00')
  const first=await slot(roundId,{items:items(3),start:base})                   // 08:00—09:00
  const overlap=await slot(roundId,{items:items(3),start:base+30*minute})      // 08:30—09:30
  const adjacent=await slot(roundId,{items:items(3),start:base+60*minute})     // 09:00—10:00（首尾相接不算重叠）
  const late=await slot(roundId,{items:items(3),start:base+120*minute})        // 10:00—11:00
  const a=ok(await create(as(student),first,['vital']))
  const conflict=failure(await create(as(student),overlap,['sprint']),'DUPLICATE_BOOKING')
  assert.match(conflict.message,/时间重叠/)
  const b=ok(await create(as(student),adjacent,['sprint']))
  // 场次页：本轮有效预约摘要同时包含 id、场次、时间、项目与补测标记，供二级页禁用「本轮已预约」。
  const browser=ok(await as(student)('appointment','getSlotBrowser',{date:day,page:1,pageSize:20}))
  assert.deepEqual(browser.activeBookings.map(row=>row.id).sort(),[a.id,b.id].sort())
  const summary=browser.activeBookings.find(row=>row.id===a.id)
  assert.equal(summary.slotId,first);assert.equal(summary.roundId,roundId);assert.equal(summary.date,day)
  assert.equal(summary.time,'08:00—09:00');assert.equal(summary.retest,false)
  assert.deepEqual(summary.items.map(item=>item.code),['vital'])
  assert.equal(new Date(summary.startAt).getTime(),base);assert.equal(new Date(summary.endAt).getTime(),base+60*minute)
  // 改约：目标时段与本人另一条有效预约重叠时拒绝，原预约保持不变；改到相邻时段则成功。
  const otherFirst=ok(await create(as(other),first,['jump']))
  const otherLate=ok(await create(as(other),late,['sprint']))
  failure(await as(other)('appointment','rescheduleBooking',{bookingId:otherLate.id,slotId:overlap,requestId:randomUUID()}),'DUPLICATE_BOOKING')
  assert.equal(ok(await as(other)('appointment','getBooking',otherLate.id)).slotId,late)
  const moved=ok(await as(other)('appointment','rescheduleBooking',{bookingId:otherLate.id,slotId:adjacent,requestId:randomUUID()}))
  assert.equal(moved.slotId,adjacent)
  assert.equal(moved.id,otherLate.id)
  assert.equal(ok(await as(other)('appointment','getBooking',otherFirst.id)).slotId,first)
})

test('伪造异性项目、未知项目、未开放项目与跨校区场次被拒绝',async t=>{
  const {db,makeUser,as,round,slot}=await setup(t)
  const male=await makeUser('forge-male',{sex:'male',campus:'苏稽校区'})
  const haitang=await makeUser('forge-haitang',{sex:'male',campus:'海棠校区'})
  const roundId=await round()
  const slotId=await slot(roundId,{items:[{itemCode:'vital',capacity:2},{itemCode:'sprint',capacity:2}]})
  failure(await create(as(male),slotId,['situp']),'INVALID_ARGUMENT')
  failure(await create(as(male),slotId,['run800']),'INVALID_ARGUMENT')
  failure(await create(as(male),slotId,['unknown']),'INVALID_ARGUMENT')
  failure(await create(as(male),slotId,['jump']),'INVALID_ARGUMENT')
  failure(await create(as(haitang),slotId,['vital']),'FORBIDDEN')
  assert.equal(ok(await as(male)('appointment','getBookings',{})).length,0)
  assert.equal(ok(await as(haitang)('appointment','getBookings',{})).length,0)
})

test('旧整场场次继续按整场预约：无项目字段、每轮唯一、与项目预约互不混用',async t=>{
  const {db,makeUser,as,round,slot}=await setup(t)
  const student=await makeUser('legacy-student',{sex:'male'})
  const roundId=await round()
  const legacy=await slot(roundId,{capacity:2,campus:''})
  const legacyOther=await slot(roundId,{capacity:2,campus:'',start:Date.now()+240*minute})
  const project=await slot(roundId,{items:items(2),start:Date.now()+360*minute})
  const old=ok(await create(as(student),legacy,undefined))
  assert.equal(old.items,undefined)
  assert.equal(ok(await as(student)('appointment','getSlot',legacy)).items,undefined)
  failure(await create(as(student),legacyOther,undefined),'DUPLICATE_BOOKING')
  failure(await create(as(student),legacyOther,['vital']),'INVALID_ARGUMENT')
  // 旧整场预约在场时不能改约进项目场次；先取消后可正常约项目。
  failure(await as(student)('appointment','rescheduleBooking',{bookingId:old.id,slotId:project,requestId:randomUUID()}),'SESSION_UNAVAILABLE')
  ok(await cancel(as(student),old.id))
  const fresh=ok(await create(as(student),project,['vital']))
  assert.equal(fresh.items[0].name,'肺活量')
  // 项目预约在场时也不能回退到旧整场场次。
  failure(await create(as(student),legacyOther,undefined),'DUPLICATE_BOOKING')
})

test('管理员保存场次项目名额：总容量自动求和，占用校验、旧场次保护',async t=>{
  const {db,makeUser,as,round,slot}=await setup(t)
  const admin=await makeUser('session-admin',{staff:true})
  const student=await makeUser('session-student',{sex:'male'})
  const other=await makeUser('session-student-2',{sex:'male'})
  const roundId=await round()
  const day=shanghaiDay(2)
  const base={roundId,title:'项目场次配置',date:day,startTime:'09:00',endTime:'10:00',location:'文体中心一楼 / 田径场',campus:'苏稽校区',capacity:30,state:'open',bookingDeadline:day+' 08:00',cancelUntil:day+' 08:30'}
  const saved=ok(await as(admin)('admin','saveSession',{...base,items:[{itemCode:'vital',capacity:2},{itemCode:'sprint',capacity:3}]}))
  assert.equal(saved.capacity,5)
  assert.equal(saved.items.length,2)
  assert.equal(saved.items.find(row=>row.code==='vital').name,'肺活量')
  assert.equal(saved.items.find(row=>row.code==='vital').venue,'文体中心一楼')
  assert.equal(saved.items.find(row=>row.code==='sprint').venue,'田径场')
  const reRead=ok(await as(admin)('admin','getSession',saved.id))
  assert.deepEqual(reRead.items.map(row=>[row.code,row.capacity]),[['vital',2],['sprint',3]])
  // 两位学生各占 vital 一个名额后：容量不能低于占用，也不能取消有占用的项目。
  ok(await create(as(student),saved.id,['vital']))
  ok(await create(as(other),saved.id,['vital']))
  const occupied=ok(await as(admin)('admin','getSession',saved.id))
  assert.equal(occupied.items.find(row=>row.code==='vital').occupied,2)
  const listed=ok(await as(admin)('admin','getSessionPage',{page:1,pageSize:20})).items.find(row=>row.id===saved.id)
  assert.equal(listed.capacity,5)
  assert.equal(listed.items.find(row=>row.code==='vital').occupied,2)
  failure(await as(admin)('admin','saveSession',{...base,items:[{itemCode:'vital',capacity:1},{itemCode:'sprint',capacity:3}]},saved.id,occupied.version),'CONFLICT')
  failure(await as(admin)('admin','saveSession',{...base,items:[{itemCode:'sprint',capacity:3}]},saved.id,occupied.version),'CONFLICT')
  const updated=ok(await as(admin)('admin','saveSession',{...base,items:[{itemCode:'vital',capacity:2},{itemCode:'sprint',capacity:5}]},saved.id,occupied.version))
  assert.equal(updated.capacity,7)
  assert.equal(updated.items.find(row=>row.code==='sprint').capacity,5)
  // 未配置项目的旧场次保存不受影响；已有整场预约的旧场次不能改成项目预约。
  const legacyStudent=await makeUser('session-student-3',{sex:'male'})
  const legacy=ok(await as(admin)('admin','saveSession',{...base,title:'旧整场场次'}))
  assert.equal(legacy.items,undefined)
  assert.equal(legacy.capacity,30)
  ok(await as(legacyStudent)('appointment','createBooking',{slotId:legacy.id,requestId:randomUUID()}))
  const legacyNow=ok(await as(admin)('admin','getSession',legacy.id))
  failure(await as(admin)('admin','saveSession',{...base,title:'旧整场场次',items:[{itemCode:'vital',capacity:2}]},legacy.id,legacyNow.version),'CONFLICT')
})

test('改约失败保留原预约；改约成功释放原场次项目名额',async t=>{
  const {db,makeUser,as,round,slot}=await setup(t)
  const student=await makeUser('reschedule-student',{sex:'male'})
  const roundId=await round()
  const first=await slot(roundId,{items:items(2)})
  const target=await slot(roundId,{items:items(2),start:Date.now()+240*minute})
  const missing=await slot(roundId,{items:items(2,['sprint','jump']),start:Date.now()+360*minute})
  const booked=ok(await create(as(student),first,['vital','sprint']))
  failure(await as(student)('appointment','rescheduleBooking',{bookingId:booked.id,slotId:missing,requestId:randomUUID()}),'SESSION_UNAVAILABLE')
  assert.equal(ok(await as(student)('appointment','getBooking',booked.id)).slotId,first)
  assert.equal(await usage(db,first,'vital'),1)
  assert.equal(await usage(db,missing,'sprint'),2)
  const moved=ok(await as(student)('appointment','rescheduleBooking',{bookingId:booked.id,slotId:target,requestId:randomUUID()}))
  assert.equal(moved.slotId,target)
  assert.deepEqual(moved.items.map(row=>row.name),['肺活量','50米跑'])
  assert.equal(await usage(db,first,'vital'),2)
  assert.equal(await usage(db,first,'sprint'),2)
  assert.equal(await usage(db,target,'vital'),1)
  assert.equal(await usage(db,target,'sprint'),1)
  // 改约后同一时段已有预约，不能再约第二个单子。
  failure(await create(as(student),target,['jump']),'DUPLICATE_BOOKING')
})

test('多个学生并发抢最后一个项目名额只成功一次，且不留下部分占用',async t=>{
  const {db,makeUser,as,round,slot}=await setup(t)
  const roundId=await round()
  const slotId=await slot(roundId,{items:[{itemCode:'vital',capacity:1},{itemCode:'sprint',capacity:10}]})
  const students=[]
  for(let n=0;n<8;n++)students.push(await makeUser('race-'+n,{sex:'male'}))
  const responses=await Promise.all(students.map(student=>create(as(student),slotId,['vital','sprint'])))
  assert.equal(responses.filter(row=>row.success).length,1)
  for(const row of responses.filter(row=>!row.success))assert.equal(row.error.code,'ITEM_FULL')
  assert.equal(await usage(db,slotId,'vital'),0)
  assert.equal(await usage(db,slotId,'sprint'),9)
  assert.equal(Number((await db.query('SELECT count(*)::int AS n FROM fitness.bookings WHERE session_id=$1',[slotId])).rows[0].n),1)
  assert.equal(Number((await db.query('SELECT count(*)::int AS n FROM fitness.booking_items bi JOIN fitness.bookings b ON b.id=bi.booking_id WHERE b.session_id=$1',[slotId])).rows[0].n),2)
})

test('超时未签到后项目名额按补位规则释放',async t=>{
  const {db,makeUser,as,round,slot}=await setup(t)
  const student=await makeUser('timeout-student',{sex:'male'})
  const other=await makeUser('timeout-other',{sex:'male'})
  const roundId=await round()
  const slotId=await slot(roundId,{items:[{itemCode:'vital',capacity:1},{itemCode:'sprint',capacity:1}]})
  const booked=ok(await create(as(student),slotId,['vital','sprint']))
  await db.query(`UPDATE fitness.sessions SET start_at=statement_timestamp()-interval '16 minutes',
    booking_deadline=statement_timestamp()-interval '17 minutes',cancel_until=statement_timestamp()-interval '17 minutes',
    end_at=statement_timestamp()+interval '40 minutes' WHERE id=$1`,[slotId])
  // 读取时立即按超时生效，名额转入补位。
  const view=ok(await as(other)('appointment','getSlot',slotId))
  assert.equal(view.status,'open')
  assert.equal(view.backfill,true)
  assert.equal(view.remaining,2)
  assert.deepEqual(view.items.map(row=>row.remaining),[1,1])
  assert.equal(ok(await as(student)('appointment','getBooking',booked.id)).status,'cancelled')
  const refill=ok(await create(as(other),slotId,['vital','sprint']))
  assert.equal(refill.status,'reserved')
})
