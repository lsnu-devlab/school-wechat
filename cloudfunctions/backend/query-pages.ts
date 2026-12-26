import {read,dbNow,type SqlPool} from './sql'
import {integer,object} from './validation'
import {booking,bookingSelect,activeBookingFilter,reportSelect,adminSession,sessionSelect} from './models'
import {projectUsage as projectUsageStats} from './statistics'
import {attachRetest} from './retest'
export function createQueryPages(pool:SqlPool,decrypt:(value:string)=>string){
 const query=(value:unknown)=>{const q=object(value);return {page:integer(q.page,1,100000),pageSize:integer(q.pageSize,1,100),status:q.status}}
 return {
 bookings(person:string,value:unknown){const q=query(value);return read(pool,async c=>{
  const active=q.status==='active',filter=' WHERE b.student_id=$1'+(active?' AND '+activeBookingFilter+' AND s.end_at>statement_timestamp()':'')
  const total=Number((await c.query('SELECT count(*) AS n FROM fitness.booking_lifecycle b JOIN fitness.sessions s ON s.id=b.session_id'+filter,[person])).rows[0].n)
  const rows=(await c.query(bookingSelect+filter+' ORDER BY b.created_at DESC,b.id DESC LIMIT $2 OFFSET $3',[person,q.pageSize,(q.page-1)*q.pageSize])).rows,now=await dbNow(c)
  return {...q,total,items:rows.map(r=>booking(r,now,decrypt))}
 })},
 reports(person:string,value:unknown){const q=query(value);return read(pool,async c=>{
  const filter=' WHERE f.student_id=$1 AND b.published',total=Number((await c.query('SELECT count(*) AS n FROM fitness.fitness_reports f JOIN fitness.result_batches b ON b.id=f.batch_id'+filter,[person])).rows[0].n)
  // 列表仅加载摘要，不查询 report_items；选中记录后才请求 getReport。
  const rows=(await c.query(reportSelect+filter+' ORDER BY b.test_date DESC,f.updated_at DESC,f.id DESC LIMIT $2 OFFSET $3',[person,q.pageSize,(q.page-1)*q.pageSize])).rows
  const summaries=rows.map(r=>({id:String(r.id),academicYear:r.academic_year_start+'—'+(Number(r.academic_year_start)+1),batch:String(r.batch_name),date:String(r.test_date).slice(0,10),updatedAt:new Date(String(r.updated_at)).toISOString(),totalScore:r.total_score===null?null:Number(r.total_score),grade:String(r.grade||'待评定'),items:[]}))
  // 列表摘要同样带后端补考资格五态（#76），前端据此显示/隐藏补考入口。
  return {...q,total,items:await attachRetest(c,person,rows,summaries)}
 })},
 sessionOptions(value:unknown,campus?:string|null){const q=query(value);return read(pool,async c=>{
  const where=campus?" WHERE (s.campus=$1 OR s.campus='')":'',base=campus?[campus]:[],n=base.length
  const total=Number((await c.query('SELECT count(*) AS n FROM fitness.sessions s'+where,base)).rows[0].n)
  const rows=(await c.query("SELECT s.id,s.title,(s.start_at AT TIME ZONE 'Asia/Shanghai')::date::text AS date,to_char(s.start_at AT TIME ZONE 'Asia/Shanghai','HH24:MI') AS start,to_char(s.end_at AT TIME ZONE 'Asia/Shanghai','HH24:MI') AS end FROM fitness.sessions s"+where+' ORDER BY s.start_at DESC,s.id LIMIT $'+(n+1)+' OFFSET $'+(n+2),[...base,q.pageSize,(q.page-1)*q.pageSize])).rows
  return {...q,total,items:rows.map(r=>({id:String(r.id),title:String(r.title),date:String(r.date),startTime:String(r.start),endTime:String(r.end)}))}
 })},
 workbench(value:unknown,campus?:string|null){const q=query(value);return read(pool,async c=>{
  const day=String((await c.query("SELECT (clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date::text AS day")).rows[0].day)
  const filter=" WHERE s.start_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Shanghai')"+(campus?" AND (s.campus=$2 OR s.campus='')":''),value=campus?[day,campus]:[day],n=value.length
  const total=Number((await c.query('SELECT count(*) AS n FROM fitness.sessions s'+filter,value)).rows[0].n)
  const rows=(await c.query(sessionSelect+filter+' ORDER BY s.start_at,s.id LIMIT $'+(n+1)+' OFFSET $'+(n+2),[...value,q.pageSize,(q.page-1)*q.pageSize])).rows
  const counts=(await c.query("SELECT count(DISTINCT b.student_id) FILTER (WHERE b.effective_status IN ('reserved','checked_in','entered','completed') OR b.checked_in_at IS NOT NULL) AS booked,count(DISTINCT b.student_id) FILTER (WHERE b.effective_status IN ('checked_in','entered','completed') OR b.checked_in_at IS NOT NULL) AS signed FROM fitness.sessions s LEFT JOIN fitness.booking_lifecycle b ON b.session_id=s.id WHERE s.start_at>=($1::date::timestamp AT TIME ZONE 'Asia/Shanghai') AND s.start_at<(($1::date+1)::timestamp AT TIME ZONE 'Asia/Shanghai')"+(campus?" AND (s.campus=$2 OR s.campus='')":''),value)).rows[0]
  return {...q,total,day,items:rows.map(adminSession),counts:{booked:Number(counts.booked),checkedIn:Number(counts.signed)}}
 })},
 projectUsage(value:unknown,scopeCollege?:string,scopeCampus?:string|null){return projectUsageStats(pool,value,scopeCollege,scopeCampus)}
 }
}
