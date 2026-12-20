const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto')
const {PGlite}=require('@electric-sql/pglite')
const {createBackend}=require('../dist/.build/cloudfunctions/backend')
const {createAuthProvider}=require('./support/auth-provider.cjs')
const password='Campus-test-password-123!'
function ok(result){assert.equal(result.success,true,JSON.stringify(result));return result.data}
function denied(result,code='FORBIDDEN'){assert.equal(result.success,false,JSON.stringify(result));assert.equal(result.error.code,code)}
const futureDay=()=>new Date(Date.now()+86400000+8*3600000).toISOString().slice(0,10)

async function fixture(t){
  const db=new PGlite();t.after(()=>db.close())
  await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE fitness_runtime;')
  const directory=path.resolve(__dirname,'../../database/migrations')
  for(const name of fs.readdirSync(directory).filter(f=>f.endsWith('.sql')).sort())await db.exec(fs.readFileSync(path.join(directory,name),'utf8'))
  let queue=Promise.resolve()
  const pool={async connect(){const previous=queue;let release;queue=new Promise(r=>release=r);await previous;return {query:async(sql,args)=>{const r=await db.query(sql,args);return {rows:r.rows,rowCount:r.affectedRows??r.rows.length}},release}}}
  const provider=createAuthProvider(),backend=createBackend(pool,{scope:'campus-test',credentialKey:'cd'.repeat(32)},provider)
  const api=(token,group,action,args=[])=>backend.dispatch(group,{action,args,accessToken:token})
  async function account(username,role){
    const id=randomUUID()
    await provider.ensureUser({uid:id,username,password})
    await db.query("INSERT INTO fitness.accounts(id,provider,provider_scope,subject,cloudbase_uid) VALUES($1,'cloudbase','campus-test',$2,$3)",[id,username,id])
    if(role)await db.query('INSERT INTO fitness.admin_roles(account_id,role) VALUES($1,$2)',[id,role])
    return {id,token:ok(await api(undefined,'auth','login',[username,password])).accessToken}
  }
  const school=await account('school-admin','administrator'),system=await account('system-admin','super_administrator')
  const csv=[
    '学号,姓名,性别,年级,学院,班级,校区',
    '20260001,海棠学生,男,1,人工智能与机器人学院,海棠班,',
    '20260002,苏稽学生,女,2,生命科学学院,苏稽班,苏稽校区',
    '20260003,列表校区学生,男,1,人工智能与机器人学院,跨班,苏稽校区',
  ].join('\n')
  assert.equal(ok(await api(school.token,'admin','importStudents',[csv])),3)
  const students=ok(await api(school.token,'admin','getStudents',[]))
  const byNo=no=>students.find(s=>s.studentNo===no)
  const round=ok(await api(school.token,'admin','createRound',[{name:'校区测试轮次',academicYear:'2026—2027'}]))
  const base=()=>({roundId:round.id,title:'校区场次',date:futureDay(),startTime:'09:00',endTime:'10:00',location:'北校区操场',capacity:5,state:'open',bookingDeadline:futureDay()+'T08:00'})
  const haitang=ok(await api(school.token,'admin','saveSession',[{...base(),title:'海棠场次',location:'北校区操场',campus:'海棠校区'}]))
  const suqi=ok(await api(school.token,'admin','saveSession',[{...base(),title:'苏稽场次',location:'田径场',campus:'苏稽校区'}]))
  const provision=async(username,extra)=>ok(await api(system.token,'auth','provisionAccount',[{username,password,...extra}]))
  return {db,api,school,system,students,byNo,round,base,haitang,suqi,provision,account}
}

test('校区字段、名单导入、学生自动校区与场次单一校区归属',async t=>{
  const f=await fixture(t)
  // 名单校区列优先，缺省按学院映射兜底。
  assert.equal(f.byNo('20260001').campus,'海棠校区')
  assert.equal(f.byNo('20260002').campus,'苏稽校区')
  assert.equal(f.byNo('20260003').campus,'苏稽校区')
  // 未知学院且无校区列 → 整批拒绝；非法校区值同样拒绝。
  denied(await f.api(f.school.token,'admin','importStudents',['学号,姓名,性别,年级,学院,班级\n20260099,未知学院学生,男,1,不存在学院,班级']),'INVALID_ARGUMENT')
  denied(await f.api(f.school.token,'admin','importStudents',['学号,姓名,性别,年级,学院,班级,校区\n20260098,非法校区,男,1,人工智能与机器人学院,班级,东校区']),'INVALID_ARGUMENT')
  // 场次必须选择合法校区。
  denied(await f.api(f.school.token,'admin','saveSession',[f.base()]),'INVALID_ARGUMENT')
  denied(await f.api(f.school.token,'admin','saveSession',[{...f.base(),campus:'东校区'}]),'INVALID_ARGUMENT')
  assert.equal(f.haitang.campus,'海棠校区');assert.equal(f.suqi.campus,'苏稽校区')
  // 学生只看得到本校区场次，且不能预约外校区场次。
  await f.provision('student-ht',{studentId:f.byNo('20260001').id})
  await f.provision('student-sq',{studentId:f.byNo('20260003').id})
  const ht=ok(await f.api(undefined,'auth','login',['student-ht',password])).accessToken
  const sq=ok(await f.api(undefined,'auth','login',['student-sq',password])).accessToken
  assert.deepEqual(ok(await f.api(ht,'appointment','getSlots',[])).map(s=>s.id),[f.haitang.id])
  assert.deepEqual(ok(await f.api(sq,'appointment','getSlots',[])).map(s=>s.id),[f.suqi.id])
  denied(await f.api(ht,'appointment','getSlot',[f.suqi.id]),'NOT_FOUND')
  denied(await f.api(ht,'appointment','createBooking',[{slotId:f.suqi.id,requestId:randomUUID()}]),'FORBIDDEN')
  ok(await f.api(ht,'appointment','createBooking',[{slotId:f.haitang.id,requestId:randomUUID()}]))
  ok(await f.api(sq,'appointment','createBooking',[{slotId:f.suqi.id,requestId:randomUUID()}]))
  // 学校管理员仍可见全部场次。
  assert.equal(ok(await f.api(f.school.token,'admin','getSessions',[])).length,2)
})
