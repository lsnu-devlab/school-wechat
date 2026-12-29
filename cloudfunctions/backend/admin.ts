import {emergencyCancellation,notifyCancelledBookings} from './emergency-cancellation'
import {createCheckinExceptions} from './checkin-exceptions'
import {notifySessionOpen} from './system-scheduler'
import {requireCollege, staffCampus, collegeCampus} from './access'
import { campusOfCollege, isCampus } from '../../shared/campus'
import { isBookingProjectCode, bookingProjectName } from '../../shared/booking-projects'
import { randomUUID } from 'node:crypto'
import { BusinessError } from '../core/errors'
import { transaction, read, lockSessions, lockStudent, dbNow, millis, type SqlPool, type SqlClient } from './sql'
import { checkInDeadline } from '../../shared/booking'
import { object, text, uuid, integer, timestamp, date, academicYear, bad } from './validation'
import { administrator, checkinStaff, adminSession, adminBooking, sessionSelect, student, type Actor } from './models'
import { hash } from './crypto'
import { importStudents, previewImport, confirmImport, publish, getBatch } from './imports'
import { reviseReport, getReportRevisions } from './revisions'
import { cleanupExpired } from './maintenance'
import { createCollege } from './college'
import {createScoreBrowser} from './score-browser'
import {createStudentClasses} from './student-classes'
import {createColleges} from './colleges'
import {statistics} from './statistics'
import {testModelConnection} from './model-connection'
import {getAiSettings,saveAiSettings} from './advice-settings'
import {retestCoveragePage} from './retest-coverage'
import {validateChildWindow} from './booking-windows'
export function createAdmin(pool:SqlPool,decrypt:(value:string)=>string) {
  const colleges=createColleges(pool)
  const studentClasses=createStudentClasses(pool)
  const scores=createScoreBrowser(pool)
  const collegeDispatch=createCollege(pool)
  const checkinExceptions=createCheckinExceptions(pool)
  async function sessions(c:SqlClient,id?:string,campus?:string|null) {
    const params:unknown[]=[],where:string[]=[]
    if(id){params.push(id);where.push('s.id=$'+params.length)}
    if(campus){params.push(campus);where.push("(s.campus=$"+params.length+" OR s.campus='')")}
    return (await c.query(sessionSelect+(where.length?' WHERE '+where.join(' AND '):'')+' ORDER BY s.start_at DESC,s.id',params)).rows.map(adminSession)
  }
  async function bookingPage(c:SqlClient,input:unknown,campus?:string|null,scopeCollege?:string,allowCredential=true,strictCampus=false) {
    const q=object(input),page=integer(q.page,1,100000),pageSize=integer(q.pageSize,1,100)
    if(scopeCollege&&q.college!==undefined&&q.college!==scopeCollege)throw new BusinessError('FORBIDDEN','只能查询本院预约记录')
    const sessionId=q.sessionId?uuid(q.sessionId):null,search=q.search?text(q.search,100):''
    const attendance=q.attendance||'all'
    if(!['all','pending','signed'].includes(String(attendance)))bad()
    // 项目筛选：all 全部；whole 仅旧整场预约（没有项目明细）；其余为预约项目目录编码。
    const itemCode=q.itemCode===undefined||q.itemCode===''?'all':text(q.itemCode,20)
    if(itemCode!=='all'&&itemCode!=='whole'&&!isBookingProjectCode(itemCode))bad('项目筛选条件有误')
    const params:unknown[]=[sessionId,search,attendance,allowCredential?hash(search):'',itemCode,scopeCollege||null]
    // 校区：学院固定本院校区（旧场次无校区时按学生校区判断）；学校账号可按校区筛选；签到员按绑定校区（兼容旧空校区场次）。
    let campusSql=''
    if(campus){
      params.push(campus)
      const i=params.length
      campusSql=scopeCollege
        ? ` AND EXISTS(SELECT 1 FROM fitness.sessions x WHERE x.id=b.session_id AND (x.campus=$${i} OR (x.campus='' AND s.campus=$${i})))`
        : strictCampus
          ? ` AND EXISTS(SELECT 1 FROM fitness.sessions x WHERE x.id=b.session_id AND x.campus=$${i})`
          : ` AND EXISTS(SELECT 1 FROM fitness.sessions x WHERE x.id=b.session_id AND (x.campus=$${i} OR x.campus=''))`
    }
    const limit=params.length+1,offset=params.length+2
    // 兼容 #80 合并：旧数据可能只有 bookings.item_code（单项目占位列），无 booking_items；两者都按项目筛选匹配。
    const filter=" FROM fitness.booking_lifecycle b JOIN fitness.students s ON s.id=b.student_id WHERE ($1::uuid IS NULL OR b.session_id=$1) AND ($2='' OR s.student_no ILIKE '%'||$2||'%' OR s.name ILIKE '%'||$2||'%' OR ($4<>'' AND (b.credential_hash=$4 OR (length($2)=10 AND left(replace(b.id::text,'-',''),10)=lower($2))))) AND ($3='all' OR ($3='pending' AND b.effective_status='reserved') OR ($3='signed' AND (b.effective_status IN ('checked_in','entered','completed') OR (b.effective_status='withdrawn' AND b.checked_in_at IS NOT NULL)))) AND ($5='all' OR ($5='whole' AND b.item_code IS NULL AND NOT EXISTS(SELECT 1 FROM fitness.booking_items bi WHERE bi.booking_id=b.id)) OR EXISTS(SELECT 1 FROM fitness.booking_items bi WHERE bi.booking_id=b.id AND bi.item_code=$5) OR b.item_code=$5) AND ($6::text IS NULL OR s.college=$6)"+campusSql
    const total=Number((await c.query('SELECT count(*) AS n'+filter,params)).rows[0].n)
    const rows=(await c.query('SELECT b.*'+filter+' ORDER BY b.created_at,b.id LIMIT $'+limit+' OFFSET $'+offset,[...params,pageSize,(page-1)*pageSize])).rows
    const people=(await c.query('SELECT * FROM fitness.students WHERE id=ANY($1::uuid[])',[rows.map(r=>r.student_id)])).rows
    const items=[]
    for(const row of rows)items.push(await adminBooking(c,row,allowCredential?decrypt:undefined,people.find(p=>p.id===row.student_id)))
    const sessions=rows.length?(await c.query(sessionSelect+' WHERE s.id=ANY($1::uuid[])',[[...new Set(rows.map(r=>r.session_id))]])).rows.map(adminSession):[]
    return {items,total,page,pageSize,sessions}
  }
  return {
    async dispatch(actor:Actor,action:string,args:unknown[]):Promise<unknown>{
      if(actor.access?.level==='college'&&['getStatistics','exportStatistics'].includes(action)){const college=requireCollege(actor,'reports.view');if(action==='exportStatistics')requireCollege(actor,'reports.export');return statistics(pool,args[0],college,collegeCampus(actor))}
      if(['getStudentScoreClassPage','getStudentScoreBatchPage','getStudentScorePage','getStudentScoreDetail','exportStudentScorePage'].includes(action))return scores(actor,action,args[0])
      if(action==='getStudentClassPage')return studentClasses(actor,args[0])
      if(actor.access?.level==='college'&&['getCollegeClassPage','getCollegeOverview','getStudentPage','getCollegeReportPage','exportCollegeReportPage'].includes(action))return collegeDispatch(actor,action,args)
      // 学院账号：预约名单固定本院 + 本校区，且不返回预约码、关键词不匹配预约码；跨院参数直接拒绝并记审计。
      if(actor.access?.level==='college'&&action==='getBookingPage')return read(pool,async c=>{
        const college=requireCollege(actor,'students.view')
        const result=await bookingPage(c,args[0],collegeCampus(actor),college,false)
        await c.query('INSERT INTO fitness.admin_events(id,actor_id,action,target_id) VALUES($1,$2,$3,$2)',[randomUUID(),actor.accountId,'college_bookings_read'])
        return result
      })
      // 成绩覆盖记录：学校管理员看全部；有 reports.view 的学院只看本院学生的覆盖记录。
      if(actor.access?.level==='college'&&action==='getRetestCoveragePage'){const college=requireCollege(actor,'reports.view');return retestCoveragePage(pool,args[0],college,collegeCampus(actor))}
      if(['getSessions','getSession','getBookings','getBookingPage','findCredential','changeBooking','addCheckinException','getCheckinExceptionPage'].includes(action))checkinStaff(actor)
      else administrator(actor)
      switch(action){
        case 'testModelConnection':return testModelConnection(pool,actor,args[0])
        case 'getAiSettings':return getAiSettings(pool,actor)
        case 'saveAiSettings':return saveAiSettings(pool,actor,args[0])
        case 'exportStatistics':
        case 'getStatistics':{
          // 学校管理员可按全局校区筛选；未传 campus 或传空保持全校范围。
          const q=args[0]===undefined?{}:object(args[0]),campus=q.campus===undefined||q.campus===''?null:text(q.campus,10)
          if(campus!==null&&!isCampus(campus))bad('校区参数有误')
          return statistics(pool,args[0],undefined,campus)
        }
        case 'getColleges':return colleges.list(actor)
        case 'saveCollege':return colleges.save(actor,args[0])
        case 'getOverview':return read(pool,async c=>{
          const q=args[0]===undefined?{}:object(args[0]),campus=q.campus===undefined||q.campus===''?null:text(q.campus,10)
          if(campus!==null&&!isCampus(campus))bad('校区参数有误')
          const day=(await c.query("SELECT (clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date::text AS day")).rows[0].day
          const scope=" AND ($2::text IS NULL OR %s.campus=$2)"
          const counts=(await c.query("SELECT count(DISTINCT b.student_id) FILTER (WHERE b.effective_status IN ('reserved','checked_in','entered','completed') OR b.checked_in_at IS NOT NULL) AS booked,count(DISTINCT b.student_id) FILTER (WHERE b.effective_status IN ('checked_in','entered','completed') OR b.checked_in_at IS NOT NULL) AS signed FROM fitness.sessions s LEFT JOIN fitness.booking_lifecycle b ON b.session_id=s.id WHERE (s.start_at AT TIME ZONE 'Asia/Shanghai')::date=$1::date"+scope.replace('%s','s'),[day,campus])).rows[0]
          const pendingCount=(await c.query("SELECT count(DISTINCT b.student_id) AS n FROM fitness.booking_lifecycle b JOIN fitness.sessions x ON x.id=b.session_id WHERE b.effective_status='reserved' AND (x.start_at AT TIME ZONE 'Asia/Shanghai')::date=$1::date"+scope.replace('%s','x'),[day,campus])).rows[0].n
          const pendingBatches=Number((await c.query('SELECT count(*) AS n FROM fitness.result_batches WHERE NOT published')).rows[0].n)
          const recent=(await c.query(sessionSelect+" WHERE (s.start_at AT TIME ZONE 'Asia/Shanghai')::date >= $1::date"+scope.replace('%s','s')+" ORDER BY s.start_at,s.id LIMIT 5",[day,campus])).rows.map(adminSession)
          const colleges=(await c.query('SELECT s.college AS name,count(*) AS count FROM fitness.bookings b JOIN fitness.students s ON s.id=b.student_id JOIN fitness.sessions x ON x.id=b.session_id WHERE ($1::text IS NULL OR x.campus=$1) GROUP BY s.college ORDER BY s.college',[campus])).rows.map(r=>({name:String(r.name),count:Number(r.count)}))
          return {day,booked:Number(counts.booked),signed:Number(counts.signed),pending:Number(pendingCount),pendingBatches,sessions:recent,colleges}
        })
        case 'getStudentPage':return read(pool,async c=>{
          const q=object(args[0]),page=integer(q.page,1,100000),pageSize=integer(q.pageSize,1,100)
          const search=typeof q.search==='string'?q.search.trim().slice(0,100):'',college=typeof q.college==='string'?q.college:''
          const className=q.className?text(q.className,100):''
          const filter=" FROM fitness.students WHERE ($1='' OR position(lower($1) in lower(student_no||' '||name||' '||class_name))>0) AND ($2='' OR college=$2) AND ($3='' OR class_name=$3)"
          const total=Number((await c.query('SELECT count(*) AS n'+filter,[search,college,className])).rows[0].n)
          const rows=(await c.query('SELECT *'+filter+' ORDER BY student_no,id LIMIT $4 OFFSET $5',[search,college,className,pageSize,(page-1)*pageSize])).rows
          return {items:rows.map(student),total,colleges:(await c.query('SELECT DISTINCT college FROM fitness.students ORDER BY college')).rows.map(r=>r.college)}
        })
        case 'getSessionPage':return read(pool,async c=>{
          const q=object(args[0]),page=integer(q.page,1,100000),pageSize=integer(q.pageSize,1,100)
          const search=typeof q.search==='string'?q.search.trim().slice(0,100):'',state=q.state?text(q.state,10):null,day=q.date?date(q.date):null,campus=q.campus?text(q.campus,10):null
          if(state&&!['open','paused','closed'].includes(state))bad()
          if(campus!==null&&!isCampus(campus))bad('校区参数有误')
          if(q.isRetest!==undefined&&typeof q.isRetest!=='boolean')bad('场次类型无效')
          const filter=" WHERE ($1='' OR position(lower($1) in lower(s.title||' '||s.location))>0) AND ($2::text IS NULL OR s.state=$2) AND ($3::date IS NULL OR (s.start_at AT TIME ZONE 'Asia/Shanghai')::date=$3::date) AND ($4::text IS NULL OR s.campus=$4) AND ($5::boolean IS NULL OR s.is_retest=$5)"
          const params=[search,state,day,campus,q.isRetest??null]
          const total=Number((await c.query('SELECT count(*) AS n FROM fitness.sessions s'+filter,params)).rows[0].n)
          const rows=(await c.query(sessionSelect+filter+' ORDER BY s.start_at DESC,s.id LIMIT $6 OFFSET $7',[...params,pageSize,(page-1)*pageSize])).rows
          return {items:rows.map(adminSession),total}
        })
        case 'getResultBatch':return read(pool,c=>getBatch(c,uuid(args[0])))
        case 'getResultBatchPage':return read(pool,async c=>{
          const q=object(args[0]),page=integer(q.page,1,100000),pageSize=integer(q.pageSize,1,100)
          const search=typeof q.search==='string'?q.search.trim().slice(0,100):''
          const state=q.published===undefined?null:q.published
          if(state!==null&&typeof state!=='boolean')bad()
          const filter=" FROM fitness.result_batches b WHERE ($1='' OR position(lower($1) in lower(b.name||' '||b.academic_year_start::text||'—'||(b.academic_year_start+1)::text))>0) AND ($2::boolean IS NULL OR b.published=$2)"
          const total=Number((await c.query('SELECT count(*) AS n'+filter,[search,state])).rows[0].n)
          const rows=(await c.query('SELECT b.*,b.test_date::text AS day,(SELECT count(*) FROM fitness.fitness_reports f WHERE f.batch_id=b.id) AS record_count'+filter+' ORDER BY b.test_date DESC,b.id LIMIT $3 OFFSET $4',[search,state,pageSize,(page-1)*pageSize])).rows
          return {items:rows.map(r=>({id:r.id,name:r.name,academicYear:String(r.academic_year_start)+'—'+(Number(r.academic_year_start)+1),date:r.day,published:r.published,version:r.version,recordCount:Number(r.record_count),records:[],...(r.kind&&r.kind!=='import'?{kind:r.kind}:{})})),total,page,pageSize}
        })
        case 'reviseReport':return transaction(pool,c=>reviseReport(c,actor.accountId,args[0]))
        case 'getReportRevisions':return read(pool,c=>getReportRevisions(c,uuid(args[0])))
        case 'getRetestCoveragePage':return retestCoveragePage(pool,args[0])
        case 'cleanupExpired':return transaction(pool,async c=>{
          const result=await cleanupExpired(c,args[0])
          await c.query('INSERT INTO fitness.admin_events(id,actor_id,action,target_id) VALUES($1,$2,$3,$2)',[randomUUID(),actor.accountId,'cleanup_expired'])
          return result
        })
        case 'createRound':return transaction(pool,async c=>{
          const input=object(args[0]),id=randomUUID(),year=academicYear(input.academicYear),name=text(input.name,50)
          // sequence 区分同一学年的第几次体测：大一大二只看第 1 次，大三看第 1、2 次。
          const sequence=input.sequence===undefined?1:integer(input.sequence,1,2)
          await c.query('INSERT INTO fitness.test_rounds(id,name,academic_year_start,sequence) VALUES($1,$2,$3,$4)',[id,name,year,sequence])
          return {id,name,academicYear:year+'—'+(year+1),sequence}
        })
        case 'setExemptWindow':return transaction(pool,async c=>{
          const q=object(args[0]),id=uuid(q.id),opens=timestamp(q.opens),closes=timestamp(q.closes),review=timestamp(q.reviewUntil)
          if(!(opens<closes&&closes<=review))bad('申请开始须早于截止，审核截止不能早于申请截止')
          const row=(await c.query('UPDATE fitness.test_rounds SET exempt_open_at=$2,exempt_close_at=$3,exempt_review_until=$4,exempt_window_version=exempt_window_version+1 WHERE id=$1 AND exempt_window_version=$5 RETURNING id',[id,new Date(opens),new Date(closes),new Date(review),integer(q.version)])).rows[0]
          if(!row)throw new BusinessError('VERSION_CONFLICT','轮次已更新，请刷新')
          await c.query("INSERT INTO fitness.admin_events(id,actor_id,action,target_id) VALUES($1,$2,'set_exempt_window',$3)",[randomUUID(),actor.accountId,id]);return row
        })
        case 'getRounds':return read(pool,async c=>(await c.query('SELECT * FROM fitness.test_rounds ORDER BY academic_year_start DESC,sequence DESC,name')).rows.map(row=>({
          id:String(row.id),name:String(row.name),academicYear:String(row.academic_year_start)+'—'+(Number(row.academic_year_start)+1),
          sequence:Number(row.sequence),windowVersion:Number(row.exempt_window_version),opens:row.exempt_open_at,closes:row.exempt_close_at,reviewUntil:row.exempt_review_until,
        })))
        case 'getSessions':return read(pool,c=>sessions(c,undefined,staffCampus(actor)))
        case 'getSession':return read(pool,async c=>{
          const rows=await sessions(c,uuid(args[0]),staffCampus(actor))
          if(!rows.length)throw new BusinessError('NOT_FOUND','场次不存在')
          return rows[0]
        })
        case 'saveSession':return transaction(pool,async c=>{
          const input=object(args[0])
          const rawColleges=input.collegeIds??[],rawYears=input.collegeYears??[]
          if(!Array.isArray(rawColleges)||rawColleges.length>200||!Array.isArray(rawYears)||rawYears.length>4)bad('学院或年级范围无效')
          const collegeIds=[...new Set(rawColleges.map(uuid))].sort(),collegeYears=[...new Set(rawYears.map(v=>integer(v,1,4)))].sort()
          if(collegeIds.length&&(await c.query('SELECT id FROM fitness.colleges WHERE id=ANY($1::uuid[])',[collegeIds])).rows.length!==collegeIds.length)bad('所选学院不存在，请刷新')
          if(typeof input.title!=='string'||!input.title.trim()||input.title.trim().length>50||
            typeof input.location!=='string'||!input.location.trim()||input.location.trim().length>80)
            bad('请填写场次名称和测试地点，名称限50字、地点限80字')
          const title=text(input.title,50),location=text(input.location,80),day=date(input.date)
          if(!isCampus(input.campus))bad('请选择场次所属校区')
          const campus=input.campus
          const from=text(input.startTime,5),to=text(input.endTime,5)
          if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(from)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(to)||from>=to)bad('场次时间无效')
          const start=timestamp(day+'T'+from),end=timestamp(day+'T'+to),deadline=timestamp(input.bookingDeadline)
          const cancelUntil=input.cancelUntil===undefined?deadline:timestamp(input.cancelUntil)
          const bookingOpenAt=input.bookingOpenAt?timestamp(input.bookingOpenAt):null
          if(bookingOpenAt!==null&&bookingOpenAt>=deadline)bad('预约开放时间须早于预约截止时间')
          if(cancelUntil>start)bad('取消截止时间不能晚于开始时间')
          if(deadline>start)bad('预约截止时间不能晚于开始时间')
          // 项目名额：配置了项目的场次按项目独立名额预约，总容量由各项目名额之和自动得出。
          const rawItems=input.items===undefined?[]:input.items
          if(!Array.isArray(rawItems)||rawItems.length>10)bad('项目名额配置无效')
          const itemList:{itemCode:string;capacity:number}[]=[]
          for(const raw of rawItems){
            const row=object(raw),itemCode=text(row.itemCode,30),itemCap=integer(row.capacity,1,1000)
            if(!isBookingProjectCode(itemCode))bad('未知的预约项目')
            if(itemList.some(x=>x.itemCode===itemCode))bad('预约项目重复')
            itemList.push({itemCode,capacity:itemCap})
          }
          const projectMode=itemList.length>0
          const itemCapacity=itemList.reduce((sum,row)=>sum+row.capacity,0)
          if(projectMode&&itemCapacity>1000)bad('各项目名额合计不能超过 1000')
          const capacity=projectMode?itemCapacity:integer(input.capacity,1,1000)
          const state=String(input.state)
          if(!['open','paused','closed'].includes(state))bad('场次状态无效')
          // 补测场次（#76）：只在专门补测时段开放，须按项目设置名额。
          if(input.isRetest!==undefined&&typeof input.isRetest!=='boolean')bad('补测标记无效')
          const isRetest=input.isRetest===true
          if(isRetest&&!projectMode)bad('补测场次须按项目设置名额')
          const id=args[1]?uuid(args[1]):randomUUID()
          let roundId:string
          let wasProject=false
          let bookingWindowId=input.bookingWindowId?uuid(input.bookingWindowId):null
          if(args[1]){
            const original=(await c.query('SELECT * FROM fitness.sessions WHERE id=$1 FOR UPDATE',[id])).rows[0]
            if(!original)throw new BusinessError('NOT_FOUND','场次不存在')
            if(Number(original.version)!==integer(args[2]))throw new BusinessError('VERSION_CONFLICT','场次已更新')
            const count=(await c.query("SELECT count(*) AS total,count(*) FILTER(WHERE effective_status<>'cancelled') AS occupied FROM fitness.booking_lifecycle WHERE session_id=$1",[id])).rows[0]
            if(input.bookingWindowId===undefined&&original.booking_window_id)bookingWindowId=String(original.booking_window_id)
            if(Number(count.total)&&bookingWindowId!==(original.booking_window_id||null))
              throw new BusinessError('CONFLICT','已有预约，不能更改所属一级场次')
            const savedItems=(await c.query('SELECT item_code,capacity FROM fitness.session_items WHERE session_id=$1',[id])).rows
            const savedUsage=(await c.query('SELECT item_code,occupied_count FROM fitness.session_item_attendance WHERE session_id=$1',[id])).rows
            wasProject=savedItems.length>0
            if(Number(count.total)&&(Date.parse(String(original.start_at))!==start||Date.parse(String(original.end_at))!==end||original.location!==location))throw new BusinessError('CONFLICT','已有预约，不能修改日期、时段或地点')
            if(Boolean(original.is_retest)!==isRetest&&Number(count.total)>0)throw new BusinessError('CONFLICT','已有预约的场次不能更改补测标记，请新建场次')
            const savedColleges=(await c.query('SELECT college_id FROM fitness.session_colleges WHERE session_id=$1 ORDER BY college_id',[id])).rows.map(r=>r.college_id)
            if(Number(count.occupied)&&(JSON.stringify(savedColleges)!==JSON.stringify(collegeIds)||JSON.stringify([...(original.college_years as number[])].sort())!==JSON.stringify(collegeYears)))throw new BusinessError('CONFLICT','已有学生预约，不能修改学院或年级范围，请新建场次')
            if(Number(count.occupied)&&String(original.campus||'')!==campus)throw new BusinessError('CONFLICT','已有学生预约，不能修改校区，请新建场次')
            if(!wasProject&&projectMode&&Number(count.total)>0)throw new BusinessError('CONFLICT','已有整场预约的场次不能改为按项目预约，请新建场次')
            if(wasProject&&!projectMode&&Number(count.occupied)>0)throw new BusinessError('CONFLICT','已有项目预约的场次不能改回整场预约，请新建场次')
            if(wasProject){
              for(const usage of savedUsage){
                if(Number(usage.occupied_count)<=0)continue
                const name=bookingProjectName(String(usage.item_code)),next=itemList.find(row=>row.itemCode===usage.item_code)
                if(!next)throw new BusinessError('CONFLICT','项目「'+name+'」已有占用，不能取消该项目')
                if(next.capacity<Number(usage.occupied_count))throw new BusinessError('CONFLICT','项目「'+name+'」名额不能低于已占用人数')
              }
            }else if(capacity<Number(count.occupied))throw new BusinessError('CONFLICT','容量不能低于占用人数')
            roundId=String(original.round_id)
            if(input.roundId&&input.roundId!==roundId)bad('不能更换场次轮次')
            await c.query('UPDATE fitness.sessions SET title=$2,location=$3,start_at=$4,end_at=$5,booking_deadline=$6,cancel_until=$9,capacity=$7,state=$8,campus=$10,is_retest=$11,version=version+1,updated_at=clock_timestamp() WHERE id=$1',
              [id,title,location,new Date(start),new Date(end),new Date(deadline),capacity,state,new Date(cancelUntil),campus,isRetest])
          }else{
            if(input.roundId)roundId=uuid(input.roundId)
            else{
              const rounds=(await c.query('SELECT id FROM fitness.test_rounds ORDER BY created_at DESC LIMIT 2')).rows
              if(rounds.length!==1)bad('请先创建轮次，并明确指定场次所属轮次')
              roundId=String(rounds[0].id)
            }
            await c.query('INSERT INTO fitness.sessions(id,round_id,title,location,start_at,end_at,booking_deadline,cancel_until,capacity,state,campus,is_retest) VALUES($1,$2,$3,$4,$5,$6,$7,$10,$8,$9,$11,$12)',
              [id,roundId,title,location,new Date(start),new Date(end),new Date(deadline),capacity,state,new Date(cancelUntil),campus,isRetest])
          }
          if(bookingWindowId){
            if(itemList.length!==1||isRetest)bad('一级场次下每个子时段只配置一个普通项目')
            await validateChildWindow(c,bookingWindowId,roundId,campus,start,end)
          }
          await c.query('UPDATE fitness.sessions SET college_years=$2,booking_open_at=$3,booking_window_id=$4 WHERE id=$1',
            [id,collegeYears,bookingOpenAt===null?null:new Date(bookingOpenAt),bookingWindowId])
          await c.query('DELETE FROM fitness.session_colleges WHERE session_id=$1',[id])
          for(const collegeId of collegeIds)await c.query('INSERT INTO fitness.session_colleges(session_id,college_id) VALUES($1,$2)',[id,collegeId])
          // 保存项目名额：新增/更新配置；去掉不再开放的项目（有占用的项目已在上方拦截）。
          for(const row of itemList)await c.query('INSERT INTO fitness.session_items(session_id,item_code,capacity) VALUES($1,$2,$3) ON CONFLICT(session_id,item_code) DO UPDATE SET capacity=EXCLUDED.capacity,updated_at=clock_timestamp()',[id,row.itemCode,row.capacity])
          if(wasProject)await c.query('DELETE FROM fitness.session_items WHERE session_id=$1 AND NOT (item_code=ANY($2::text[]))',[id,itemList.map(row=>row.itemCode)])
          await notifySessionOpen(c,id,actor.accountId)
          return (await sessions(c,id))[0]
        })
        case 'previewEmergencyCancellation':
        case 'confirmEmergencyCancellation':return transaction(pool,c=>emergencyCancellation(c,actor.accountId,args[0],action==='confirmEmergencyCancellation'))
        case 'setSessionState':return transaction(pool,async c=>{
          const id=uuid(args[0]),state=text(args[1],10),version=integer(args[2])
          if(!['open','paused','closed'].includes(state))bad()
          const result=await c.query('UPDATE fitness.sessions SET state=$2,version=version+1,updated_at=clock_timestamp() WHERE id=$1 AND version=$3',[id,state,version])
          if(!result.rowCount)throw new BusinessError('VERSION_CONFLICT','场次不存在或已更新')
          await notifySessionOpen(c,id,actor.accountId)
          return (await sessions(c,id))[0]
        })
        case 'getBookings':return read(pool,async c=>{
          const campus=staffCampus(actor),sessionId=args[0]?uuid(args[0]):null
          const params:unknown[]=[],where:string[]=[]
          if(sessionId){params.push(sessionId);where.push('b.session_id=$'+params.length)}
          if(campus){params.push(campus);where.push("(s.campus=$"+params.length+" OR s.campus='')")}
          const rows=(await c.query('SELECT b.* FROM fitness.booking_lifecycle b JOIN fitness.sessions s ON s.id=b.session_id'+(where.length?' WHERE '+where.join(' AND '):'')+' ORDER BY b.created_at DESC',params)).rows
          const result=[]
          for(const row of rows)result.push(await adminBooking(c,row,decrypt))
          return result
        })
        case 'getBookingPage':return read(pool,c=>{
          const staff=staffCampus(actor)
          if(actor.access?.level!=='school'||staff)return bookingPage(c,args[0],staff)
          const q=object(args[0]),campus=q.campus===undefined||q.campus===''?null:text(q.campus,10)
          if(campus!==null&&!isCampus(campus))bad('校区参数有误')
          return bookingPage(c,q,campus,undefined,true,campus!==null)
        })
        case 'findCredential':return read(pool,async c=>{
          const value=text(args[0],256).trim(),campus=staffCampus(actor)
          // A short reference is usable only by authenticated check-in staff.
          // Never choose an arbitrary booking if two UUID prefixes collide.
          const rows=(await c.query(/^[0-9a-f]{10}$/i.test(value)
            ? "SELECT * FROM fitness.booking_lifecycle WHERE left(replace(id::text,'-',''),10)=$1 LIMIT 2"
            : 'SELECT * FROM fitness.booking_lifecycle WHERE credential_hash=$1',
            [/^[0-9a-f]{10}$/i.test(value)?value.toLowerCase():hash(value)])).rows
          if(rows.length>1)throw new BusinessError('INVALID_ARGUMENT','预约短码重复，请扫描二维码核验')
          const row=rows[0]
          if(!row)throw new BusinessError('NOT_FOUND','预约码无效或已更新')
          if(campus){
            const owner=(await c.query('SELECT campus FROM fitness.sessions WHERE id=$1',[row.session_id])).rows[0]
            if(!owner||(owner.campus!==campus&&owner.campus!==''))throw new BusinessError('NOT_FOUND','预约码无效或已更新')
          }
          return adminBooking(c,row,decrypt)
        })
        case 'changeBooking':return transaction(pool,async c=>{
          const id=uuid(args[0]),operation=text(args[1],20),version=integer(args[2])
          if(!['checkin','cancel'].includes(operation))bad()
          if(operation==='cancel')administrator(actor)
          const campus=staffCampus(actor)
          const initial=(await c.query('SELECT * FROM fitness.bookings WHERE id=$1',[id])).rows[0]
          if(!initial)throw new BusinessError('NOT_FOUND','预约不存在')
          await lockStudent(c,String(initial.student_id))
          const stable=(await c.query('SELECT * FROM fitness.bookings WHERE id=$1',[id])).rows[0]
          await lockSessions(c,[String(stable.session_id)])
          const row=(await c.query('SELECT * FROM fitness.bookings WHERE id=$1 FOR UPDATE',[id])).rows[0]
          const session=(await c.query('SELECT * FROM fitness.sessions WHERE id=$1',[row.session_id])).rows[0]
          if(operation==='checkin'&&campus&&(!session||(session.campus!==campus&&session.campus!=='')))throw new BusinessError('NOT_FOUND','预约不存在或不在负责校区')
          if(operation==='checkin'&&row.status==='checked_in')return adminBooking(c,row,decrypt)
          if(operation==='checkin'&&row.cancel_reason==='timeout')throw new BusinessError('CHECKIN_OUTSIDE_WINDOW','签到已超时，预约已取消')
          if(Number(row.version)!==version)throw new BusinessError('VERSION_CONFLICT','预约已更新')
          if(row.status!=='reserved')throw new BusinessError('BOOKING_STATE_CONFLICT','当前预约状态不能变更')
          const now=await dbNow(c)
          const start=millis(session.start_at),deadline=checkInDeadline(start,millis(session.end_at),row.backfill_at?millis(row.backfill_at):undefined)
          if(operation==='checkin'&&session.state!=='open')throw new BusinessError('SESSION_UNAVAILABLE','场次未开放，不能签到')
          if(operation==='checkin'&&(now<start||now>=deadline))throw new BusinessError('CHECKIN_OUTSIDE_WINDOW','不在预约签到时段内')
          if(operation==='cancel'&&now>=Date.parse(String(session.cancel_until)))throw new BusinessError('CANCEL_DEADLINE_PASSED','取消时间已截止')
          const updated=(await c.query("UPDATE fitness.bookings SET status=$2,checked_in_at=CASE WHEN $2='checked_in' THEN $3::timestamptz ELSE NULL END,checked_in_by=CASE WHEN $2='checked_in' THEN $4::uuid ELSE NULL END,version=version+1,updated_at=$3 WHERE id=$1 RETURNING *",
            [id,operation==='checkin'?'checked_in':'cancelled',new Date(now),actor.accountId])).rows[0]
          await c.query('INSERT INTO fitness.booking_events(id,booking_id,actor_id,action,from_session_id,to_session_id) VALUES($1,$2,$3,$4,$5,$5)',[randomUUID(),id,actor.accountId,operation,row.session_id])
          if(operation==='cancel')await notifyCancelledBookings(c,actor.accountId,[id],'学校已取消本次预约',false)
          return adminBooking(c,updated,decrypt)
        })
        case 'addCheckinException':return checkinExceptions.add(actor,args[0])
        case 'getCheckinExceptionPage':return checkinExceptions.page(actor,args[0])
        case 'getStudents':return read(pool,async c=>(await c.query('SELECT * FROM fitness.students ORDER BY student_no')).rows.map(student))
        case 'importStudents':return transaction(pool,c=>importStudents(c,args[0]))
        case 'updateStudents':return transaction(pool,async c=>{
          if(!Array.isArray(args[0])||!args[0].length||args[0].length>500)bad('请选择1至500名学生')
          const ids=[...new Set(args[0].map(uuid))],patch=object(args[1]),college=text(patch.college,60),className=text(patch.className,60)
          const selected=(await c.query('SELECT id FROM fitness.students WHERE id=ANY($1::uuid[]) FOR UPDATE',[ids])).rows
          if(selected.length!==ids.length)throw new BusinessError('NOT_FOUND','部分学生已不存在')
          await c.query('UPDATE fitness.students SET college=$2,class_name=$3,major=coalesce($4,major),campus=CASE WHEN $5<>\'\' THEN $5 ELSE campus END,version=version+1,updated_at=clock_timestamp() WHERE id=ANY($1::uuid[])',[ids,college,className,patch.major?text(patch.major,100):null,campusOfCollege(college)||''])
          return (await c.query('SELECT * FROM fitness.students WHERE id=ANY($1::uuid[]) ORDER BY student_no',[ids])).rows.map(student)
        })
        case 'getResultBatches':return read(pool,async c=>{
          const rows=(await c.query('SELECT id FROM fitness.result_batches ORDER BY test_date DESC,created_at DESC')).rows,result=[]
          for(const row of rows)result.push(await getBatch(c,String(row.id)))
          return result
        })
        case 'previewImport':return transaction(pool,c=>previewImport(c,actor.accountId,args[0],args[1]))
        case 'confirmImport':return transaction(pool,c=>confirmImport(c,actor.accountId,uuid(args[0])))
        case 'setPublished':
          if(typeof args[1]!=='boolean')bad()
          return transaction(pool,c=>publish(c,actor.accountId,uuid(args[0]),args[1] as boolean,integer(args[2])))
        case 'setAdminContact':return transaction(pool,async c=>{
          const input=object(args[0]),value:Record<string,string>={}
          for(const k of ['name','phone','wechat','email','office','hours']){
            if(typeof input[k]!=='string'||String(input[k]).length>200)bad()
            value[k]=String(input[k]).trim()
          }
          await c.query("INSERT INTO fitness.settings(key,value) VALUES('admin_contact',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=clock_timestamp()",[JSON.stringify(value)])
          return value
        })
        default:bad('未知管理操作')
      }
    },
  }
}
