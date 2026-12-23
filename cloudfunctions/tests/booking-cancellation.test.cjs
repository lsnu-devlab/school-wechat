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
  const scope='test-booking'
  const backend=createBackend(pool,{scope,credentialKey:'10'.repeat(32)},provider)
  async function login(username, staff=false) {
    const id=randomUUID(),uid=randomUUID(),password='Local-only-password-123!'
    await provider.ensureUser({uid,username,password})
    await db.query("INSERT INTO fitness.accounts(id,provider,provider_scope,subject,cloudbase_uid) VALUES($1,'cloudbase',$2,$3,$4)",[id,scope,username,uid])
    if (staff) await db.query("INSERT INTO fitness.admin_roles(account_id,role) VALUES($1,'administrator')",[id])
    else {
      const studentId=randomUUID()
      await db.query("INSERT INTO fitness.students(id,student_no,name,college,class_name) VALUES($1,$2,$2,'测试学院','测试班级')",[studentId,username])
      await db.query("INSERT INTO fitness.student_bindings(id,account_id,student_id,verification_method) VALUES($1,$2,$3,'test-fixture')",[randomUUID(),id,studentId])
    }
    const {accessToken}=ok(await backend.dispatch('auth',{action:'login',args:[username,password]}))
    return (action,...args)=>backend.dispatch(action.includes('EmergencyCancellation')?'admin':action.startsWith('getMessage')?'auth':staff?'checkin':'appointment',{action,args,accessToken})
  }
  async function round() {
    const id=randomUUID()
    await db.query("INSERT INTO fitness.test_rounds(id,name,academic_year_start) VALUES($1,'测试轮次',2026)",[id])
    return id
  }
  async function slot(roundId, start, capacity=1, deadline=start) {
    const id=randomUUID()
    await db.query(`INSERT INTO fitness.sessions(id,round_id,title,location,start_at,end_at,booking_deadline,cancel_until,capacity)
      VALUES($1,$2,'测试场次','测试地点',$3,$4,$5,$3,$6)`,
      [id,roundId,new Date(start),new Date(start+60*minute),new Date(deadline),capacity])
    return id
  }
  return {db,backend,login,round,slot}
}
function ok(response) {
  assert.equal(response.success,true,JSON.stringify(response))
  return response.data
}
const reserve=(api,slotId)=>api('createBooking',{slotId,requestId:randomUUID()})
const cancel=(api,id,requestId=randomUUID())=>api('cancelBooking',id,{requestId})
const startPastDeadline=(db,slotId)=>db.query(`UPDATE fitness.sessions SET start_at=statement_timestamp()-interval '16 minutes',
  booking_deadline=statement_timestamp()-interval '17 minutes',cancel_until=statement_timestamp()-interval '17 minutes',
  end_at=statement_timestamp()+interval '40 minutes' WHERE id=$1`,[slotId])

test('自主取消三次后拦截第四次，同请求重放只扣一次，工作人员取消和新轮次独立',async t=>{
  const {db,login,round,slot}=await setup(t)
  const student=await login('student-one'),staff=await login('staff-one',true)
  const slotId=await slot(await round(),Date.now()+120*minute)
  const staffCancelled=ok(await reserve(student,slotId))
  const checkinRow=ok(await staff('findCredential',staffCancelled.credential))
  assert.equal(ok(await staff('changeBooking',staffCancelled.id,'cancel',checkinRow.version)).status,'cancelled')
  const staffNotice=ok(await student('getMessagePage',{page:1,pageSize:20})).items.find(n=>n.title==='体测预约已取消，请重新预约')
  assert.equal(staffNotice.destination.page,'sessions')
  assert.equal(staffNotice.destination.action,'rebook')
  for (let remaining=3;remaining>0;remaining--) {
    const current=ok(await reserve(student,slotId))
    assert.equal(ok(await student('getBooking',current.id)).cancelRemaining,remaining)
    const requestId=randomUUID()
    const response=await cancel(student,current.id,requestId)
    assert.equal(ok(response).status,'cancelled')
    assert.deepEqual(await cancel(student,current.id,requestId),response)
    assert.equal(ok(await student('getSlot',slotId)).remaining,1)
  }
  const current=ok(await reserve(student,slotId))
  assert.equal((await cancel(student,current.id)).error.code,'CANCEL_LIMIT_REACHED')
  const detail=ok(await student('getBooking',current.id))
  assert.equal(detail.status,'reserved')
  assert.equal(detail.actions.cancel,false)
  assert.equal(detail.cancelRemaining,0)
  assert.equal(ok(await student('getSlot',slotId)).remaining,0)
  const anotherSlot=await slot(await round(),Date.now()+120*minute)
  const anotherBooking=ok(await reserve(student,anotherSlot))
  await db.query("UPDATE fitness.sessions SET booking_deadline=statement_timestamp()-interval '1 minute' WHERE id=$1",[anotherSlot])
  assert.equal(ok(await student('getSlot',anotherSlot)).status,'closed')
  assert.equal(ok(await cancel(student,anotherBooking.id)).status,'cancelled')
  const peer=await login('student-peer')
  assert.equal(ok(await peer('getSlot',anotherSlot)).backfill,true)
  assert.equal(ok(await reserve(peer,anotherSlot)).status,'reserved')
  assert.equal(ok(await peer('getSlot',anotherSlot)).status,'closed')
  assert.equal((await db.query("SELECT count(*)::int AS n FROM fitness.bookings WHERE cancel_reason='student'")).rows[0].n,4)
})

