import {randomUUID} from 'node:crypto'
import {isCampus} from '../../shared/campus'
import type {BookingWindow} from '../../shared/booking-windows'
import {BusinessError} from '../core/errors'
import {administrator, studentId, type Actor} from './models'
import {dbNow, lockStudent, millis, read, transaction, type Row, type SqlClient, type SqlPool} from './sql'
import {sessionEligibility} from './colleges'
import {bad, date, integer, object, shanghaiDay, text, timestamp, uuid} from './validation'

const reservedCount = `(SELECT count(*)::int FROM fitness.booking_window_reservations h
  WHERE h.window_id=w.id AND h.cancelled_at IS NULL)`
const childExists = `EXISTS (SELECT 1 FROM fitness.booking_lifecycle b
  JOIN fitness.sessions s ON s.id=b.session_id WHERE s.booking_window_id=w.id AND b.student_id=$1
  AND b.effective_status IN ('reserved','checked_in','entered'))`
const hasTimes = `EXISTS (SELECT 1 FROM fitness.sessions s JOIN fitness.session_items si ON si.session_id=s.id
  JOIN fitness.booking_projects bp ON bp.code=si.item_code WHERE s.booking_window_id=w.id AND s.state='open'
  AND s.booking_deadline>statement_timestamp() AND (bp.sex='all' OR bp.sex=st.sex) AND ${sessionEligibility('$1')})`
const overlappingWindow = `(SELECT prior.id FROM fitness.booking_window_reservations h
  JOIN fitness.booking_windows prior ON prior.id=h.window_id
  WHERE h.student_id=$1 AND h.cancelled_at IS NULL AND prior.id<>w.id
    AND prior.end_at>statement_timestamp() AND prior.start_at<w.end_at AND w.start_at<prior.end_at
  ORDER BY prior.start_at,prior.id LIMIT 1)`
const approved = `EXISTS (SELECT 1 FROM fitness.exempt_applications e
  WHERE e.student_id=$1 AND e.round_id=w.round_id AND e.status='approved')`

function dto(row:Row, now:number):BookingWindow {
  const remaining=Math.max(0,Number(row.capacity)-Number(row.occupied))
  const reserved=row.reserved===true
  return {
    ...(row.overlap_id?{blockedWindowId:String(row.overlap_id)}:{}),
    id:String(row.id),version:Number(row.version),title:String(row.title),roundId:String(row.round_id),
    campus:String(row.campus),startAt:new Date(millis(row.start_at)).toISOString(),
    endAt:new Date(millis(row.end_at)).toISOString(),bookingDeadline:new Date(millis(row.booking_deadline)).toISOString(),
    capacity:Number(row.capacity),state:row.state==='open'?'open':'closed',remaining,reserved,
    canReserve:row.state==='open'&&row.eligible===true&&row.has_times===true&&!reserved&&!row.overlap_id&&remaining>0&&now<millis(row.booking_deadline),
    canCancel:reserved&&!row.own_checked_in_at&&!row.has_child&&now<millis(row.end_at),
  }
}

