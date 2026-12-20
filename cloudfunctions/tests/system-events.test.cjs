const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto')
const {PGlite}=require('@electric-sql/pglite'),{createBackend}=require('../dist/.build/cloudfunctions/backend'),{createAuthProvider}=require('./support/auth-provider.cjs')
const {archiveBatch}=require('../dist/.build/cloudfunctions/backend/archives')
const {transaction}=require('../dist/.build/cloudfunctions/backend/sql')
const password='System-events-test-123!'
function ok(r){assert.equal(r.success,true,JSON.stringify(r));return r.data}
function denied(r,code='FORBIDDEN'){assert.equal(r.success,false,JSON.stringify(r));assert.equal(r.error.code,code)}
async function fixture(t){
 const db=new PGlite();t.after(()=>db.close());await db.exec('CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE fitness_runtime;')
 const dir=path.resolve(__dirname,'../../database/migrations');for(const f of fs.readdirSync(dir).filter(f=>f.endsWith('.sql')).sort())await db.exec(fs.readFileSync(path.join(dir,f),'utf8'))
 let queue=Promise.resolve();const queries=[]
 const pool={async connect(){const before=queue;let release;queue=new Promise(r=>release=r);await before;return {query:async(sql,args)=>{queries.push(sql);const r=await db.query(sql,args);return {rows:r.rows,rowCount:r.affectedRows??r.rows.length}},release}}}
 const provider=createAuthProvider(),backend=createBackend(pool,{scope:'events-test',credentialKey:'ab'.repeat(32)},provider),people=[]
 for(let n=0;n<6;n++){const id=randomUUID();people.push(id);await db.query("INSERT INTO fitness.students(id,student_no,name,sex,college_year,college,class_name,major) VALUES($1,$2,$3,'male',1,$4,'一班','测试专业')",[id,'202600'+n,'学生'+n,n===5?'乙学院':'甲学院'])}
 await db.query("INSERT INTO fitness.colleges(id,name) VALUES($1,'甲学院'),($2,'乙学院') ON CONFLICT(name) DO NOTHING",[randomUUID(),randomUUID()])
 const api=(token,group,action,args=[])=>backend.dispatch(group,{action,args,accessToken:token})
 const account=async(name,role,person,college)=>{const id=randomUUID();await provider.ensureUser({uid:id,username:name,password});await db.query("INSERT INTO fitness.accounts(id,provider,provider_scope,subject,cloudbase_uid) VALUES($1,'cloudbase','events-test',$2,$3)",[id,name,id]);if(role)await db.query('INSERT INTO fitness.admin_roles(account_id,role) VALUES($1,$2)',[id,role]);if(person)await db.query("INSERT INTO fitness.student_bindings(id,account_id,student_id,verification_method) VALUES($1,$2,$3,'roster_provisioned')",[randomUUID(),id,person]);if(college)await db.query("INSERT INTO fitness.college_access(account_id,college,permissions) VALUES($1,$2,ARRAY['students.view','reports.view','reports.export'])",[id,college]);return {id,token:ok(await api(undefined,'auth','login',[name,password])).accessToken}}
 const system=await account('event-system','super_administrator'),school=await account('event-school','administrator'),a=await account('event-college-a','college_administrator',null,'甲学院'),b=await account('event-college-b','college_administrator',null,'乙学院'),student=await account('event-student',null,people[0]),other=await account('event-other',null,people[5])
 const round=randomUUID();await db.query("INSERT INTO fitness.test_rounds(id,name,academic_year_start) VALUES($1,'系统测试轮次',2026)",[round])
 const batch=async(day,published=true)=>{const id=randomUUID();await db.query("INSERT INTO fitness.result_batches(id,name,academic_year_start,test_date,published,published_at,published_by,created_by) VALUES($1,'测试体测批次',2026,$2,$3,$4,$5,$6)",[id,day,published,published?new Date():null,published?school.id:null,school.id]);return id}
 const report=async(batchId,person,score=70,source='import')=>{const id=randomUUID(),n=people.indexOf(person);await db.query("INSERT INTO fitness.fitness_reports(id,batch_id,student_id,student_no_snapshot,name_snapshot,sex_snapshot,college_year_snapshot,total_score,standard_score,bonus_score,grade,scoring_version,source) VALUES($1,$2,$3,$4,$5,'male',1,$6,$6,0,$7,'college-2014-v1',$8)",[id,batchId,person,'202600'+n,'学生'+n,score,score===null?null:score<60?'不及格':'及格',source]);await db.query("INSERT INTO fitness.report_items(report_id,item_code,unit,status,measured_value,score) VALUES($1,'sprint','s','measured',8,70)",[id]);return id}
 return {db,pool,queries,backend,api,system,school,a,b,student,other,people,round,batch,report}
}

