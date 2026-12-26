import {BusinessError} from '../core/errors'
import {read,dbNow,millis,type SqlPool} from './sql'
import {object,integer,date,uuid,bad,shanghaiDay} from './validation'
import {booking,bookingSelect,activeBookingFilter,slot,sessionSelect,itemUsage} from './models'
import {sessionEligibility} from './colleges'
export function createSlotBrowser(pool:SqlPool,decrypt:(value:string)=>string){return async(person:string,value:unknown)=>{
 const q=object(value),page=integer(q.page,1,100000),pageSize=integer(q.pageSize,1,100),period=q.period||'all'
 if(!['all','am','pm'].includes(String(period)))bad()
 const requested=q.bookingId?uuid(q.bookingId):null,chosen=q.date?date(q.date):null,month=q.month?date(String(q.month)+'-01').slice(0,7):null
 // 补测上下文：从成绩页补考入口带原成绩 id 来选场次；补考只开放补测场次，其他时段/普通场次不出现补考选项。
 const retestReportId=q.retestReportId?uuid(q.retestReportId):null
 if(requested&&retestReportId)bad('补考与改约不能同时进行')
 return read(pool,async c=>{
  const now=await dbNow(c),today=shanghaiDay(now)
  const sexRow=(await c.query('SELECT sex FROM fitness.students WHERE id=$1',[person])).rows[0]
  const sex=sexRow&&(sexRow.sex==='male'||sexRow.sex==='female')?sexRow.sex as 'male'|'female':null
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
  const original=(await c.query(bookingSelect+" WHERE b.student_id=$1"+(requested?' AND b.id=$2':' AND '+activeBookingFilter+' AND s.end_at>statement_timestamp()')+' ORDER BY b.created_at DESC,b.id DESC LIMIT 1',requested?[person,requested]:[person])).rows[0]
  if(requested&&!original)throw new BusinessError('NOT_FOUND','原预约不存在')
  const current=original?booking(original,now,decrypt):null,changing=!!(requested&&current?.actions.reschedule),round=changing?original.round_id:retestRound
  const bounds=(await c.query("SELECT min((s.start_at AT TIME ZONE 'Asia/Shanghai')::date)::text AS first,max((s.start_at AT TIME ZONE 'Asia/Shanghai')::date)::text AS last FROM fitness.sessions s WHERE s.start_at>=($1::date::timestamp AT TIME ZONE 'Asia/Shanghai') AND ($2::uuid IS NULL OR s.round_id=$2) AND "+sessionEligibility('$3')+scope,[today,round,person])).rows[0]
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
      WHERE si.session_id=s.id AND (bp.sex='all' OR bp.sex=$5)
    ) vis ON true
    LEFT JOIN LATERAL (SELECT count(*)::int AS item_count FROM fitness.session_items si WHERE si.session_id=s.id) anyitem ON true
    CROSS JOIN LATERAL (SELECT CASE WHEN anyitem.item_count>0 THEN coalesce(vis.remaining,0) ELSE a.remaining END AS remaining,
      CASE WHEN anyitem.item_count>0 THEN coalesce(vis.backfill,0) ELSE a.backfill_remaining END AS backfill) v
    WHERE s.start_at>=($1::date::timestamp AT TIME ZONE 'Asia/Shanghai') AND s.start_at<($2::date::timestamp AT TIME ZONE 'Asia/Shanghai')
      AND ($3::uuid IS NULL OR s.round_id=$3) AND ${sessionEligibility('$4')}${scope}
    GROUP BY (s.start_at AT TIME ZONE 'Asia/Shanghai')::date ORDER BY date`,[from,to,round,person,sex])).rows
  const selected=chosen||String(summaries.find(r=>String(r.date)>=today)?.date||summaries[0]?.date||initial)
  const tomorrow=new Date(selected+'T00:00:00Z');tomorrow.setUTCDate(tomorrow.getUTCDate()+1)
  const filter=" WHERE s.start_at>=($1::date::timestamp AT TIME ZONE 'Asia/Shanghai') AND s.start_at<($2::date::timestamp AT TIME ZONE 'Asia/Shanghai') AND ($3::uuid IS NULL OR s.round_id=$3) AND "+sessionEligibility('$4')+scope+(period==='all'?'':" AND extract(hour FROM s.start_at AT TIME ZONE 'Asia/Shanghai')"+(period==='am'?'<12':'>=12'))
  const args=[selected,tomorrow.toISOString().slice(0,10),round,person],total=Number((await c.query('SELECT count(*) AS n FROM fitness.sessions s'+filter,args)).rows[0].n)
  const rows=(await c.query(sessionSelect+filter+' ORDER BY s.start_at,s.id LIMIT $5 OFFSET $6',[...args,pageSize,(page-1)*pageSize])).rows
  const rounds=[...new Set(rows.map(r=>r.round_id))]
  // 本人本轮有效预约摘要：用于场次列表提示、二级选项目页禁用「本轮已预约」项目，以及时间重叠提示。
  // 带上当前页面可能涉及的其他轮次（改约原预约 / 补测原成绩轮次），避免跨轮次时摘要缺失。
  const activeRounds=[...new Set([...rounds,...(original?.round_id?[String(original.round_id)]:[]),...(round?[String(round)]:[])])]
  const active=activeRounds.length?(await c.query(`SELECT b.id,b.round_id,b.session_id,s.is_retest,s.start_at,s.end_at,
      (s.start_at AT TIME ZONE 'Asia/Shanghai')::date::text AS date,
      to_char(s.start_at AT TIME ZONE 'Asia/Shanghai','HH24:MI')||'—'||to_char(s.end_at AT TIME ZONE 'Asia/Shanghai','HH24:MI') AS time
    FROM fitness.booking_lifecycle b JOIN fitness.sessions s ON s.id=b.session_id
    WHERE b.student_id=$1 AND b.round_id=ANY($2::uuid[]) AND `+activeBookingFilter+` AND s.end_at>statement_timestamp()
    ORDER BY s.start_at,s.id`,[person,activeRounds])).rows:[]
  const activeIds=active.map(b=>String(b.id))
  const activeItemRows=activeIds.length?(await c.query(`SELECT bi.booking_id,bp.code,bp.name FROM fitness.booking_items bi
      JOIN fitness.booking_projects bp ON bp.code=bi.item_code
      WHERE bi.booking_id=ANY($1::uuid[]) ORDER BY bp.sort_order,bp.code`,[activeIds])).rows:[]
  const activeItems=new Map<string,{code:string;name:string}[]>()
  for(const row of activeItemRows){
    const id=String(row.booking_id),list=activeItems.get(id)||[]
    list.push({code:String(row.code),name:String(row.name)});activeItems.set(id,list)
  }
  const activeBookings=active.map(b=>({id:String(b.id),slotId:String(b.session_id),roundId:String(b.round_id),
    date:String(b.date),time:String(b.time),startAt:new Date(millis(b.start_at)).toISOString(),endAt:new Date(millis(b.end_at)).toISOString(),
    retest:!!b.is_retest,items:activeItems.get(String(b.id))||[]}))
  return {items:rows.map(r=>{
    // 项目场次：本人已在此时段有有效预约才提示「查看预约」；其他时段可继续预约尚未预约的项目。
    // 旧整场场次沿用旧规则：本轮只要已有有效预约，其他场次都回到原预约。
    const projectMode=itemUsage(r).length>0
    const activeBookingId=projectMode?(String(active.find(b=>b.session_id===r.id)?.id||'')):(String(active.find(b=>b.round_id===r.round_id&&!b.is_retest)?.id||''))
    return {...slot(r,now,sex),activeBookingId}
  }),calendar:summaries.map(r=>({date:String(r.date),remaining:r.available?1:0,status:r.available?'open':r.full?'full':r.paused?'paused':'closed'})),months:{first:String(bounds.first||from).slice(0,7),last:String(bounds.last||from).slice(0,7)},date:selected,page,pageSize,total,booking:current,bookingId:changing?requested:'',activeBookings}
 })
}}
