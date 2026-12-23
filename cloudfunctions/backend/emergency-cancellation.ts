import { BusinessError } from '../core/errors'
import { hash } from './crypto'
import { lockSessions, type SqlClient } from './sql'
import { bad, object, text, uuid, date } from './validation'
import { isCampus } from '../../shared/campus'

export async function emergencyCancellation(c:SqlClient, actorId:string, input:unknown, confirm:boolean) {
  const q=object(input)
  const reason=text(q.reason,200)
  let mode:'campus'|'sessions',ids:string[]=[],campus='',day=''
  if(q.campus!==undefined||q.date!==undefined){
    // 按校区范围停办：限定到该校区的某一个自然日（上海时间），只处理尚未关闭的场次；不跨日期、不影响其他校区。
    if(!isCampus(q.campus))bad('请选择校区')
    if(q.sessionIds!==undefined)bad('按校区停办时不能同时提交场次')
    campus=q.campus
    day=date(q.date)
    mode='campus'
  }else{
    if(!Array.isArray(q.sessionIds)||!q.sessionIds.length||q.sessionIds.length>100)bad('请选择 1 至 100 个场次')
    ids=[...new Set(q.sessionIds.map(value=>uuid(value).toLowerCase()))].sort()
    mode='sessions'
  }
  const requestId=confirm?uuid(q.requestId):''
  const expected=confirm?text(q.token,64):''
  const fingerprint=hash(JSON.stringify(mode==='campus'?['campus',campus,day,reason,expected]:[ids,reason,expected]))
  if(confirm){
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[actorId+':emergency:'+requestId])
    const previous=(await c.query("SELECT request_hash,response FROM fitness.idempotency_requests WHERE account_id=$1 AND operation='emergency' AND request_id=$2",[actorId,requestId])).rows[0]
    if(previous){
      if(previous.request_hash!==fingerprint)bad('同一次确认的内容已改变，请重新预览')
      return previous.response
    }
  }
  if(mode==='campus'){
    // 在幂等重放检查之后再按当前数据解析目标场次；首次确认时若与预览后数据不一致由 token 校验返回 VERSION_CONFLICT。
    const rows=(await c.query("SELECT id FROM fitness.sessions WHERE campus=$1 AND (start_at AT TIME ZONE 'Asia/Shanghai')::date=$2::date AND state IN ('open','paused') ORDER BY id",[campus,day])).rows
    if(!rows.length)throw new BusinessError('NOT_FOUND','该校区该日期没有可停办的场次')
    ids=rows.map(row=>String(row.id))
  }
  await lockSessions(c,ids)
  const sessions=(await c.query('SELECT id,title,version FROM fitness.sessions WHERE id=ANY($1::uuid[]) ORDER BY id',[ids])).rows
  if(sessions.length!==ids.length)throw new BusinessError('NOT_FOUND','部分场次已不存在')
  const bookings=(await c.query(`SELECT b.id,b.version,b.student_id FROM fitness.booking_lifecycle b
    WHERE b.session_id=ANY($1::uuid[]) AND b.effective_status='reserved' ORDER BY b.id`,[ids])).rows
  const token=hash(JSON.stringify([actorId,reason,sessions,bookings]))
  const result={token,sessionCount:ids.length,bookingCount:bookings.length,studentCount:new Set(bookings.map(b=>b.student_id)).size}
  if(!confirm)return result
  const stale=()=>new BusinessError('VERSION_CONFLICT','预约或场次已变化，请重新预览')
  if(token!==expected)throw stale()
  const bookingIds=bookings.map(b=>b.id)
  const updated=await c.query(`UPDATE fitness.bookings b SET status='cancelled',updated_at=statement_timestamp(),version=b.version+1
    FROM fitness.booking_lifecycle l WHERE b.id=l.id AND b.id=ANY($1::uuid[]) AND b.version=l.version
    AND b.status='reserved' AND l.effective_status='reserved' RETURNING b.id`,[bookingIds])
  if(updated.rows.length!==bookingIds.length)throw stale()
  await c.query("UPDATE fitness.sessions SET state='closed',updated_at=statement_timestamp(),version=version+1 WHERE id=ANY($1::uuid[])",[ids])
  await c.query(`INSERT INTO fitness.booking_events(id,booking_id,actor_id,action,from_session_id,to_session_id,details)
    SELECT gen_random_uuid(),id,$2,'cancel',session_id,session_id,$3 FROM fitness.bookings WHERE id=ANY($1::uuid[])`,
    [bookingIds,actorId,JSON.stringify({reason:'emergency',message:reason,requestId})])
  await c.query(`INSERT INTO fitness.admin_events(id,actor_id,action,target_id)
    SELECT gen_random_uuid(),$2,'emergency_cancel',id FROM fitness.sessions WHERE id=ANY($1::uuid[])`,[ids,actorId])
  await notifyCancelledBookings(c,actorId,bookingIds,reason,true)
  await c.query(`INSERT INTO fitness.idempotency_requests(account_id,operation,request_id,request_hash,response,expires_at)
    VALUES($1,'emergency',$2,$3,$4,clock_timestamp()+interval '7 days')`,[actorId,requestId,fingerprint,JSON.stringify(result)])
  return result
}

export async function notifyCancelledBookings(c:SqlClient,actorId:string,bookingIds:unknown[],reason:string,emergency:boolean){
  // 每个学生一条学校消息，最终状态和消息在同一事务内提交。
  await c.query(`WITH affected AS (
      SELECT b.student_id,string_agg(to_char(s.start_at AT TIME ZONE 'Asia/Shanghai','MM-DD HH24:MI')||'「'||s.title||'」','、' ORDER BY s.start_at,s.id) AS titles
      FROM fitness.bookings b JOIN fitness.sessions s ON s.id=b.session_id WHERE b.id=ANY($1::uuid[]) GROUP BY b.student_id
    ), notices AS (
      INSERT INTO fitness.notifications(id,title,body,category,audience,status,created_by,published_at,event_type,destination)
      SELECT gen_random_uuid(),$4,'您预约的'||titles||'已取消。'||$3||'。请选择其他开放场次重新预约。',
        'booking','students','published',$2,statement_timestamp(),'booking',
        jsonb_build_object('page','sessions','action','rebook','studentId',student_id) FROM affected
      RETURNING id,destination
    ) INSERT INTO fitness.notification_receipts(notice_id,account_id)
      SELECT n.id,sb.account_id FROM notices n JOIN fitness.student_bindings sb ON sb.student_id=(n.destination->>'studentId')::uuid
      JOIN fitness.accounts a ON a.id=sb.account_id WHERE sb.revoked_at IS NULL AND NOT a.disabled AND a.provider_scope=(SELECT provider_scope FROM fitness.accounts WHERE id=$2)`,
    [bookingIds,actorId,reason,emergency?'体测场次停办，请重新预约':'体测预约已取消，请重新预约'])
}