test('超时立即释放补位名额，旧码失效，补位可签到且定时任务只记一次取消',async t=>{
  const {db,backend,login,round,slot}=await setup(t)
  const student=await login('owner-one'),other=await login('owner-two'),
    third=await login('owner-three'),staff=await login('checkin-one',true)
  const roundId=await round(), slotId=await slot(roundId,Date.now()+120*minute)
  const nextSlot=await slot(roundId,Date.now()+240*minute)
  const original=ok(await reserve(student,slotId))
  const originalRow=ok(await staff('findCredential',original.credential))
  await startPastDeadline(db,slotId)

  assert.equal((await db.query('SELECT status FROM fitness.bookings WHERE id=$1',[original.id])).rows[0].status,'reserved')
  const expired=ok(await student('getBooking',original.id))
  assert.equal(expired.status,'cancelled')
  assert.equal(expired.cancelReason,'timeout')
  assert.equal(expired.credential,'')
  assert.equal(expired.cancelRemaining,3)
  assert.equal(ok(await student('getBookingPage',{status:'active',page:1,pageSize:20})).total,0)
  assert.equal(ok(await staff('findCredential',original.credential)).status,'cancelled')
  assert.equal(ok(await staff('getBookingPage',{attendance:'pending',page:1,pageSize:20})).total,0)
  assert.equal((await staff('changeBooking',original.id,'checkin',originalRow.version)).error.code,'CHECKIN_OUTSIDE_WINDOW')
  const vacancy=ok(await other('getSlot',slotId))
  assert.equal(vacancy.status,'open')
  assert.equal(vacancy.backfill,true)
  assert.equal(vacancy.remaining,1)
  const browser=ok(await other('getSlotBrowser',{date:vacancy.date,page:1,pageSize:20}))
  assert.equal(browser.items.find(item=>item.id===slotId).backfill,true)
  assert.equal(browser.calendar.find(item=>item.date===vacancy.date).status,'open')

  const contenders=await Promise.all([reserve(other,slotId),reserve(third,slotId)])
  assert.equal(contenders.filter(response=>response.success).length,1)
  const backfill=ok(contenders.find(response=>response.success))
  assert(Date.parse(backfill.checkInDeadline)>Date.now())
  const backfillRow=ok(await staff('findCredential',backfill.credential))
  assert.equal(ok(await staff('changeBooking',backfill.id,'checkin',backfillRow.version)).status,'checked_in')
  assert.equal((await backend.runScheduled()).expiredBookings,1)
  assert.equal((await backend.runScheduled()).expiredBookings,0)
  const readHome={page:1,pageSize:3}
  const inbox=ok(await student('getMessagePage',readHome))
  const notices=inbox.items.filter(item=>item.title==='体测预约已超时取消')
  assert.equal(notices.length,1)
  const [notice]=notices
  assert.equal(notice.readAt,null)
  assert.equal(notice.destination.page,'sessions')
  assert.equal(notice.destination.action,'rebook')
  assert.match(notice.body,/测试场次.*请重新预约/)
  assert.equal((await other('getMessage',notice.id)).error.code,'NOT_FOUND')
  assert.ok(ok(await student('getMessage',notice.id)).readAt)
  assert.equal(ok(await student('getMessagePage',readHome)).unread,inbox.unread-1)
  const events=await db.query("SELECT actor_id FROM fitness.booking_events WHERE action='timeout' AND booking_id=$1",[original.id])
  assert.deepEqual(events.rows,[{actor_id:null}])
  assert.equal((await db.query('SELECT occupied_count::int AS occupied FROM fitness.session_attendance WHERE session_id=$1',[slotId])).rows[0].occupied,1)
  const renewed=ok(await reserve(student,nextSlot))
  await startPastDeadline(db,nextSlot)
  const laterSlot=await slot(roundId,Date.now()+240*minute)
  assert.equal(ok(await reserve(student,laterSlot)).status,'reserved')
  assert.equal((await backend.runScheduled()).expiredBookings,0)
  const receipt=await db.query("SELECT status,recipients FROM fitness.automation_events WHERE event_key=$1",['booking-timeout:'+renewed.id])
  assert.deepEqual(receipt.rows,[{status:'delivered',recipients:1}])
})

