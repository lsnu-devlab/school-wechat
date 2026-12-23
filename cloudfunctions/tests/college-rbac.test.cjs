const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto')
const {PGlite}=require('@electric-sql/pglite')
const {createBackend}=require('../dist/.build/cloudfunctions/backend')
const {createAuthProvider}=require('./support/auth-provider.cjs')
const password='Rbac-test-password-123!'
function ok(result){assert.equal(result.success,true,JSON.stringify(result));return result.data}
function denied(result,code='FORBIDDEN'){assert.equal(result.success,false,JSON.stringify(result));assert.equal(result.error.code,code)}
async function fixture(t){
  const db=new PGlite();t.after(()=>db.close())
  await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE fitness_runtime;')
  const directory=path.resolve(__dirname,'../../database/migrations')
  for(const name of fs.readdirSync(directory).filter(f=>f.endsWith('.sql')).sort())await db.exec(fs.readFileSync(path.join(directory,name),'utf8'))
  let queue=Promise.resolve()
  const pool={async connect(){const previous=queue;let release;queue=new Promise(r=>release=r);await previous;return {query:async(sql,args)=>{const r=await db.query(sql,args);return {rows:r.rows,rowCount:r.affectedRows??r.rows.length}},release}}}
  const provider=createAuthProvider(),backend=createBackend(pool,{scope:'rbac-test',credentialKey:'ab'.repeat(32)},provider)
  const schoolId=randomUUID()
  await provider.ensureUser({uid:schoolId,username:'school-admin',password})
  await db.query("INSERT INTO fitness.accounts(id,provider,provider_scope,subject,cloudbase_uid) VALUES($1,'cloudbase','rbac-test','school-admin',$2)",[schoolId,schoolId])
  await db.query("INSERT INTO fitness.admin_roles(account_id,role) VALUES($1,'administrator')",[schoolId])
  const systemId=randomUUID()
  await provider.ensureUser({uid:systemId,username:'system-admin',password})
  await db.query("INSERT INTO fitness.accounts(id,provider,provider_scope,subject,cloudbase_uid) VALUES($1,'cloudbase','rbac-test','system-admin',$2)",[systemId,systemId])
  await db.query("INSERT INTO fitness.admin_roles(account_id,role) VALUES($1,'super_administrator')",[systemId])
  const students=[]
  for(let i=0;i<4;i++){
    const id=randomUUID();students.push(id)
    await db.query("INSERT INTO fitness.students(id,student_no,name,sex,college_year,college,class_name) VALUES($1,$2,$3,'male',1,$4,'一班')",[id,'202600'+i,'学生'+i,i<3?'甲学院':'乙学院'])
  }
  const api=(token,group,action,args=[])=>backend.dispatch(group,{action,args,accessToken:token})
  const school=ok(await api(undefined,'auth','login',['school-admin',password])).accessToken
  const system=ok(await api(undefined,'auth','login',['system-admin',password])).accessToken
  async function provision(username,extra){return ok(await api(system,'auth','provisionAccount',[{username,password,...extra}]))}
  const a=await provision('college-a',{role:'college_administrator',college:'甲学院',permissions:['students.view','reports.view']})
  const b=await provision('college-b',{role:'college_administrator',college:'乙学院',permissions:['students.view','reports.view','reports.export']})
  const tokenA=ok(await api(undefined,'auth','login',['college-a',password])).accessToken
  const tokenB=ok(await api(undefined,'auth','login',['college-b',password])).accessToken
  const batch=randomUUID(),hidden=randomUUID()
  for(const [id,published] of [[batch,true],[hidden,false]])await db.query('INSERT INTO fitness.result_batches(id,name,academic_year_start,test_date,published,published_at,published_by,created_by) VALUES($1,$2,2026,current_date,$3,$4,$5,$6)',[id,published?'公开批次':'未发布批次',published,published?new Date():null,published?schoolId:null,schoolId])
  for(const [i,id] of students.entries()){
    const rid=randomUUID()
    await db.query("INSERT INTO fitness.fitness_reports(id,batch_id,student_id,student_no_snapshot,name_snapshot,sex_snapshot,college_year_snapshot,scoring_version,standard_score,bonus_score,total_score,grade) VALUES($1,$2,$3,$4,$5,'male',1,'college-2014-v1',$6,0,$6,$7)",[rid,batch,id,'202600'+i,'学生'+i,i===0?50:70,i===0?'不及格':'及格'])
    await db.query("INSERT INTO fitness.report_items(report_id,item_code,unit,measured_value,status,score) VALUES($1,'sprint','s',8,'measured',70)",[rid])
  }
  await db.query("INSERT INTO fitness.fitness_reports(id,batch_id,student_id,student_no_snapshot,name_snapshot,scoring_version) VALUES($1,$2,$3,'2026000','学生0','college-2014-v1')",[randomUUID(),hidden,students[0]])
  const version=async id=>Number((await db.query('SELECT version FROM fitness.accounts WHERE id=$1',[id])).rows[0].version)
  const grant=async(id,extra)=>api(system,'auth','setAccountAccess',[{accountId:id,version:await version(id),role:'college_administrator',college:'甲学院',permissions:[],...extra}])
  const impersonate=(impersonationId,action,args)=>backend.dispatch('admin',{action,args,accessToken:system,impersonationId})
  return {db,api,school,schoolId,system,systemId,a,b,tokenA,tokenB,batch,students,version,grant,provision,impersonate}
}

