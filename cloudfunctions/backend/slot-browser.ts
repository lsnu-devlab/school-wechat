import {BusinessError} from '../core/errors'
import {read,dbNow,millis,type SqlPool} from './sql'
import {object,integer,date,uuid,bad,shanghaiDay} from './validation'
import {booking,bookingSelect,activeBookingFilter,slot,sessionSelect,itemUsage} from './models'
import {sessionEligibility} from './colleges'
import {findBookingProject,projectAppliesTo} from '../../shared/booking-projects'

function projectScope(projectParam:string,wholeParam:string,windowParam:string,personParam:string) {
 return ` AND s.booking_window_id IS NOT DISTINCT FROM ${windowParam}::uuid
  AND (${windowParam}::uuid IS NULL OR EXISTS (
    SELECT 1 FROM fitness.session_items si JOIN fitness.booking_projects bp ON bp.code=si.item_code
    JOIN fitness.students st ON st.id=${personParam} WHERE si.session_id=s.id AND (bp.sex='all' OR bp.sex=st.sex)
  )) AND (NOT ${wholeParam}::boolean OR NOT EXISTS
    (SELECT 1 FROM fitness.session_items si WHERE si.session_id=s.id))
  AND (${projectParam}::text IS NULL OR EXISTS
    (SELECT 1 FROM fitness.session_items si WHERE si.session_id=s.id AND si.item_code=${projectParam}))`
}
export function createSlotBrowser(pool:SqlPool,decrypt:(value:string)=>string){return async(person:string,value:unknown)=>{
 const q=object(value),page=integer(q.page,1,100000),pageSize=integer(q.pageSize,1,100),period=q.period||'all'
 if(!['all','am','pm'].includes(String(period)))bad()
 const requested=q.bookingId?uuid(q.bookingId):null,chosen=q.date?date(q.date):null,month=q.month?date(String(q.month)+'-01').slice(0,7):null
 // 补测上下文：从成绩页补考入口带原成绩 id 来选场次；补考只开放补测场次，其他时段/普通场次不出现补考选项。
 const retestReportId=q.retestReportId?uuid(q.retestReportId):null
 if(requested&&retestReportId)bad('补考与改约不能同时进行')
 const wholeOnly=q.wholeOnly===true
 const project=q.itemCode===undefined?null:findBookingProject(String(q.itemCode))
 if((q.itemCode!==undefined&&!project)||(q.wholeOnly!==undefined&&typeof q.wholeOnly!=='boolean')||
    (project&&wholeOnly)||(wholeOnly&&requested))bad()
 const itemCode=project?.code||null
 const requestedWindow=q.windowId?uuid(q.windowId):null
 if(requestedWindow&&(requested||retestReportId||wholeOnly))bad()
 const projectsOnly=q.projectsOnly===true
 if((q.projectsOnly!==undefined&&typeof q.projectsOnly!=='boolean')||(projectsOnly&&(!requestedWindow||itemCode)))bad()
 return read(pool,async c=>{
  const now=await dbNow(c),today=shanghaiDay(now)
  const sexRow=(await c.query('SELECT sex FROM fitness.students WHERE id=$1',[person])).rows[0]
  const sex=sexRow&&(sexRow.sex==='male'||sexRow.sex==='female')?sexRow.sex as 'male'|'female':null
  if(project && (!sex||!projectAppliesTo(project.code,sex)))bad('该项目不对当前学生开放')
  let retestRound:string|null=null
  if(retestReportId){
   // 只能对本人已发布、非免测、非补测批次的成绩发起补考；补测场次挂原成绩所在轮次。
   const report=(await c.query("SELECT b.round_id,f.source FROM fitness.fitness_reports f JOIN fitness.result_batches b ON b.id=f.batch_id WHERE f.id=$1 AND f.student_id=$2 AND b.published AND b.kind<>'retest'",[retestReportId,person])).rows[0]
   if(!report||!report.round_id)throw new BusinessError('INVALID_ARGUMENT','原成绩不存在或尚未发布，请返回成绩页刷新后重试')
   if(report.source==='exempt')throw new BusinessError('EXEMPT_STATE_CONFLICT','免测成绩不参加补考')
   retestRound=String(report.round_id)
  }
  // 补测场次与普通场次互不混用：补考只列补测场次，普通预约不列补测场次。
  const scope=retestReportId?' AND s.is_retest':' AND NOT s.is_retest'
  if(requestedWindow){
   const hold=(await c.query(`SELECT (w.start_at AT TIME ZONE 'Asia/Shanghai')::date::text AS date
     FROM fitness.booking_windows w JOIN fitness.booking_window_reservations h
     ON h.window_id=w.id WHERE w.id=$1 AND h.student_id=$2 AND h.cancelled_at IS NULL
     AND w.end_at>statement_timestamp()`,[requestedWindow,person])).rows[0]
   if(!hold)throw new BusinessError('BOOKING_STATE_CONFLICT','请先预约该项目所属的一级场次')
   if(projectsOnly){
    const projectOptions=(await c.query(`
     SELECT bp.code,bp.name,bp.category,count(*)::int AS slot_count
     FROM fitness.sessions s JOIN fitness.session_items si ON si.session_id=s.id
     JOIN fitness.booking_projects bp ON bp.code=si.item_code
     WHERE s.booking_window_id=$1 AND (bp.sex='all' OR bp.sex=$3)
       AND s.state<>'closed' AND s.end_at>statement_timestamp() AND NOT s.is_retest
       AND ${sessionEligibility('$2')}
     GROUP BY bp.code,bp.name,bp.category,bp.sort_order
     ORDER BY bp.sort_order`,[requestedWindow,person,sex])).rows.map(row=>({
      code:String(row.code),name:String(row.name),category:String(row.category),slotCount:Number(row.slot_count),
     }))
    const windowDate=String(hold.date),month=windowDate.slice(0,7)
    return {projectOptions,items:[],total:0,page,pageSize,date:windowDate,months:{first:month,last:month},calendar:[],booking:null,bookingId:''}
   }
  }
  const original=(await c.query(bookingSelect+" WHERE b.student_id=$1"+(requested?' AND b.id=$2':' AND '+activeBookingFilter+' AND s.end_at>statement_timestamp()')+' ORDER BY b.created_at DESC,b.id DESC LIMIT 1',requested?[person,requested]:[person])).rows[0]
  if(requested&&!original)throw new BusinessError('NOT_FOUND','原预约不存在')
  const current=original?booking(original,now,decrypt):null,changing=!!(requested&&current?.actions.reschedule),round=changing?original.round_id:retestRound
  if(project&&requested&&(!changing||!current?.items?.some(item=>item.code===project.code)))bad('原预约项目不匹配')
  const windowId=requestedWindow||(changing&&original.booking_window_id?String(original.booking_window_id):null)
  const projectOptions=wholeOnly?(await c.query(`
    SELECT bp.code,bp.name,bp.category FROM fitness.booking_projects bp
    WHERE (bp.sex='all' OR bp.sex=$3) AND EXISTS (
      SELECT 1 FROM fitness.sessions s JOIN fitness.session_items si ON si.session_id=s.id
      WHERE si.item_code=bp.code AND s.booking_window_id IS NULL AND s.state<>'closed' AND s.end_at>statement_timestamp()
        AND ($1::uuid IS NULL OR s.round_id=$1) AND ${sessionEligibility('$2')}${scope}
    ) ORDER BY bp.sort_order`,[round,person,sex])).rows.map(row=>({code:String(row.code),name:String(row.name),category:row.category as 'indoor'|'outdoor'})):[]
  const bounds=(await c.query("SELECT min((s.start_at AT TIME ZONE 'Asia/Shanghai')::date)::text AS first,max((s.start_at AT TIME ZONE 'Asia/Shanghai')::date)::text AS last FROM fitness.sessions s WHERE s.start_at>=($1::date::timestamp AT TIME ZONE 'Asia/Shanghai') AND ($2::uuid IS NULL OR s.round_id=$2) AND "+sessionEligibility('$3')+scope+projectScope('$4','$5','$6','$3'),[today,round,person,itemCode,wholeOnly,windowId])).rows[0]
  const initial=chosen|| (month?month+'-01':changing?current!.date:String(bounds.first||today)),currentMonth=month||initial.slice(0,7),from=currentMonth+'-01'
  const d=new Date(from+'T00:00:00Z');d.setUTCMonth(d.getUTCMonth()+1);const to=d.toISOString().slice(0,10)
  // 日历汇总按学生本人可见项目（性别）计算名额；未配置项目的旧场次仍用整场余量。
  const summaries=(await c.query(`
    SELECT (s.start_at AT TIME ZONE 'Asia/Shanghai')::date::text AS date,
      bool_or(s.state='open' AND (s.booking_open_at IS NULL OR s.booking_open_at<=statement_timestamp()) AND
        CASE WHEN s.booking_deadline>statement_timestamp() THEN v.remaining>0
             ELSE s.end_at>statement_timestamp() AND v.backfill>0 END) AS available,
      bool_or(s.state='open' AND (s.booking_open_at IS NULL OR s.booking_open_at<=statement_timestamp())
        AND s.booking_deadline>statement_timestamp() AND v.remaining<=0) AS full,
      bool_or(s.state='paused') AS paused
    FROM fitness.sessions s JOIN fitness.session_attendance a ON a.session_id=s.id
    LEFT JOIN LATERAL (
      SELECT count(*)::int AS item_count,coalesce(sum(sia.remaining),0)::bigint AS remaining,coalesce(sum(sia.backfill_remaining),0)::bigint AS backfill
      FROM fitness.session_items si
      JOIN fitness.session_item_attendance sia ON sia.session_id=si.session_id AND sia.item_code=si.item_code
      JOIN fitness.booking_projects bp ON bp.code=si.item_code
      WHERE si.session_id=s.id AND (bp.sex='all' OR bp.sex=$5) AND ($6::text IS NULL OR si.item_code=$6)
    ) vis ON true
    LEFT JOIN LATERAL (SELECT count(*)::int AS item_count FROM fitness.session_items si WHERE si.session_id=s.id) anyitem ON true
    CROSS JOIN LATERAL (SELECT CASE WHEN anyitem.item_count>0 THEN coalesce(vis.remaining,0) ELSE a.remaining END AS remaining,
      CASE WHEN anyitem.item_count>0 THEN coalesce(vis.backfill,0) ELSE a.backfill_remaining END AS backfill) v
    WHERE s.start_at>=($1::date::timestamp AT TIME ZONE 'Asia/Shanghai') AND s.start_at<($2::date::timestamp AT TIME ZONE 'Asia/Shanghai')
      AND ($3::uuid IS NULL OR s.round_id=$3) AND ${sessionEligibility('$4')}${scope}${projectScope('$6','$7','$8','$4')}
    GROUP BY (s.start_at AT TIME ZONE 'Asia/Shanghai')::date ORDER BY date`,[from,to,round,person,sex,itemCode,wholeOnly,windowId])).rows
  const selected=chosen||String(summaries.find(r=>String(r.date)>=today)?.date||summaries[0]?.date||initial)
  const tomorrow=new Date(selected+'T00:00:00Z');tomorrow.setUTCDate(tomorrow.getUTCDate()+1)
  const filter=" WHERE s.start_at>=($1::date::timestamp AT TIME ZONE 'Asia/Shanghai') AND s.start_at<($2::date::timestamp AT TIME ZONE 'Asia/Shanghai') AND ($3::uuid IS NULL OR s.round_id=$3) AND "+sessionEligibility('$4')+scope+projectScope('$5','$6','$7','$4')+(period==='all'?'':" AND extract(hour FROM s.start_at AT TIME ZONE 'Asia/Shanghai')"+(period==='am'?'<12':'>=12'))
  const args=[selected,tomorrow.toISOString().slice(0,10),round,person,itemCode,wholeOnly,windowId],total=Number((await c.query('SELECT count(*) AS n FROM fitness.sessions s'+filter,args)).rows[0].n)
  const rows=(await c.query(sessionSelect+filter+' ORDER BY s.start_at,s.id LIMIT $8 OFFSET $9',[...args,pageSize,(page-1)*pageSize])).rows
  const active=rows.length?(await c.query(`
    SELECT b.id,b.round_id,b.session_id,s.is_retest,s.start_at,s.end_at,
      ARRAY(SELECT item_code FROM fitness.booking_items WHERE booking_id=b.id) AS item_codes
    FROM fitness.booking_lifecycle b JOIN fitness.sessions s ON s.id=b.session_id
    WHERE b.student_id=$1 AND ${activeBookingFilter} AND s.end_at>statement_timestamp()
    ORDER BY s.start_at,b.id`,[person])).rows:[]
  return {projectOptions,...(project?{projectName:project.name}:{}),...(changing?{originalSlotId:current!.slotId}:{}),items:rows.map(r=>{
    const usage=itemUsage(r)
    const projectMode=usage.length>0
    const sameSlot=active.find(b=>b.session_id===r.id)
    const sameRound=active.filter(b=>b.round_id===r.round_id&&!b.is_retest)
    const known=projectMode?sameSlot:sameRound[0]
    const option=project||(requestedWindow?findBookingProject(usage[0]?.code):null)
    const duplicate=option?active.find(b=>{
      if(b.id===requested)return false
      if(b.round_id!==r.round_id||Boolean(b.is_retest)!==Boolean(r.is_retest))return false
      const codes=Array.isArray(b.item_codes)?b.item_codes:[]
      return codes.includes(option.code)||(!r.is_retest&&!codes.length)
    }):undefined
    const overlap=active.find(b=>b.id!==requested&&b.session_id!==r.id&&millis(b.start_at)<millis(r.end_at)&&millis(r.start_at)<millis(b.end_at))
    const sameRoundWhole=!projectMode&&!changing?known:undefined
    const blocked=duplicate||overlap||sameRoundWhole
    const blockReason=sameSlot?'已预约此时段'
      :duplicate?((duplicate.item_codes as unknown[])?.length?'本轮已预约该项目，请先改约或取消':'本轮已有整场预约，请先改约或取消')
      :overlap?'与已有预约时间重叠'
      :sameRoundWhole?'本轮已有预约，请先改约或取消':''
    // 复用既有场次计算，只把当前项目的名额传给它。
    const view=slot(option?{...r,item_usage:usage.filter(item=>item.code===option.code)}:r,now,sex)
    return {...view,title:String(r.title),roundName:String(r.round_name),
      activeBookingId:String(known?.id||''),blockedBookingId:String(blocked?.id||''),blockReason}
  }),calendar:summaries.map(r=>({date:String(r.date),remaining:r.available?1:0,status:r.available?'open':r.full?'full':r.paused?'paused':'closed'})),months:{first:String(bounds.first||from).slice(0,7),last:String(bounds.last||from).slice(0,7)},date:selected,page,pageSize,total,booking:current,bookingId:changing?requested:''}
 })
}}