test('停办仅取消选中场次待签到预约，学校消息通知本人自行重约',async t=>{
  const {db,login,round,slot}=await setup(t)
  const admin=await login('cancel-admin',true),student=await login('affected'),peer=await login('signed')
  const firstRound=await round(),start=Date.now()+120*minute
  const a=await slot(firstRound,start,2),b=await slot(await round(),start),other=await slot(firstRound,start)
  const one=ok(await reserve(student,a)),two=ok(await reserve(student,b))
  const input={sessionIds:[a,b],reason:'场地维修'}
  const preview=()=>admin('previewEmergencyCancellation',input)
  assert.equal((await student('previewEmergencyCancellation',input)).error.code,'FORBIDDEN')
  const before=ok(await preview())
  const signed=ok(await reserve(peer,a))
  const confirm=p=>({...input,token:p.token,requestId:randomUUID()})
  assert.equal((await admin('confirmEmergencyCancellation',confirm(before))).error.code,'VERSION_CONFLICT')
  assert.equal(ok(await student('getBooking',one.id)).status,'reserved')
  await db.query("UPDATE fitness.bookings SET status='checked_in',checked_in_at=now(),checked_in_by=(SELECT id FROM fitness.accounts WHERE subject='cancel-admin') WHERE id=$1",[signed.id])
  const p=ok(await preview()),request=confirm(p)
  assert.equal(p.studentCount,1)
  assert.equal(p.bookingCount,2)
  assert.deepEqual(ok(await admin('confirmEmergencyCancellation',request)),p)
  assert.deepEqual(ok(await admin('confirmEmergencyCancellation',request)),p)
  for(const old of [one,two]){
    const row=ok(await student('getBooking',old.id))
    assert.equal(row.status,'cancelled')
    assert.equal(row.emergencyReason,input.reason)
    assert.equal(row.cancelRemaining,3)
    assert.equal(row.credential,'')
  }
  assert.equal(ok(await peer('getBooking',signed.id)).status,'checked_in')
  assert.equal(ok(await student('getSlot',a)).status,'closed')
  assert.equal(ok(await student('getSlot',a)).remaining,1)
  assert.equal(ok(await student('getBookingPage',{page:1,pageSize:10,status:'active'})).total,0)
  const page={page:1,pageSize:20},notices=ok(await student('getMessagePage',page)).items.filter(n=>n.title.includes('停办'))
  assert.equal(notices.length,1)
  assert.match(notices[0].body,/场地维修/)
  assert.equal(notices[0].destination.action,'rebook')
  assert.equal(notices[0].destination.page,'sessions')
  assert.equal((await peer('getMessage',notices[0].id)).error.code,'NOT_FOUND')
  assert.equal(ok(await reserve(student,other)).status,'reserved')
  assert.equal(ok(await student('getBooking',one.id)).emergencyReason,input.reason)
})