test('系统、学校、学院功能分离，账号与模型配置仅系统可用，越权日志分页并脱敏',async t=>{
 const f=await fixture(t),q={page:1,pageSize:2}
 assert.equal(ok(await f.api(f.system,'auth','getSession')).access.level,'system')
 assert.equal(ok(await f.api(f.school,'auth','getSession')).access.level,'school')
 for(const token of [f.school,f.tokenA]){
  for(const action of ['getAccounts','getAccountStudentPage','getAccessLogPage','provisionAccount','setAccountAccess','resetPassword','linkAccount','setAccountDisabled'])denied(await f.api(token,'auth',action,[q]))
  for(const action of ['getAiSettings','saveAiSettings','testModelConnection'])denied(await f.api(token,'admin',action,[{}]))
 }
 assert.equal(ok(await f.api(f.system,'auth','getAccountStudentPage',[q])).items.length,2)
 const settings=ok(await f.api(f.system,'admin','getAiSettings'))
 const saved=ok(await f.api(f.system,'admin','saveAiSettings',[settings]))
 assert.equal(saved.version,settings.version+1)
 assert.equal(typeof ok(await f.api(f.system,'admin','testModelConnection',[{...saved,provider:'ollama',endpoint:'http://127.0.0.1:59999',model:'test-model'}])).ok,'boolean')
 for(const [group,action] of [['admin','getStudentPage'],['admin','getOverview'],['admin','getExemptionPage'],['auth','getNotificationPage'],['auth','getFeedbackPage']])denied(await f.api(f.system,group,action,[q]))
 denied(await f.api(f.tokenA,'admin','getStudentPage',[{...q,college:'乙学院'}]))
 const logs=ok(await f.api(f.system,'auth','getAccessLogPage',[{...q,result:'failure',search:'college-a'}]))
 assert(logs.total>2);assert.equal(logs.items.length,2)
 assert(logs.items.every(r=>r.actor_name==='college-a'&&r.error_code==='FORBIDDEN'))
 const next=ok(await f.api(f.system,'auth','getAccessLogPage',[{...q,page:2,result:'failure',search:'college-a'}]))
 assert(next.items.every(r=>!logs.items.some(a=>a.id===r.id)))
 const json=JSON.stringify(logs)
 assert(!json.includes(password));assert(!json.includes(f.tokenA));assert(!json.includes('student_no'))
 await f.db.exec('SET ROLE authenticated')
 await assert.rejects(f.db.query('SELECT * FROM fitness.access_logs'),/permission denied/)
})
test('学院数据范围覆盖分页、搜索、统计、单项与导出；校级和学生原有入口保留',async t=>{
  const f=await fixture(t),q={page:1,pageSize:2}
  const a=ok(await f.api(f.tokenA,'admin','getStudentPage',[q]))
  assert.equal(a.total,3);assert.equal(a.items.length,2);assert.deepEqual(a.colleges,['甲学院'])
  assert(a.items.every(r=>r.college==='甲学院'))
  assert.equal(ok(await f.api(f.tokenA,'admin','getStudentPage',[{...q,page:2}])).items.length,1)
  assert.equal(ok(await f.api(f.tokenA,'admin','getStudentPage',[{...q,search:'2026003'}])).total,0)
  denied(await f.api(f.tokenA,'admin','getStudentPage',[{...q,college:'乙学院'}]))
  const reports=ok(await f.api(f.tokenB,'admin','getCollegeReportPage',[q]))
  assert.equal(reports.total,1);assert.equal(reports.items[0].student.college,'乙学院');assert.equal(reports.items[0].report.items.length,1)
  assert.equal(ok(await f.api(f.tokenA,'admin','getCollegeReportPage',[q])).total,3,'未发布记录不可见')
  assert.deepEqual(ok(await f.api(f.tokenA,'admin','getCollegeOverview')),{college:'甲学院',students:3,reports:3,failed:1})
  denied(await f.api(f.tokenA,'admin','exportCollegeReportPage',[q]))
  const exported=ok(await f.api(f.tokenB,'admin','exportCollegeReportPage',[q]))
  assert.equal(exported.total,1);assert(exported.items.every(r=>r.student.college==='乙学院'))
  const school=ok(await f.api(f.school,'admin','getStudentPage',[q]));assert.equal(school.total,4);assert.equal(school.colleges.length,2)
  const accounts=ok(await f.api(f.system,'auth','getAccounts',[{page:1,pageSize:20}]))
  assert.equal(accounts.items.find(r=>r.id===f.a.id).access.college,'甲学院')
  const student=await f.provision('student-zero',{studentId:f.students[0]})
  const token=ok(await f.api(undefined,'auth','login',['student-zero',password])).accessToken
  assert.equal(ok(await f.api(token,'fitness','getReports')).length,1)
  denied(await f.api(token,'admin','getCollegeReportPage',[q]))
  assert(student.id)
  assert((await f.db.query("SELECT 1 FROM fitness.admin_events WHERE actor_id=$1 AND action='college_reports_export'",[f.b.id])).rows.length)
})
test('学院直接调用校级接口、签到接口、学生入口和授权接口均拒绝并记录越权',async t=>{
  const f=await fixture(t)
  const calls=[['admin','getOverview'],['admin','getStudents'],['admin','getResultBatch',[f.batch]],['admin','getResultBatchPage'],['admin','getResultBatches'],['admin','getReportRevisions',[randomUUID()]],['admin','importStudents',['']],['admin','updateStudents'],['admin','saveSession'],['admin','setPublished'],['admin','reviseReport'],['admin','previewImport'],['admin','confirmImport'],['admin','getSessionOptionPage'],['admin','getWorkbenchPage'],['checkin','getSessions'],['checkin','getBookingPage'],['auth','getAccounts'],['auth','setAccountAccess'],['auth','provisionAccount'],['auth','setAccountDisabled'],['auth','resetPassword'],['auth','linkAccount'],['auth','startImpersonation'],['fitness','getReports'],['appointment','getSlots']]
  for(const [group,action,args=[]] of calls)denied(await f.api(f.tokenA,group,action,args))
  assert.equal(Number((await f.db.query("SELECT count(*) AS n FROM fitness.admin_events WHERE actor_id=$1 AND action LIKE 'access_denied:%'",[f.a.id])).rows[0].n),calls.length)
  // 超管代入也必须使用目标学院的权限，不能继承超管的全校范围。
  const view=ok(await f.api(f.system,'auth','startImpersonation',[f.a.id]))
  // 使用现有派发实例发送代入信封。
  const invoke=(action,args=[])=>f.impersonate(view.id,action,args)
  assert.equal(ok(await invoke('getCollegeReportPage',[{page:1,pageSize:20}])).total,3)
  denied(await invoke('getResultBatch',[f.batch]))
  denied(await invoke('exportCollegeReportPage',[{page:1,pageSize:20}]))
})
test('撤销、换学院与停用立即作用于旧令牌，授权校验版本且缺失范围时关闭访问',async t=>{
  const f=await fixture(t),q={page:1,pageSize:20},oldVersion=await f.version(f.a.id)
  ok(await f.grant(f.a.id,{permissions:[]}))
  denied(await f.api(f.tokenA,'admin','getStudentPage',[q]));denied(await f.api(f.tokenA,'admin','getCollegeReportPage',[q]))
  assert.deepEqual(ok(await f.api(f.tokenA,'admin','getCollegeOverview')),{college:'甲学院',students:null,reports:null,failed:null})
  assert.deepEqual(ok(await f.api(f.tokenA,'auth','getSession')).access.permissions,[])
  denied(await f.api(f.system,'auth','setAccountAccess',[{accountId:f.a.id,version:oldVersion,role:'college_administrator',college:'乙学院',permissions:[]}]),'VERSION_CONFLICT')
  ok(await f.grant(f.a.id,{college:'乙学院',permissions:['reports.view','reports.export']}))
  assert.equal(ok(await f.api(f.tokenA,'admin','exportCollegeReportPage',[q])).total,1)
  assert.equal(ok(await f.api(f.tokenA,'auth','getSession')).access.college,'乙学院')
  denied(await f.grant(f.a.id,{permissions:['reports.export']}),'INVALID_ARGUMENT')
  denied(await f.grant(f.a.id,{college:'不存在的学院'}),'INVALID_ARGUMENT')
  denied(await f.grant(f.a.id,{permissions:['accounts.manage']}),'INVALID_ARGUMENT')
  denied(await f.grant(f.systemId,{}),'CONFLICT')
  denied(await f.grant(f.a.id,{role:'super_administrator'}),'INVALID_ARGUMENT')
  await f.db.query('DELETE FROM fitness.college_access WHERE account_id=$1',[f.a.id])
  denied(await f.api(f.tokenA,'admin','getCollegeReportPage',[q]));denied(await f.api(f.tokenA,'admin','getCollegeOverview'))
  ok(await f.api(f.system,'auth','setAccountDisabled',[f.a.id,true,await f.version(f.a.id)]))
  denied(await f.api(f.tokenA,'auth','getSession'))
  await f.db.exec('SET ROLE fitness_runtime')
  assert.equal((await f.db.query('SELECT count(*) AS n FROM fitness.college_access')).rows[0].n,1)
  await f.db.exec('RESET ROLE; SET ROLE authenticated')
  await assert.rejects(f.db.query('SELECT * FROM fitness.college_access'),/permission denied/)
})

