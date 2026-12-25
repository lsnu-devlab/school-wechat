import {BusinessError} from '../core/errors'
import {read,dbNow,type SqlPool} from './sql'
import {object,integer,date,uuid,bad,shanghaiDay} from './validation'
import {booking,bookingSelect,activeBookingFilter,slot,sessionSelect,itemUsage} from './models'
import {sessionEligibility} from './colleges'
export function createSlotBrowser(pool:SqlPool,decrypt:(value:string)=>string){return async(person:string,value:unknown)=>{
 const q=object(value),page=integer(q.page,1,100000),pageSize=integer(q.pageSize,1,100),period=q.period||'all'
 if(!['all','am','pm'].includes(String(period)))bad()
 const requested=q.bookingId?uuid(q.bookingId):null,chosen=q.date?date(q.date):null,month=q.month?date(String(q.month)+'-01').slice(0,7):null
 return read(pool,async c=>{
  const now=await dbNow(c),today=shanghaiDay(now)
  const sexRow=(await c.query('SELECT sex FROM fitness.students WHERE id=$1',[person])).rows[0]
  const sex=sexRow&&(sexRow.sex==='male'||sexRow.sex==='female')?sexRow.sex as 'male'|'female':null
  const original=(await c.query(bookingSelect+" WHERE b.student_id=$1"+(requested?' AND b.id=$2':' AND '+activeBookingFilter+' AND s.end_at>statement_timestamp()')+' ORDER BY b.created_at DESC,b.id DESC LIMIT 1',requested?[person,requested]:[person])).rows[0]
  if(requested&&!original)throw new BusinessError('NOT_FOUND','原预约不存在')
  const current=original?booking(original,now,decrypt):null,changing=!!(requested&&current?.actions.reschedule),round=changing?original.round_id:null
  const bounds=(await c.query("SELECT min((s.start_at AT TIME ZONE 'Asia/Shanghai')::date)::text AS first,max((s.start_at AT TIME ZONE 'Asia/Shanghai')::date)::text AS last FROM fitness.sessions s WHERE s.start_at>=($1::date::timestamp AT TIME ZONE 'Asia/Shanghai') AND ($2::uuid IS NULL OR s.round_id=$2) AND "+sessionEligibility('$3'),[today,round,person])).rows[0]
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
      AND ($3::uuid IS NULL OR s.round_id=$3) AND ${sessionEligibility('$4')}
    GROUP BY (s.start_at AT TIME ZONE 'Asia/Shanghai')::date ORDER BY date`,[from,to,round,person,sex])).rows
  const selected=chosen||String(summaries.find(r=>String(r.date)>=today)?.date||summaries[0]?.date||initial)
  const tomorrow=new Date(selected+'T00:00:00Z');tomorrow.setUTCDate(tomorrow.getUTCDate()+1)
  const filter=" WHERE s.start_at>=($1::date::timestamp AT TIME ZONE 'Asia/Shanghai') AND s.start_at<($2::date::timestamp AT TIME ZONE 'Asia/Shanghai') AND ($3::uuid IS NULL OR s.round_id=$3) AND "+sessionEligibility('$4')+(period==='all'?'':" AND extract(hour FROM s.start_at AT TIME ZONE 'Asia/Shanghai')"+(period==='am'?'<12':'>=12'))
  const args=[selected,tomorrow.toISOString().slice(0,10),round,person],total=Number((await c.query('SELECT count(*) AS n FROM fitness.sessions s'+filter,args)).rows[0].n)
  const rows=(await c.query(sessionSelect+filter+' ORDER BY s.start_at,s.id LIMIT $5 OFFSET $6',[...args,pageSize,(page-1)*pageSize])).rows
  const rounds=[...new Set(rows.map(r=>r.round_id))],active=rounds.length?(await c.query('SELECT b.id,b.round_id,b.session_id FROM fitness.booking_lifecycle b JOIN fitness.sessions s ON s.id=b.session_id WHERE b.student_id=$1 AND b.round_id=ANY($2::uuid[]) AND '+activeBookingFilter+' AND s.end_at>statement_timestamp()',[person,rounds])).rows:[]
  return {items:rows.map(r=>{
    // 项目场次：本人已在此时段有有效预约才提示「查看预约」；其他时段可继续预约尚未预约的项目。
    // 旧整场场次沿用旧规则：本轮只要已有有效预约，其他场次都回到原预约。
    const projectMode=itemUsage(r).length>0
    const activeBookingId=projectMode?(String(active.find(b=>b.session_id===r.id)?.id||'')):(String(active.find(b=>b.round_id===r.round_id)?.id||''))
    return {...slot(r,now,sex),activeBookingId}
  }),calendar:summaries.map(r=>({date:String(r.date),remaining:r.available?1:0,status:r.available?'open':r.full?'full':r.paused?'paused':'closed'})),months:{first:String(bounds.first||from).slice(0,7),last:String(bounds.last||from).slice(0,7)},date:selected,page,pageSize,total,booking:current,bookingId:changing?requested:''}
 })
}}
