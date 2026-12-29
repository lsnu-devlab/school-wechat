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


exports.seedLocalBookingWindows=async db=>{
  const roundId=randomUUID()
  await db.query("INSERT INTO fitness.test_rounds(id,name,academic_year_start) VALUES($1,'体测两级预约',2026)",[roundId])
  for(const campus of ['海棠校区','苏稽校区']){
    const windowId=randomUUID()
    const day=(await db.query("SELECT ((now() AT TIME ZONE 'Asia/Shanghai')::date + 2)::text AS day")).rows[0].day
    const at=time=>day+'T'+time+':00+08:00'
    await db.query(
      "INSERT INTO fitness.booking_windows(id,round_id,title,campus,start_at,end_at,booking_deadline,capacity,state) VALUES($1,$2,$3,$4,$5,$6,$7,40,'open')",
      [windowId,roundId,'上午体测场次',campus,at('09:00'),at('12:00'),at('08:50')])
    for(const [code,title,start,end,location] of [
      ...[['09:00','09:20'],['09:20','09:40'],['09:40','10:00']].map(([start,end])=>
        ['vital','肺活量',start,end,campus==='苏稽校区'?'文体中心一楼':'北校区操场']),
      ...[['09:10','09:30'],['09:30','09:50'],['10:00','10:20']].map(([start,end])=>
        ['sprint','50米跑',start,end,campus==='苏稽校区'?'田径场':'北校区操场']),
    ]){
      const id=randomUUID()
      await db.query(
        "INSERT INTO fitness.sessions(id,round_id,title,location,campus,booking_window_id,start_at,end_at,booking_deadline,cancel_until,capacity,state) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,20,'open')",
        [id,roundId,title,location,campus,windowId,at(start),at(end),at('08:50')])
      await db.query("INSERT INTO fitness.session_items(session_id,item_code,capacity) VALUES($1,$2,20)",[id,code])
    }
  }
}