test('系统管理员可切换普通管理角色，角色收回后旧令牌失去全校权限；授权审计失败整笔回滚',async t=>{
  const f=await fixture(t),q={page:1,pageSize:20}
  ok(await f.grant(f.a.id,{role:'administrator',college:undefined,permissions:[]}))
  assert.equal(ok(await f.api(f.tokenA,'auth','getSession')).access.level,'school')
  assert.equal(ok(await f.api(f.tokenA,'admin','getStudentPage',[q])).total,4)
  assert.equal((await f.db.query('SELECT 1 FROM fitness.college_access WHERE account_id=$1',[f.a.id])).rows.length,0)
  ok(await f.grant(f.a.id,{role:'checkin_staff',college:undefined,permissions:[]}))
  assert.equal(ok(await f.api(f.tokenA,'auth','getSession')).access.level,'staff')
  denied(await f.api(f.tokenA,'admin','getStudentPage',[q]))
  denied(await f.api(f.tokenA,'auth','setAccountAccess',[{accountId:f.a.id,version:await f.version(f.a.id),role:'administrator'}]))
  const version=await f.version(f.a.id)
  await f.db.exec("CREATE FUNCTION fitness.reject_grant_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='set_account_access' THEN RAISE EXCEPTION 'test-audit-unavailable'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_grant_audit BEFORE INSERT ON fitness.admin_events FOR EACH ROW EXECUTE FUNCTION fitness.reject_grant_audit();")
  denied(await f.grant(f.a.id,{permissions:['reports.view']}),'INTERNAL_ERROR')
  assert.equal(await f.version(f.a.id),version)
  assert.equal(ok(await f.api(f.tokenA,'auth','getSession')).access.level,'staff')
  assert.equal((await f.db.query('SELECT 1 FROM fitness.college_access WHERE account_id=$1',[f.a.id])).rows.length,0)
})