test('按校区范围停办只影响指定校区指定日期的开放场次，支持幂等重放并通知到人',async t=>{
  const {db,login,round,slot}=await setup(t)
  const admin=await login('campus-cancel-admin',true),r=await round()
  const base=Date.now()+180*minute
  const dayOf=ms=>new Date(ms+8*3600000).toISOString().slice(0,10)
  const day=dayOf(base),nextDay=dayOf(base+26*3600000)
  assert.notEqual(nextDay,day)
  const ht1=await slot(r,base,2),ht2=await slot(r,base,2),sq=await slot(r,base,2),next=await slot(r,base+26*3600000,2)
  await db.query("UPDATE fitness.sessions SET campus='海棠校区' WHERE id=ANY($1::uuid[])",[[ht1,ht2]])
  await db.query("UPDATE fitness.sessions SET campus='苏稽校区' WHERE id=ANY($1::uuid[])",[[sq,next]])
  const people=await Promise.all(['campus-ht-1','campus-ht-2','campus-sq-day','campus-sq-next'].map(name=>login(name)))
  const [one,two,three,four]=[ok(await reserve(people[0],ht1)),ok(await reserve(people[1],ht2)),ok(await reserve(people[2],sq)),ok(await reserve(people[3],next))]
  const input={campus:'苏稽校区',date:day,reason:'校区场地检修'}
  assert.equal((await people[0]('previewEmergencyCancellation',input)).error.code,'FORBIDDEN')
  assert.equal((await admin('previewEmergencyCancellation',{...input,campus:'东校区'})).error.code,'INVALID_ARGUMENT')
  assert.equal((await admin('previewEmergencyCancellation',{...input,date:'2026-02-30'})).error.code,'INVALID_ARGUMENT')
  assert.equal((await admin('previewEmergencyCancellation',{...input,sessionIds:[sq]})).error.code,'INVALID_ARGUMENT')
  assert.equal((await admin('previewEmergencyCancellation',{...input,date:'2099-01-01'})).error.code,'NOT_FOUND')
  const p=ok(await admin('previewEmergencyCancellation',input))
  assert.equal(p.sessionCount,1);assert.equal(p.bookingCount,1);assert.equal(p.studentCount,1)
  const nextPreview=ok(await admin('previewEmergencyCancellation',{...input,date:nextDay}))
  assert.equal(nextPreview.sessionCount,1);assert.equal(nextPreview.bookingCount,1)
  // 预览不改数据。
  assert.equal((await db.query('SELECT state FROM fitness.sessions WHERE id=$1',[sq])).rows[0].state,'open')
  const request={...input,token:p.token,requestId:randomUUID()}
  assert.equal((await admin('confirmEmergencyCancellation',{...request,reason:'改了口径'})).error.code,'VERSION_CONFLICT')
  assert.equal(ok(await admin('confirmEmergencyCancellation',request)).bookingCount,1)
  // 同一请求重放：即使场次已关闭也直接返回原结果，不重复取消/通知。
  assert.deepEqual(ok(await admin('confirmEmergencyCancellation',request)),p)
  // 已签到记录不受影响：把 sq 的另一条预约先签到不可能，因为该场次只有一名学生；这里验证其他场次预约与状态。
  for(const [idx,old] of [one,two,three,four].entries()){
    const row=ok(await people[idx]('getBooking',old.id))
    assert.equal(row.status,idx===2?'cancelled':'reserved')
    if(idx===2){assert.equal(row.emergencyReason,input.reason);assert.equal(row.credential,'')}
  }
  for(const [id,state] of [[ht1,'open'],[ht2,'open'],[next,'open'],[sq,'closed']])assert.equal((await db.query('SELECT state FROM fitness.sessions WHERE id=$1',[id])).rows[0].state,state)
  for(const [idx,s] of people.entries()){
    const notices=ok(await s('getMessagePage',{page:1,pageSize:20})).items.filter(n=>n.title.includes('停办'))
    assert.equal(notices.length,idx===2?1:0)
    if(idx===2){assert.match(notices[0].body,/校区场地检修/);assert.equal(notices[0].destination.action,'rebook')}
  }
  // 其他校区同日、同校区次日仍可正常停办；已关闭场次不会再次计入。
  assert.equal(ok(await admin('previewEmergencyCancellation',{...input,date:nextDay})).bookingCount,1)
  const other=ok(await admin('previewEmergencyCancellation',{...input,campus:'海棠校区',date:day}))
  assert.equal(other.sessionCount,2);assert.equal(other.bookingCount,2);assert.equal(other.studentCount,2)
})