test('D03 三类检测去重、排除免测和未发布、定向学校本院、分页与角色变化隔离',async t=>{
 const f=await fixture(t)
 for(const [day,score]of [['2026-09-01',80],['2026-10-01',70],['2026-11-01',50]])await f.report(await f.batch(day),f.people[0],score)
 const current=await f.batch('2026-11-02');await f.report(current,f.people[1],55);await f.report(current,f.people[2],30,'exempt');await f.report(current,f.people[3],null)
 await f.report(await f.batch('2026-12-01',false),f.people[4],10)
 for(const id of f.people.slice(0,5))await f.db.query("INSERT INTO fitness.exempt_applications(id,student_id,round_id,academic_year_start,reason_code,reason_text) VALUES($1,$2,$3,2026,'injury','不应出现在预警消息中的诊断内容')",[randomUUID(),id,f.round])
 await f.backend.runScheduled();await f.backend.runScheduled()
 const query={page:1,pageSize:2},rows=ok(await f.api(f.school.token,'admin','getHealthAlertPage',[query]))
 assert.equal(rows.total,4);assert.equal(rows.items.length,2)
 const inbox=token=>f.api(token,'auth','getMessagePage',[{page:1,pageSize:20}]).then(ok)
 assert.equal((await inbox(f.school.token)).total,4);assert.equal((await inbox(f.a.token)).total,4);assert.equal((await inbox(f.b.token)).total,0);assert.equal((await inbox(f.student.token)).total,0)
 assert(!(await inbox(f.a.token)).items.some(n=>n.body.includes('诊断内容')))
 const notice=(await inbox(f.a.token)).items[0];ok(await f.api(f.a.token,'auth','getMessage',[notice.id]));assert.equal((await inbox(f.a.token)).unread,3)
 denied(await f.api(f.b.token,'auth','getMessage',[notice.id]),'NOT_FOUND')
 denied(await f.api(f.a.token,'admin','getHealthAlertPage',[{...query,college:'乙学院'}]))
 denied(await f.api(f.system.token,'admin','getHealthAlertPage',[query]))
 await f.db.query("UPDATE fitness.college_access SET permissions='{}' WHERE account_id=$1",[f.a.id]);assert.equal((await inbox(f.a.token)).total,1);assert.equal(ok(await f.api(f.a.token,'admin','getHealthAlertPage',[query])).total,1)
 await f.db.query("UPDATE fitness.college_access SET college='乙学院' WHERE account_id=$1",[f.a.id]);assert.equal((await inbox(f.a.token)).total,0)
 assert(f.queries.some(sql=>sql.includes('health_alerts')&&sql.includes('LIMIT')))
})

test('D04 未来预约窗口、范围、规则停用与设置权限、事件回滚及真实送达',async t=>{
 const f=await fixture(t),day=new Date(Date.now()+48*3600000).toISOString().slice(0,10)
 const college=(await f.db.query("SELECT id FROM fitness.colleges WHERE name='甲学院'")).rows[0].id
 const s=ok(await f.api(f.school.token,'admin','saveSession',[{roundId:f.round,title:'未来开放预约',location:'体育馆',campus:'海棠校区',date:day,startTime:'09:00',endTime:'10:00',capacity:30,state:'open',bookingDeadline:day+'T08:00',bookingOpenAt:day+'T00:00',collegeIds:[college],collegeYears:[1]}]))
 assert.equal((await f.db.query('SELECT count(*) AS n FROM fitness.automation_events')).rows[0].n,0)
 await f.db.query("UPDATE fitness.sessions SET booking_open_at=clock_timestamp()-interval '1 minute' WHERE id=$1",[s.id]);await f.backend.runScheduled();await f.backend.runScheduled()
 let messages=ok(await f.api(f.student.token,'auth','getMessagePage',[{page:1,pageSize:20}]))
 assert.equal(messages.total,1);assert.equal(messages.items[0].category,'booking');assert.equal(ok(await f.api(f.other.token,'auth','getMessagePage',[{page:1,pageSize:20}])).total,0)
 denied(await f.api(f.school.token,'admin','getAutomationSettings'))
 const settings=ok(await f.api(f.system.token,'admin','getAutomationSettings'));settings.rules.booking=false;ok(await f.api(f.system.token,'admin','saveAutomationSettings',[settings]));denied(await f.api(f.system.token,'admin','saveAutomationSettings',[settings]),'VERSION_CONFLICT')
 const input={actorId:f.school.id,key:'rolled-back-event',kind:'results',title:'事务通知',body:'不可提交的通知',recipientSql:'SELECT id FROM fitness.accounts WHERE id=$1',values:[f.student.id]}
 const {emitSystemNotice}=require('../dist/.build/cloudfunctions/backend/system-events')
 await assert.rejects(transaction(f.pool,async c=>{await emitSystemNotice(c,input);throw Error('abort')}))
 assert.equal((await f.db.query("SELECT count(*) AS n FROM fitness.automation_events WHERE event_key='rolled-back-event'")).rows[0].n,0)
 await transaction(f.pool,c=>emitSystemNotice(c,{...input,key:'disabled-booking',kind:'booking'}))
 assert.equal((await f.db.query("SELECT status FROM fitness.automation_events WHERE event_key='disabled-booking'")).rows[0].status,'disabled')
 assert.equal(ok(await f.api(f.student.token,'auth','getMessagePage',[{page:1,pageSize:20}])).total,messages.total)
 const eventPage=ok(await f.api(f.system.token,'admin','getAutomationEventPage',[{page:1,pageSize:1}]))
 assert.equal(eventPage.items.length,1);assert(eventPage.total>=2);assert(!JSON.stringify(eventPage).includes('事务通知'))
})