test('学校与学院班级按权限分页，学生按班级筛选且拒绝跨院参数',async t=>{
 const f=await fixture(t),q={page:1,pageSize:1}
 await f.db.query("UPDATE fitness.students SET class_name='二班' WHERE id=$1",[f.students[2]])
 const school=ok(await f.api(f.school,'admin','getStudentClassPage',[q]));assert.equal(school.total,3);assert.equal(school.items.length,1)
 const college=ok(await f.api(f.tokenA,'admin','getStudentClassPage',[q]));assert.equal(college.total,2);assert(college.items.every(r=>r.college==='甲学院'))
 assert.equal(ok(await f.api(f.tokenA,'admin','getStudentClassPage',[{...q,page:2}])).items.length,1)
 assert.equal(ok(await f.api(f.tokenA,'admin','getStudentClassPage',[{...q,search:'二班'}])).total,1)
 denied(await f.api(f.tokenA,'admin','getStudentClassPage',[{...q,college:'乙学院'}]))
 const students=ok(await f.api(f.tokenA,'admin','getStudentPage',[{...q,className:'二班'}]));assert.equal(students.total,1);assert.equal(students.items[0].id,f.students[2])
 assert.equal(ok(await f.api(f.school,'admin','getStudentPage',[{...q,college:'甲学院',className:'一班'}])).total,2)
 assert.equal(ok(await f.api(f.tokenB,'admin','getStudentPage',[{...q,className:'二班'}])).total,0)
 await f.grant(f.a.id,{permissions:[]})
 denied(await f.api(f.tokenA,'admin','getStudentClassPage',[q]))
})