export function bookingWindows(pool:SqlPool) {
  return async (actor:Actor, group:string, action:string, value:unknown) => {
    const input=object(value)
    if(group==='admin'){
      administrator(actor)
      if(action==='getWindowAdmissions')return read(pool,async c=>{
        const page=integer(input.page,1,100000),size=integer(input.pageSize,1,100)
        const campus=input.campus||null,search=input.search?text(input.search,100):''
        if(campus!==null&&!isCampus(campus))bad('请选择校区')
        const params=[campus,search]
        const filter=" FROM fitness.booking_window_reservations h JOIN fitness.booking_windows w ON w.id=h.window_id JOIN fitness.students st ON st.id=h.student_id WHERE ($1::text IS NULL OR w.campus=$1) AND ($2='' OR st.student_no ILIKE '%'||$2||'%' OR st.name ILIKE '%'||$2||'%' OR (length($2)=10 AND left(replace(h.admission_id::text,'-',''),10)=lower($2)))"
        const total=Number((await c.query('SELECT count(*) AS n'+filter,params)).rows[0].n)
        const now=await dbNow(c)
        const rows=(await c.query('SELECT h.admission_id,h.cancelled_at,h.checked_in_at,st.name,st.student_no,st.college,st.class_name,w.title,w.campus,w.start_at,w.end_at'+filter+' ORDER BY w.start_at DESC,h.admission_id LIMIT $3 OFFSET $4',[...params,size,(page-1)*size])).rows
        return {total,page,pageSize:size,items:rows.map(row=>({id:String(row.admission_id),name:String(row.name),studentNo:String(row.student_no),college:String(row.college),className:String(row.class_name),title:String(row.title),campus:String(row.campus),startAt:new Date(millis(row.start_at)).toISOString(),endAt:new Date(millis(row.end_at)).toISOString(),status:row.cancelled_at?'已取消':row.checked_in_at?'已入场':millis(row.end_at)<=now?'未入场':'已预约'}))}
      })
      if(action==='saveBookingWindow')return transaction(pool,async c=>{
        const id=input.id?uuid(input.id):randomUUID()
        const title=text(input.title,50),roundId=uuid(input.roundId),campus=input.campus
        if(!isCampus(campus))bad('请选择校区')
        const start=timestamp(input.startAt),end=timestamp(input.endAt),deadline=timestamp(input.bookingDeadline)
        if(deadline>start||start>=end||shanghaiDay(start)!==shanghaiDay(end))bad('请设置同一天内的场次起止时间和预约截止时间')
        const capacity=integer(input.capacity,1,1000)
        const state=input.state
        if(state!=='open'&&state!=='closed')bad('场次状态无效')
        const args=[id,roundId,title,campus,new Date(start),new Date(end),new Date(deadline),capacity,state]
        if(input.id){
          const row=(await c.query(`SELECT w.*, ${reservedCount} AS occupied,
            EXISTS(SELECT 1 FROM fitness.sessions s WHERE s.booking_window_id=w.id) AS has_child,
            EXISTS(SELECT 1 FROM fitness.booking_window_reservations h WHERE h.window_id=w.id) AS has_history
            FROM fitness.booking_windows w WHERE w.id=$1 FOR UPDATE`,[id])).rows[0]
          if(!row)throw new BusinessError('NOT_FOUND','一级场次不存在')
          if(Number(row.version)!==integer(input.version))throw new BusinessError('VERSION_CONFLICT','一级场次已更新，请刷新')
          if((row.has_child||row.has_history)&&(row.round_id!==roundId||row.campus!==campus||
            millis(row.start_at)!==start||millis(row.end_at)!==end))
            throw new BusinessError('CONFLICT','已有子时段或预约记录，不能修改轮次、校区和场次时间')
          if(capacity<Number(row.occupied))throw new BusinessError('CONFLICT','总名额不能少于已预约人数')
          await c.query(`UPDATE fitness.booking_windows SET round_id=$2,title=$3,campus=$4,start_at=$5,end_at=$6,
            booking_deadline=$7,capacity=$8,state=$9,version=version+1 WHERE id=$1`,args)
        }else{
          await c.query(`INSERT INTO fitness.booking_windows(id,round_id,title,campus,start_at,end_at,booking_deadline,capacity,state)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,args)
        }
        const row=(await c.query(`SELECT w.*,${reservedCount} AS occupied FROM fitness.booking_windows w WHERE w.id=$1`,[id])).rows[0]
        return dto(row,await dbNow(c))
      })
      return read(pool,async c=>{
        const page=integer(input.page,1,100000),size=integer(input.pageSize,1,100)
        const campus=input.campus||null,round=input.roundId?uuid(input.roundId):null
        if(campus!==null&&!isCampus(campus))bad('请选择校区')
        const filter=' FROM fitness.booking_windows w WHERE ($1::text IS NULL OR w.campus=$1) AND ($2::uuid IS NULL OR w.round_id=$2)'
        const params=[campus,round]
        const total=Number((await c.query('SELECT count(*) AS n'+filter,params)).rows[0].n)
        const rows=(await c.query(`SELECT w.*,${reservedCount} AS occupied`+filter+' ORDER BY w.start_at DESC,w.id LIMIT $3 OFFSET $4',[...params,size,(page-1)*size])).rows
        return {total,items:rows.map(row=>dto(row,Date.now()))}
      })
    }
    const person=studentId(actor)
    const source=`FROM fitness.booking_windows w JOIN fitness.students st ON st.id=$1 AND st.campus=w.campus
      LEFT JOIN fitness.booking_window_reservations own ON own.student_id=st.id AND own.window_id=w.id AND own.cancelled_at IS NULL`
    const fields=`w.*, own.checked_in_at AS own_checked_in_at, ${reservedCount} AS occupied, own.student_id IS NOT NULL AS reserved,
      NOT ${approved} AS eligible, ${childExists} AS has_child, ${hasTimes} AS has_times, ${overlappingWindow} AS overlap_id`
    if(action==='getBookingWindowPage')return read(pool,async c=>{
      const page=integer(input.page,1,100000),size=integer(input.pageSize,1,100)
      const view=input.view??'all'
      if(view!=='all'&&view!=='available'&&view!=='reserved'&&view!=='schedule')bad('场次列表类型无效')
      const open=`w.state='open' AND NOT ${approved}`
      const selection=view==='reserved'?'own.student_id IS NOT NULL'
        :view==='available'?`own.student_id IS NULL AND ${open}`
        :`own.student_id IS NOT NULL OR (${open})`
      const filter=` ${source} WHERE w.end_at>statement_timestamp() AND (${selection})`
      const now=await dbNow(c)
      if(view==='schedule'){
        const selected=input.date===undefined?undefined:date(input.date)
        const requestedMonth=input.month===undefined?undefined:date(String(input.month)+'-01').slice(0,7)
        const period=input.period??'all'
        if(period!=='all'&&period!=='am'&&period!=='pm')bad('时段筛选无效')
        if(selected&&requestedMonth&&selected.slice(0,7)!==requestedMonth)bad('日期与月份不一致')
        const day="(w.start_at AT TIME ZONE 'Asia/Shanghai')::date"
        const bounds=(await c.query(
          "SELECT min("+day+")::text AS first,max("+day+")::text AS last,(min("+day+") FILTER (WHERE own.student_id IS NOT NULL))::text AS reserved_day"+filter,[person])).rows[0]
        const reservedDay=bounds.reserved_day==null?null:String(bounds.reserved_day)
        const month=requestedMonth||(selected||reservedDay||String(bounds.first||shanghaiDay(now))).slice(0,7)
        const calendarRows=(await c.query(
          "SELECT "+day+"::text AS date, bool_or(own.student_id IS NOT NULL) AS reserved,"+
          " bool_or(own.student_id IS NULL AND w.booking_deadline>statement_timestamp() AND "+hasTimes+" AND "+reservedCount+"<w.capacity AND "+overlappingWindow+" IS NULL) AS available,"+
          " bool_or(w.booking_deadline>statement_timestamp() AND "+hasTimes+" AND "+reservedCount+">=w.capacity) AS full"+
          filter+" AND "+day+">=$2::date AND "+day+"<($2::date+interval '1 month') GROUP BY "+day+" ORDER BY "+day,[person,month+'-01'])).rows
        const calendar=calendarRows.map(row=>({date:String(row.date),status:row.available?'open':row.full?'full':'closed',remaining:row.available?1:0,reserved:row.reserved===true}))
        const selectedDate=selected||(reservedDay?.startsWith(month)?reservedDay:undefined)||calendar[0]?.date||month+'-01'
        const hour="extract(hour FROM w.start_at AT TIME ZONE 'Asia/Shanghai')"
        const daily=filter+" AND "+day+"=$2::date"+(period==='am'?" AND "+hour+"<12":period==='pm'?" AND "+hour+">=12":"")
        const params=[person,selectedDate]
        const total=Number((await c.query('SELECT count(*) AS n'+daily,params)).rows[0].n)
        const actualPage=Math.min(page,Math.max(1,Math.ceil(total/size)))
        const rows=(await c.query('SELECT '+fields+daily+' ORDER BY w.start_at,w.id LIMIT $3 OFFSET $4',[...params,size,(actualPage-1)*size])).rows
        return {total,page:actualPage,items:rows.map(row=>dto(row,now)),date:selectedDate,calendar,
          months:{first:String(bounds.first||month).slice(0,7),last:String(bounds.last||month).slice(0,7)}}
      }
      const total=Number((await c.query('SELECT count(*) AS n'+filter,[person])).rows[0].n)
      const rows=(await c.query('SELECT '+fields+filter+' ORDER BY w.start_at,w.id LIMIT $2 OFFSET $3',[person,size,(page-1)*size])).rows
      return {total,items:rows.map(row=>dto(row,now))}
    })
    return transaction(pool,async c=>{
      const id=uuid(input.id)
      await lockStudent(c,person)
      if(action==='rescheduleBookingWindow'){
        const target=uuid(input.targetId)
        if(target===id)bad('请选择其他一级场次')
        await c.query('SELECT id FROM fitness.booking_windows WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE',[[id,target]])
        await c.query('SELECT window_id FROM fitness.booking_window_reservations WHERE window_id=$1 AND student_id=$2 FOR UPDATE',[id,person])
        const prior=(await c.query('SELECT '+fields+' '+source+' WHERE w.id=$2',[person,id])).rows[0]
        if(!prior||!prior.reserved)throw new BusinessError('NOT_FOUND','原一级预约不存在')
        const now=await dbNow(c)
        if(prior.own_checked_in_at||now>=millis(prior.end_at))throw new BusinessError('BOOKING_STATE_CONFLICT','已入场或场次已结束，不能改约')
        if(prior.has_child)throw new BusinessError('BOOKING_STATE_CONFLICT','请先取消原场次内的项目预约，再修改一级场次')
        const next=(await c.query('SELECT '+fields+' '+source+' WHERE w.id=$2',[person,target])).rows[0]
        if(!next||next.round_id!==prior.round_id)bad('只能改约同轮次同校区的一级场次')
        const overlap=(await c.query('SELECT prior.id FROM fitness.booking_window_reservations h JOIN fitness.booking_windows prior ON prior.id=h.window_id WHERE h.student_id=$1 AND h.cancelled_at IS NULL AND h.window_id<>$2 AND prior.start_at<$3 AND $4<prior.end_at AND prior.end_at>statement_timestamp() LIMIT 1',[person,id,next.end_at,next.start_at])).rows[0]
        if(overlap)throw new BusinessError('DUPLICATE_BOOKING','目标场次与其他预约时间重叠')
        if(next.reserved||next.state!=='open'||next.eligible!==true||next.has_times!==true||now>=millis(next.booking_deadline))throw new BusinessError('SESSION_UNAVAILABLE','目标一级场次不可预约')
        if(Number(next.occupied)>=Number(next.capacity))throw new BusinessError('SESSION_FULL','目标一级场次已满')
        await c.query('UPDATE fitness.booking_window_reservations SET cancelled_at=clock_timestamp() WHERE window_id=$1 AND student_id=$2',[id,person])
        await c.query('INSERT INTO fitness.booking_window_reservations(window_id,student_id) VALUES($1,$2) ON CONFLICT(window_id,student_id) DO UPDATE SET cancelled_at=NULL,reserved_at=clock_timestamp(),credential_hash=NULL,credential_ciphertext=NULL,checked_in_at=NULL,checked_in_by=NULL,admission_version=fitness.booking_window_reservations.admission_version+1',[target,person])
        return dto((await c.query('SELECT '+fields+' '+source+' WHERE w.id=$2',[person,target])).rows[0],now)
      }
      // 串行复核同一大场次的最后一个名额。
      await c.query('SELECT id FROM fitness.booking_windows WHERE id=$1 FOR UPDATE',[id])
      await c.query('SELECT window_id FROM fitness.booking_window_reservations WHERE window_id=$1 AND student_id=$2 FOR UPDATE',[id,person])
      const get=async()=>(await c.query('SELECT '+fields+' '+source+' WHERE w.id=$2',[person,id])).rows[0]
      const row=await get(),now=await dbNow(c)
      if(!row)throw new BusinessError('NOT_FOUND','一级场次不存在或不面向你的校区')
      const view=dto(row,now)
      if(action==='reserveBookingWindow'){
        if(view.reserved)return view
        if(row.eligible!==true)throw new BusinessError('EXEMPT_STATE_CONFLICT','本轮已通过免测，无需预约')
        if(view.state!=='open'||now>=millis(row.booking_deadline))
          throw new BusinessError('BOOKING_DEADLINE_PASSED','一级预约已截止')
        if(row.has_times!==true)throw new BusinessError('SESSION_UNAVAILABLE','暂无适合你的项目时段')
        if(!view.remaining)throw new BusinessError('SESSION_FULL','一级场次名额已满')
        if(view.blockedWindowId)
          throw new BusinessError('DUPLICATE_BOOKING','该大场次与已有一级预约时间重叠',{windowId:view.blockedWindowId})
        await c.query(`INSERT INTO fitness.booking_window_reservations(window_id,student_id) VALUES($1,$2)
          ON CONFLICT(window_id,student_id) DO UPDATE SET cancelled_at=NULL,reserved_at=clock_timestamp(),credential_hash=NULL,credential_ciphertext=NULL,checked_in_at=NULL,checked_in_by=NULL,admission_version=fitness.booking_window_reservations.admission_version+1`,[id,person])
      }else{
        if(!view.reserved)return view
        if(!view.canCancel)throw new BusinessError('BOOKING_STATE_CONFLICT',
          row.has_child?'请先取消该场次内的项目预约':row.own_checked_in_at?'已入场，不能取消':'大场次已结束')
        await c.query('UPDATE fitness.booking_window_reservations SET cancelled_at=clock_timestamp() WHERE window_id=$1 AND student_id=$2',[id,person])
      }
      return dto(await get(),now)
    })
  }
}

// 校区、轮次和时间边界以 Web 保存的一级场次为准。
export async function validateChildWindow(c:SqlClient,id:string,roundId:string,campus:string,start:number,end:number) {
  const row=(await c.query('SELECT * FROM fitness.booking_windows WHERE id=$1 FOR UPDATE',[id])).rows[0]
  if(!row||row.round_id!==roundId||row.campus!==campus||start<millis(row.start_at)||end>millis(row.end_at))
    bad('项目时段须在同轮次、同校区的一级场次内')
}