test('D05 学年归档不可覆盖、保存原始值及组织快照、历史版本分页、撤回与跨院隔离',async t=>{
 const f=await fixture(t),batch=await f.batch('2026-11-01'),report=await f.report(batch,f.people[0],70)
 const q={page:1,pageSize:1,year:'2026—2027'}
 const first=ok(await f.api(f.school.token,'admin','archiveAcademicYear',[{year:'2026—2027'}]));assert.equal(first.releases,1)
 assert.equal(ok(await f.api(f.school.token,'admin','archiveAcademicYear',[{year:'2026—2027'}])).releases,0)
 const page=ok(await f.api(f.a.token,'admin','getArchivePage',[q]));assert.equal(page.total,1);assert.equal(page.items[0].payload,undefined)
 const id=page.items[0].id,detail=ok(await f.api(f.student.token,'fitness','getArchiveDetail',[{id}]))
 assert.equal(detail.payload.items[0].measured_value,8);assert.equal(detail.college,'甲学院')
 denied(await f.api(f.other.token,'fitness','getArchiveDetail',[{id}]),'NOT_FOUND');denied(await f.api(f.b.token,'admin','getArchiveDetail',[{id}]),'NOT_FOUND')
 denied(await f.api(f.a.token,'admin','archiveAcademicYear',[{year:'2026—2027'}]));denied(await f.api(f.system.token,'admin','getArchivePage',[q]))
 await f.db.query("UPDATE fitness.students SET class_name='新班级' WHERE id=$1",[f.people[0]])
 await f.db.query('UPDATE fitness.report_items SET measured_value=7 WHERE report_id=$1',[report]);await f.db.query('UPDATE fitness.fitness_reports SET version=version+1,total_score=75,standard_score=75 WHERE id=$1',[report]);await f.db.query('UPDATE fitness.result_batches SET version=version+1 WHERE id=$1',[batch])
 await transaction(f.pool,c=>archiveBatch(c,batch,f.school.id))
 assert.equal(ok(await f.api(f.student.token,'fitness','getArchiveDetail',[{id}])).payload.items[0].measured_value,8)
 assert.equal(ok(await f.api(f.student.token,'fitness','getArchiveDetail',[{id}])).class_name,'一班')
 const versions=ok(await f.api(f.a.token,'admin','getArchiveVersionPage',[{...q,reportId:report}]));assert.equal(versions.total,2);assert.equal(versions.items.length,1)
 await f.db.query('UPDATE fitness.result_batches SET published=false,published_at=NULL,published_by=NULL WHERE id=$1',[batch])
 assert.equal(ok(await f.api(f.student.token,'fitness','getArchivePage',[q])).total,0);denied(await f.api(f.student.token,'fitness','getArchiveDetail',[{id}]),'NOT_FOUND')
 assert.equal(ok(await f.api(f.a.token,'admin','getArchivePage',[q])).total,0)
 assert.equal(ok(await f.api(f.a.token,'admin','exportArchivePage',[q])).total,0)
 assert.equal(ok(await f.api(f.a.token,'admin','getArchiveVersionPage',[{...q,reportId:report}])).total,0)
 denied(await f.api(f.a.token,'admin','getArchiveDetail',[{id}]),'NOT_FOUND')
 denied(await f.api(f.a.token,'admin','getArchiveChangePage',[{reportId:report,page:1,pageSize:20}]),'NOT_FOUND')
 assert.equal(ok(await f.api(f.school.token,'admin','getArchivePage',[q])).total,1)
 await assert.rejects(f.db.query("UPDATE fitness.archive_records SET grade='优秀' WHERE id=$1",[id]),/ARCHIVE_IMMUTABLE/)
 await f.db.exec('SET ROLE fitness_runtime');await assert.rejects(f.db.query("UPDATE fitness.archive_records SET grade='优秀' WHERE id=$1",[id]),/permission denied/);await f.db.exec('RESET ROLE;SET ROLE authenticated');await assert.rejects(f.db.query('SELECT * FROM fitness.archive_records'),/permission denied/)
})