test('学院班级列表SQL分页及成绩精确筛选不跨学院',async t=>{
 const f=await fixture(t),q={page:1,pageSize:1}
 await f.db.query("UPDATE fitness.students SET class_name='二班' WHERE id=$1",[f.students[1]])
 const first=ok(await f.api(f.tokenA,'admin','getCollegeClassPage',[q]))
 assert.equal(first.total,2);assert.equal(first.items.length,1)
 assert.equal(ok(await f.api(f.tokenA,'admin','getCollegeClassPage',[{...q,page:2}])).items.length,1)
 assert.equal(ok(await f.api(f.tokenB,'admin','getCollegeClassPage',[q])).total,1)
 denied(await f.api(f.tokenA,'admin','getCollegeClassPage',[{...q,college:'乙学院'}]))
 const filtered=ok(await f.api(f.tokenA,'admin','getCollegeReportPage',[{...q,className:'二班'}]))
 assert.equal(filtered.total,1);assert.equal(filtered.items[0].student.id,f.students[1])
 assert.equal(ok(await f.api(f.tokenA,'admin','getCollegeReportPage',[{...q,className:'不存在'}])).total,0)
 const current=(await f.db.query('SELECT id FROM fitness.fitness_reports WHERE student_id=$1 AND batch_id=$2',[f.students[0],f.batch])).rows[0].id
 await f.provision('comparison-student',{studentId:f.students[0]})
 const token=ok(await f.api(undefined,'auth','login',['comparison-student',password])).accessToken
 const comparison=ok(await f.api(token,'fitness','getMyComparison',[current,'class',1]))
 assert.equal(comparison.mine,50);assert.equal(comparison.historyTotal,1);assert.equal(comparison.average,null)
 denied(await f.api(f.tokenA,'fitness','getMyComparison',[current,'class',1]))

 await f.grant(f.a.id,{permissions:['students.view']})
 denied(await f.api(f.tokenA,'admin','getCollegeClassPage',[q]))
})

