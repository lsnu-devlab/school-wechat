// Explicit desktop-only development fixtures. Never imported by application code.
const {randomUUID}=require('node:crypto')
const localPassword='123456'
exports.seedLocalAccounts=async(db,provider,studentIds,students,admin)=>{
  async function account(username,roles=[],studentId){
    const id=randomUUID()
    await provider.ensureUser({uid:id,username,password:localPassword})
    await db.query("INSERT INTO fitness.accounts(id,provider,provider_scope,subject,cloudbase_uid) VALUES($1,'cloudbase','browser-test',$2,$3)",[id,username,id])
    for(const role of roles)await db.query('INSERT INTO fitness.admin_roles(account_id,role) VALUES($1,$2)',[id,role])
    if(studentId)await db.query("INSERT INTO fitness.student_bindings(id,account_id,student_id,verified_by,verification_method) VALUES($1,$2,$3,$4,'roster_provisioned')",[randomUUID(),id,studentId,admin])
    return id
  }
  await db.exec('BEGIN')
  try{
    await account('super',['super_administrator'])
    await account('admin',['administrator'])
    const teacherId=await account('teacher',['checkin_staff'])
    await db.query("INSERT INTO fitness.staff_campuses(account_id,campus) VALUES($1,'海棠校区')",[teacherId])
    await db.query('INSERT INTO fitness.colleges(id,name) SELECT gen_random_uuid(),college FROM fitness.students GROUP BY college ON CONFLICT(name) DO NOTHING')
    const collegeId=await account('college',['college_administrator'])
    await db.query("INSERT INTO fitness.college_access(account_id,college,permissions) VALUES($1,'人工智能与机器人学院',ARRAY['students.view','reports.view','reports.export'])",[collegeId])
    for(const [index,student]of students.entries())await account(index===0?'student':student.studentNo,[],studentIds.get(student.id))
    await db.query('UPDATE fitness.result_batches SET published=true,published_at=clock_timestamp(),published_by=$1 WHERE NOT published',[admin])
    await db.exec('COMMIT')
  }catch(error){await db.exec('ROLLBACK');throw error}
}
