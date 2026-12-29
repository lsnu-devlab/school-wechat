import {read,dbNow,type SqlPool} from './sql'
import {integer,object,bad} from './validation'
import {booking,bookingSelect,activeBookingFilter,reportSelect,adminSession,sessionSelect} from './models'
import {projectUsage as projectUsageStats} from './statistics'
import {attachRetest} from './retest'
export function createQueryPages(pool:SqlPool,decrypt:(value:string)=>string){
 const query=(value:unknown)=>{const q=object(value);return {page:integer(q.page,1,100000),pageSize:integer(q.pageSize,1,100),status:q.status}}
 return {
 nextBooking(person:string){return read(pool,async c=>{
  const row=(await c.query(
   "WITH candidates AS ("+
   "SELECT w.id,'window' AS kind,w.title,w.campus AS location,w.start_at,w.end_at,h.checked_in_at IS NOT NULL AS signed "+
   "FROM fitness.booking_window_reservations h JOIN fitness.booking_windows w ON w.id=h.window_id "+
   "WHERE h.student_id=$1 AND h.cancelled_at IS NULL AND w.state='open' AND w.end_at>statement_timestamp() "+
   "UNION ALL SELECT b.id,'project',coalesce((SELECT string_agg(p.name,'、' ORDER BY p.sort_order) FROM fitness.booking_items bi JOIN fitness.booking_projects p ON p.code=bi.item_code WHERE bi.booking_id=b.id),s.title),s.location,s.start_at,s.end_at,b.effective_status<>'reserved' "+
   "FROM fitness.booking_lifecycle b JOIN fitness.sessions s ON s.id=b.session_id WHERE b.student_id=$1 AND "+activeBookingFilter+" AND s.state='open' AND s.end_at>statement_timestamp()) "+
   "SELECT *,start_at<=statement_timestamp() AS ongoing FROM candidates "+
   "ORDER BY CASE WHEN start_at<=statement_timestamp() AND NOT signed THEN 0 WHEN start_at>statement_timestamp() THEN 1 ELSE 2 END, "+
   "CASE WHEN kind='window' AND NOT signed AND start_at<=statement_timestamp() THEN 0 ELSE 1 END,start_at,id LIMIT 1",[person])).rows[0]
  if(!row)return null
  const format=(v:unknown)=>new Date(new Date(String(v)).getTime()+8*3600000).toISOString()
  return {id:String(row.id),kind:String(row.kind),title:String(row.title),location:String(row.location),
   date:format(row.start_at).slice(0,10),time:format(row.start_at).slice(11,16)+'—'+format(row.end_at).slice(11,16),
   ongoing:row.ongoing===true,signed:row.signed===true}
 })},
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
 workbench(value:unknown,campus?:string|null){
  const q=query(value),group=object(value).group??'all'
  const groups:Record<string,string[]>={pullup:['pullup'],sprint:['sprint'],endurance:['run800','run1000'],indoor:['height','weight','vital','jump','reach','situp']}
  if(group!=='all'&&!Object.prototype.hasOwnProperty.call(groups,String(group)))bad('项目分类无效')
  const codes=group==='all'?null:groups[String(group)]
  return read(pool,async c=>{
   const day=String((await c.query("SELECT (clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date::text AS day")).rows[0].day)
   const params=[day,campus||null,codes]
   const filter=" WHERE s.start_at>=($1::date::timestamp AT TIME ZONE 'Asia/Shanghai') AND ($2::text IS NULL OR s.campus=$2 OR s.campus='')"+
    " AND ($3::text[] IS NULL OR EXISTS(SELECT 1 FROM fitness.session_items si WHERE si.session_id=s.id AND si.item_code=ANY($3::text[])))"
   const total=Number((await c.query('SELECT count(*) AS n FROM fitness.sessions s'+filter,params)).rows[0].n)
   const rows=(await c.query(sessionSelect+filter+' ORDER BY s.start_at,s.id LIMIT $4 OFFSET $5',[...params,q.pageSize,(q.page-1)*q.pageSize])).rows
   const bookingScope=" AND ($3::text[] IS NULL OR NOT EXISTS(SELECT 1 FROM fitness.booking_items bi WHERE bi.booking_id=b.id) OR EXISTS(SELECT 1 FROM fitness.booking_items bi WHERE bi.booking_id=b.id AND bi.item_code=ANY($3::text[])))"
   const counts=(await c.query("SELECT count(DISTINCT b.student_id) FILTER (WHERE b.effective_status IN ('reserved','checked_in','entered','completed') OR b.checked_in_at IS NOT NULL) AS booked,count(DISTINCT b.student_id) FILTER (WHERE b.effective_status IN ('checked_in','entered','completed') OR b.checked_in_at IS NOT NULL) AS signed FROM fitness.sessions s LEFT JOIN fitness.booking_lifecycle b ON b.session_id=s.id"+bookingScope+
    filter+" AND s.start_at<(($1::date+1)::timestamp AT TIME ZONE 'Asia/Shanghai')",params)).rows[0]
   const attendance=codes&&rows.length?(await c.query("SELECT b.session_id,count(*) FILTER(WHERE b.effective_status IN ('reserved','checked_in','entered','completed')) AS booked,count(*) FILTER(WHERE b.checked_in_at IS NOT NULL) AS signed FROM fitness.booking_lifecycle b WHERE b.session_id=ANY($1::uuid[]) AND (NOT EXISTS(SELECT 1 FROM fitness.booking_items bi WHERE bi.booking_id=b.id) OR EXISTS(SELECT 1 FROM fitness.booking_items bi WHERE bi.booking_id=b.id AND bi.item_code=ANY($2::text[]))) GROUP BY b.session_id",[rows.map(row=>row.id),codes])).rows:[]
   const items=rows.map(row=>{
    const result=adminSession(row)
    if(!codes)return result
    const selected=result.items?.filter(item=>codes.includes(item.code))||[]
    const usage=attendance.find(entry=>entry.session_id===row.id)
    return {...result,items:selected,capacity:selected.reduce((n,item)=>n+item.capacity,0),booked:Number(usage?.booked||0),checkedIn:Number(usage?.signed||0)}
   })
   return {...q,total,day,items,counts:{booked:Number(counts.booked),checkedIn:Number(counts.signed)}}
  })
 },
 projectUsage(value:unknown,scopeCollege?:string,scopeCampus?:string|null){return projectUsageStats(pool,value,scopeCollege,scopeCampus)}
 }
}