test('学生成绩区间排序、差异、单条详情和导出遵守学校学院范围',async t=>{
 const f=await fixture(t),q={page:1,pageSize:1}
 const all=ok(await f.api(f.tokenA,'admin','getStudentScorePage',[q]));assert.equal(all.total,3);assert.equal(all.items.length,1)
 assert.equal(ok(await f.api(f.school,'admin','getStudentScorePage',[q])).total,5)
 denied(await f.api(f.tokenA,'admin','getStudentScorePage',[{...q,college:'乙学院'}]))
 denied(await f.api(f.tokenA,'admin','getStudentScorePage',[{...q,published:'false'}]))
 const low=ok(await f.api(f.tokenA,'admin','getStudentScorePage',[{...q,minScore:0,maxScore:59,sort:'total',direction:'asc'}]));assert.equal(low.total,1);assert.equal(low.items[0].report.totalScore,50)
 assert.equal(ok(await f.api(f.tokenA,'admin','getStudentScorePage',[{...q,minScore:60,maxScore:70}])).total,2)
 assert.equal(ok(await f.api(f.tokenA,'admin','getStudentScorePage',[{...q,itemCode:'sprint',minItemScore:70,maxItemScore:70}])).total,3)
 assert.equal(ok(await f.api(f.tokenA,'admin','getStudentScorePage',[{...q,className:'不存在'}])).total,0)
 denied(await f.api(f.school,'admin','getStudentScorePage',[{...q,minScore:80,maxScore:50}]),'INVALID_ARGUMENT')
 denied(await f.api(f.school,'admin','getStudentScorePage',[{...q,sort:'total;drop table'}]),'INVALID_ARGUMENT')
 denied(await f.api(f.school,'admin','getStudentScorePage',[{...q,minItemScore:0}]),'INVALID_ARGUMENT')
 const detail=ok(await f.api(f.tokenA,'admin','getStudentScoreDetail',[{...q,id:low.items[0].report.id}]));assert.equal(detail.batch.records.length,1);assert.equal(detail.row.student.college,'甲学院')
 denied(await f.api(f.tokenB,'admin','getStudentScoreDetail',[{...q,id:detail.row.report.id}]),'NOT_FOUND')
 denied(await f.api(f.tokenA,'admin','exportStudentScorePage',[q]))
 assert.equal(ok(await f.api(f.tokenB,'admin','exportStudentScorePage',[q])).total,1)
 await f.db.query("INSERT INTO fitness.report_items(report_id,item_code,unit,measured_value,status,score) VALUES($1,'jump','cm',200,'measured',30)",[detail.row.report.id])
 const spread=ok(await f.api(f.tokenA,'admin','getStudentScorePage',[{...q,flag:'spread',difference:40}]));assert.equal(spread.total,1);assert.equal(spread.items[0].spread,40)
 const old=randomUUID();await f.db.query("INSERT INTO fitness.result_batches(id,name,academic_year_start,test_date,published,published_at,published_by,created_by) VALUES($1,'往年成绩',2025,current_date-365,true,clock_timestamp(),$2,$2)",[old,f.schoolId])
 await f.db.query("INSERT INTO fitness.fitness_reports(id,batch_id,student_id,student_no_snapshot,name_snapshot,sex_snapshot,college_year_snapshot,scoring_version,standard_score,bonus_score,total_score,grade) VALUES($1,$2,$3,'2026000','学生0','male',1,'college-2014-v1',60,0,60,'及格')",[randomUUID(),old,f.students[0]])
 const declined=ok(await f.api(f.tokenA,'admin','getStudentScorePage',[{...q,flag:'declined',difference:10}]));assert.equal(declined.total,1);assert.equal(declined.items[0].delta,-10)
 assert.equal(ok(await f.api(f.tokenA,'admin','getStudentScorePage',[{...q,flag:'improved',difference:10}])).total,0)
 assert.equal(ok(await f.api(f.tokenA,'admin','getStudentScoreBatchPage',[q])).total,2)
 denied(await f.api(f.tokenA,'admin','getStudentScoreClassPage',[{...q,college:'乙学院'}]))
 const second=ok(await f.api(f.tokenA,'admin','getStudentScorePage',[{...q,page:2}]))
 assert.notEqual(second.items[0].report.id,ok(await f.api(f.tokenA,'admin','getStudentScorePage',[q])).items[0].report.id)
 await f.db.query("UPDATE fitness.fitness_reports SET college_year_snapshot=3 WHERE batch_id=$1",[old])
 assert.equal(ok(await f.api(f.tokenA,'admin','getStudentScorePage',[{...q,flag:'change',difference:10}])).total,0)
 await f.db.query('UPDATE fitness.fitness_reports SET standard_score=0,total_score=0 WHERE id=$1',[detail.row.report.id])
 assert.equal(ok(await f.api(f.tokenA,'admin','getStudentScorePage',[{...q,minScore:0,maxScore:0}])).total,1)
 await f.grant(f.a.id,{permissions:['reports.view']})
 assert.equal(ok(await f.api(f.tokenA,'admin','getStudentScoreClassPage',[q])).total,1)
 denied(await f.api(f.tokenA,'admin','getStudentClassPage',[q]))
})

