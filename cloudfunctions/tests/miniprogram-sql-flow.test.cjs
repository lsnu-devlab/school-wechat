// 仅替代微信运行时/平台认证传输；页面、Service、业务后端及SQL均用正式实现。
// 不读取本地云凭据，不连接云环境，也不代表手机摄像头或真实微信授权验收。
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto')
const {PGlite}=require('@electric-sql/pglite'),ts=require('typescript')
const {createBackend}=require('../dist/.build/cloudfunctions/backend'),{createAuthProvider}=require('./support/auth-provider.cjs')
const root=path.resolve(__dirname,'../..')
function page(relative){let definition;global.Component=d=>definition=d;const file=path.join(root,'miniprogram',relative);delete require.cache[require.resolve(file)];require(file);const owner={data:structuredClone(definition.data),setData(value){Object.assign(this.data,value)}};for(const[k,v]of Object.entries(definition.methods))owner[k]=v.bind(owner);return owner}
test('小程序页面和真实Service经SQL后端跑通预约签到、成绩和首页超时通知',async t=>{
 const db=new PGlite();t.after(()=>db.close())
 const migrations=path.join(root,'database/migrations')
 for(const name of fs.readdirSync(migrations).filter(n=>n.endsWith('.sql')).sort())await db.exec(fs.readFileSync(path.join(migrations,name),'utf8'))
 let queue=Promise.resolve()
 const pool={async connect(){const previous=queue;let release;queue=new Promise(r=>release=r);await previous;return{query:async(sql,values)=>{const r=await db.query(sql,values);return{rows:r.rows,rowCount:r.affectedRows??r.rows.length}},release}}}
 const provider=createAuthProvider(),backend=createBackend(pool,{scope:'mini-sql-local',credentialKey:'ef'.repeat(32)},provider)
 const adminId=randomUUID(),uid=randomUUID(),password='Local-only-password-123!'
 await provider.ensureUser({uid,username:'mini-admin',password})
 await db.query("INSERT INTO fitness.accounts(id,provider,provider_scope,subject,cloudbase_uid) VALUES($1,'cloudbase','mini-sql-local','mini-admin',$2)",[adminId,uid])
 await db.query("INSERT INTO fitness.admin_roles(account_id,role) VALUES($1,'administrator')",[adminId])
 const previous={wx:global.wx,Component:global.Component,getApp:global.getApp,getCurrentPages:global.getCurrentPages,extension:require.extensions['.ts'],tz:process.env.TZ}
 t.after(()=>{global.wx=previous.wx;global.Component=previous.Component;global.getApp=previous.getApp;global.getCurrentPages=previous.getCurrentPages;require.extensions['.ts']=previous.extension;if(previous.tz===undefined)delete process.env.TZ;else process.env.TZ=previous.tz})
 process.env.TZ='Asia/Shanghai'
 require.extensions['.ts']=(mod,file)=>mod._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText,file)
 const storage=new Map(),navigation=[];let scanCredential=''
 global.wx={getStorageSync:key=>structuredClone(storage.get(key)),setStorageSync:(key,value)=>storage.set(key,structuredClone(value)),removeStorageSync:key=>storage.delete(key),showToast(){},navigateTo:options=>navigation.push(options.url),redirectTo:options=>navigation.push(options.url),switchTab:options=>navigation.push(options.url),scanCode:options=>options.success({result:scanCredential}),cloud:{callFunction:async request=>({result:await backend.dispatch(request.name,JSON.parse(JSON.stringify(request.data)))})}}
 const app={globalData:{}};global.getApp=()=>app;global.getCurrentPages=()=>[]
 const fromMini=relative=>require(path.join(root,'miniprogram',relative))
 const {callCloud}=fromMini('services/cloud-client.ts'),{adminService}=fromMini('admin/services/admin.service.ts'),{appointmentService}=fromMini('services/appointment.service.ts')
 const login=async role=>{const p=page('pages/account-login/account-login.ts');p.onLoad({role});p.inputAccount({detail:{value:role==='admin'?'mini-admin':'mini-student'}});p.inputPassword({detail:{value:password}});await p.submit();assert.equal(p.data.error,'');assert.equal(p.data.password,'')}
 await login('admin');assert.equal(navigation.pop(),'/admin/pages/workbench/workbench')
 await adminService.importStudents('学号,姓名,性别,年级,学院,班级,校区\n888800000001,本地闭环学生,男,1,本地测试学院,本地测试班,海棠校区')
 const person=(await adminService.getStudents())[0]
 const systemId=randomUUID()
 await provider.ensureUser({uid:systemId,username:'mini-system',password})
 await db.query("INSERT INTO fitness.accounts(id,provider,provider_scope,subject,cloudbase_uid) VALUES($1,'cloudbase','mini-sql-local','mini-system',$2)",[systemId,systemId])
 await db.query("INSERT INTO fitness.admin_roles(account_id,role) VALUES($1,'super_administrator')",[systemId])
 const system=(await backend.dispatch('auth',{action:'login',args:['mini-system',password]})).data
 assert.equal((await backend.dispatch('auth',{action:'provisionAccount',args:[{username:'mini-student',password,studentId:person.id}],accessToken:system.accessToken})).success,true)
 const round=await callCloud('admin','createRound',[{name:'本地闭环轮次',academicYear:'2026—2027'}])
 const day=new Date(Date.now()+32*3600000).toISOString().slice(0,10),input={roundId:round.id,title:'本地闭环场次',date:day,startTime:'09:00',endTime:'10:00',location:'本地测试地点',campus:'海棠校区',capacity:2,state:'open',bookingDeadline:day+'T08:00:00+08:00',cancelUntil:day+'T08:30:00+08:00'}
 const a=await adminService.saveSession(input),b=await adminService.saveSession({...input,title:'本地闭环第二场'})
 const timeoutRound=await callCloud('admin','createRound',[{name:'超时测试轮次',academicYear:'2026—2027'}])
 const timeoutSession=await adminService.saveSession({...input,roundId:timeoutRound.id,title:'超时通知测试场次'})
 await login('student');assert.equal(navigation.pop(),'/pages/index/index')
 const sessions=page('pages/sessions/sessions.ts');await sessions.refresh();assert.equal(sessions.data.error,'');sessions.selectSlot({currentTarget:{dataset:{id:a.id}}});assert.equal(navigation.length,0,'普通预约应从一级场次入口进入，不通过旧时段列表直接跳转')
 const create=page('pages/booking-confirm/booking-confirm.ts');create.onLoad({id:a.id});await create.refresh();assert.equal(create.data.cancelUntilText,day+' 08:30');await create.submit();assert.equal(create.data.submitError,'')
 const first=(await appointmentService.getBookings())[0];assert.equal(first.status,'reserved');assert(navigation.pop().includes(first.id))
 await create.submit();assert.equal((await appointmentService.getBookings()).length,1,'原请求号重放不得重复预约');navigation.pop()
 const change=page('pages/booking-confirm/booking-confirm.ts');change.onLoad({id:b.id,bookingId:first.id});await change.refresh();await change.submit();assert.equal(change.data.submitError,'');assert.equal((await appointmentService.getBooking(first.id)).slotId,b.id)
 const detail=page('pages/booking-detail/booking-detail.ts');detail.onLoad({id:first.id});await detail.refresh()
 assert.equal(detail.data.booking.cancelRemaining,3);assert.equal(detail.data.checkInDeadlineText,day+' 09:15')
 detail.ask({currentTarget:{dataset:{action:'cancel'}}});await detail.confirmAction();assert.equal(detail.data.booking.status,'cancelled')
 const again=page('pages/booking-confirm/booking-confirm.ts');again.onLoad({id:b.id});await again.refresh();await again.submit();assert.equal(again.data.submitError,'')
 const reserved=(await appointmentService.getBookings()).find(row=>row.status==='reserved');assert(reserved&&reserved.credential);assert.equal(reserved.cancelRemaining,2);scanCredential=reserved.credential
 await db.query("UPDATE fitness.sessions SET start_at=clock_timestamp()-interval '1 minute',end_at=clock_timestamp()+interval '1 hour',booking_deadline=clock_timestamp()-interval '2 minutes',cancel_until=clock_timestamp()-interval '2 minutes' WHERE id=$1",[b.id])
 await login('admin')
 let session=await adminService.getSession(b.id);session=await adminService.setSessionState(b.id,'closed',session.version)
 const checkin=page('admin/pages/checkin/checkin.ts');checkin.onLoad({sessionId:b.id});checkin.input({detail:{value:reserved.credential}});await checkin.lookup(true);assert.match(checkin.data.actionError,/未开放/);assert.equal((await adminService.findCredential(reserved.credential)).status,'reserved')
 await adminService.setSessionState(b.id,'open',session.version);await checkin.lookup(false);assert(checkin.data.booking.canCheckin);checkin.ask();assert(checkin.data.dialog);await checkin.confirm();assert.equal(checkin.data.actionError,'');assert.equal(checkin.data.booking.status,'checked_in')
 checkin.scan();for(let n=0;n<100&&checkin.data.busy;n++)await new Promise(r=>setTimeout(r,5));assert.equal(checkin.data.actionError,'');assert.equal(checkin.data.booking.status,'checked_in')
 assert.equal(Number((await db.query("SELECT count(*) AS n FROM fitness.booking_events WHERE booking_id=$1 AND action='checkin'",[reserved.id])).rows[0].n),1)
 const csv='学号,姓名,性别,年级,身高,体重,肺活量,50米跑,坐位体前屈,立定跳远,力量,耐力跑\n888800000001,本地闭环学生,男,1,172,62,3800,6.7,12,230,12,245'
 const preview=await adminService.previewImport(csv,{roundId:round.id,name:'本地闭环成绩',academicYear:'2026—2027',date:new Date(Date.now()-86400000).toISOString().slice(0,10)});assert.equal(preview.invalid,0)
 const batch=await adminService.confirmImport(preview.token);await adminService.setPublished(batch.id,true,batch.version)
 await login('student');const signed=page('pages/booking-detail/booking-detail.ts');signed.onLoad({id:reserved.id});await signed.refresh();assert.equal(signed.data.booking.status,'checked_in')
 const results=page('pages/results/results.ts');await results.refresh();assert.equal(results.data.error,'');assert.equal(typeof results.data.selected.totalScore,'number')
 const report=page('pages/result-detail/result-detail.ts');report.onLoad({id:results.data.selected.id});await report.refresh();assert.equal(report.data.error,'');assert.equal(report.data.report.items.find(i=>i.id==='sprint').score,100)
 const timeout=await appointmentService.createBooking({slotId:timeoutSession.id,requestId:randomUUID()})
 await db.query(`UPDATE fitness.sessions SET start_at=statement_timestamp()-interval '16 minutes',
  end_at=statement_timestamp()+interval '40 minutes',booking_deadline=statement_timestamp()-interval '17 minutes',
  cancel_until=statement_timestamp()-interval '17 minutes' WHERE id=$1`,[timeoutSession.id])
 await backend.runScheduled()
 const home=page('pages/index/index.ts');await home.refresh()
 const notice=home.data.messages.find(item=>item.title==='体测预约已超时取消')
 assert(notice);assert.equal(notice.readAt,null)
 home.openMessage({currentTarget:{dataset:{id:notice.id}}});assert.equal(navigation.pop(),'/pages/messages/messages?id='+notice.id)
 const messages=page('pages/messages/messages.ts');messages.onLoad({id:notice.id});await messages.refresh()
 assert(messages.data.detail.readAt)
 messages.openContext();assert.equal(navigation.pop(),'/pages/sessions/sessions')
 const expired=page('pages/booking-detail/booking-detail.ts');expired.onLoad({id:timeout.id});await expired.refresh()
 assert.equal(expired.data.booking.statusText,'超时取消')
 assert.equal(expired.data.statusHint,'')
 assert.equal(expired.data.booking.notice,'')
 assert.equal(expired.data.nextAction,'book')
 await assert.rejects(callCloud('admin','getOverview'),error=>error.code==='FORBIDDEN')
})