test('学院统计按专业班级隔离且按权限导出，专业筛选保持原始数据范围',async t=>{
 const f=await fixture(t)
 await f.db.query("UPDATE fitness.students SET major='专业甲' WHERE id=ANY($1::uuid[])",[f.students.slice(0,2)])
 await f.db.query("UPDATE fitness.students SET major='专业乙' WHERE id=$1",[f.students[2]])
 const a=ok(await f.api(f.tokenA,'admin','getStatistics',[{group:'major',page:1,pageSize:1}]))
 assert.equal(a.summary.count,3);assert.equal(a.groupTotal,2);assert.equal(a.groups.length,1)
 assert.equal(ok(await f.api(f.tokenA,'admin','getStatistics',[{major:'专业甲'}])).summary.count,2)
 denied(await f.api(f.tokenA,'admin','getStatistics',[{college:'乙学院'}]))
 denied(await f.api(f.tokenA,'admin','exportStatistics',[{}]))
 assert.equal(ok(await f.api(f.tokenB,'admin','exportStatistics',[{}])).summary.count,1)
 const rows=ok(await f.api(f.tokenA,'admin','getStudentScorePage',[{page:1,pageSize:20,major:'专业乙'}]))
 assert.equal(rows.total,1);assert.equal(rows.items[0].student.major,'专业乙')
})

test('专业支持新旧名单导入与批量登记，修改仅返回选中的学生',async t=>{
 const f=await fixture(t)
 const original='学号,姓名,性别,年级,学院,班级,校区\n20269901,测试甲,男,1,甲学院,一班,海棠校区'
 assert.equal(ok(await f.api(f.school,'admin','importStudents',[original])),1)
 const modern='学号,姓名,性别,年级,学院,班级,专业,校区\n20269902,测试乙,女,2,甲学院,二班,登记专业,海棠校区'
 assert.equal(ok(await f.api(f.school,'admin','importStudents',[modern])),1)
 const page=ok(await f.api(f.school,'admin','getStudentPage',[{page:1,pageSize:20,search:'202699'}]))
 assert.equal(page.items.find(s=>s.studentNo==='20269901').major,'')
 const person=page.items.find(s=>s.studentNo==='20269902');assert.equal(person.major,'登记专业')
 const changed=ok(await f.api(f.school,'admin','updateStudents',[[person.id],{college:'甲学院',className:'二班',major:'新专业'}]))
 assert.equal(changed.length,1);assert.equal(changed[0].major,'新专业')
 assert.equal(ok(await f.api(f.school,'admin','updateStudents',[[person.id],{college:'甲学院',className:'二班',major:''}]))[0].major,'新专业')
 denied(await f.api(f.tokenA,'admin','updateStudents',[[person.id],{college:'甲学院',className:'二班',major:'越权'}]))
})
test('项目名额与签到统计接口校验角色，正式后端不返回模拟数据',async t=>{
 const f=await fixture(t),q={page:1,pageSize:20}
 const school=ok(await f.api(f.school,'admin','getProjectUsage',[q]))
 assert.equal(school.available,false)
 assert.equal(school.total,0);assert.deepEqual(school.rows,[])
 assert.deepEqual(school.summary,{quota:0,occupied:0,checkedIn:0,checkInRate:null})
 assert.deepEqual(school.filters,{dates:[],projects:[]})
 const college=ok(await f.api(f.tokenA,'admin','getProjectUsage',[q]))
 assert.equal(college.available,false)
 denied(await f.api(f.school,'admin','getProjectUsage',[{page:0,pageSize:20}]),'INVALID_ARGUMENT')
 const student=await f.provision('student-usage',{studentId:f.students[0]})
 const studentToken=ok(await f.api(undefined,'auth','login',['student-usage',password])).accessToken
 denied(await f.api(studentToken,'admin','getProjectUsage',[q]))
 await f.grant(f.a.id,{permissions:[]})
 denied(await f.api(f.tokenA,'admin','getProjectUsage',[q]))
})
