import {BusinessError} from '../core/errors'
import {studentId,checkinStaff,student,type Actor} from './models'
import {staffCampus} from './access'
import {transaction,dbNow,millis,type SqlPool} from './sql'
import {uuid,text,integer,shanghaiDay} from './validation'
import {hash,createCrypto} from './crypto'

export function windowAdmission(pool:SqlPool,crypto:ReturnType<typeof createCrypto>) {
 return async(actor:Actor,group:string,action:string,args:unknown[])=>{
  if(group==='appointment'&&action==='getWindowAdmission'){
   const person=studentId(actor),id=uuid(args[0])
   return transaction(pool,async c=>{
    const row=(await c.query('SELECT h.*,w.start_at,w.end_at,w.state,w.title,w.campus,w.round_id FROM fitness.booking_window_reservations h JOIN fitness.booking_windows w ON w.id=h.window_id WHERE h.window_id=$1 AND h.student_id=$2 FOR UPDATE OF h',[id,person])).rows[0]
    if(!row||row.cancelled_at)throw new BusinessError('NOT_FOUND','场次预约不存在或已取消')
    if(!row.credential_ciphertext){
     const credential=crypto.issuer.credential(),value='W:'+credential.value
     row.credential_ciphertext=crypto.seal(value)
     await c.query('UPDATE fitness.booking_window_reservations SET credential_hash=$1,credential_ciphertext=$2 WHERE admission_id=$3',
       [hash(value),row.credential_ciphertext,row.admission_id])
    }
    const now=await dbNow(c)
    return {id:String(row.admission_id),windowId:String(row.window_id),title:String(row.title),campus:String(row.campus),
      startAt:new Date(millis(row.start_at)).toISOString(),endAt:new Date(millis(row.end_at)).toISOString(),
      credential:crypto.open(String(row.credential_ciphertext)),checkedIn:!!row.checked_in_at,
      usable:!row.checked_in_at&&row.state==='open'&&now>=millis(row.start_at)&&now<millis(row.end_at)}
   })
  }
  if(!['checkin','admin'].includes(group)||!['findCredential','changeBooking'].includes(action))return null
  checkinStaff(actor)
  const value=text(args[0],256),campus=staffCampus(actor)
  const short=action==='findCredential'&&/^[0-9a-f]{10}$/i.test(value)
  if(action==='findCredential'&&!value.startsWith('W:')&&!short)return null
  return transaction(pool,async c=>{
   if(short){
    const matches=(await c.query("SELECT admission_id AS id FROM fitness.booking_window_reservations WHERE left(replace(admission_id::text,'-',''),10)=$1 UNION ALL SELECT id FROM fitness.bookings WHERE left(replace(id::text,'-',''),10)=$1 LIMIT 2",[value.toLowerCase()])).rows
    if(matches.length>1)throw new BusinessError('INVALID_ARGUMENT','预约短码重复，请扫描二维码核验')
   }
   const row=(await c.query('SELECT h.*,w.title,w.campus,w.start_at,w.end_at,w.state FROM fitness.booking_window_reservations h JOIN fitness.booking_windows w ON w.id=h.window_id WHERE '+
      (short?"left(replace(h.admission_id::text,'-',''),10)=$1":action==='findCredential'?'h.credential_hash=$1':'h.admission_id=$1')+' FOR UPDATE OF h',
      [short?value.toLowerCase():action==='findCredential'?hash(value):uuid(value)])).rows[0]
   if(!row){if(action==='changeBooking'||short)return null;throw new BusinessError('NOT_FOUND','入场码无效或已更新')}
   if(campus&&row.campus!==campus)throw new BusinessError('NOT_FOUND','入场码不属于负责校区')
   if(row.cancelled_at)throw new BusinessError('BOOKING_STATE_CONFLICT','一级预约已取消')
   const now=await dbNow(c)
   if(action==='changeBooking'){
    if(args[1]!=='checkin')throw new BusinessError('INVALID_ARGUMENT','请从一级场次取消预约')
    if(!row.checked_in_at){
     if(Number(row.admission_version)!==integer(args[2]))throw new BusinessError('VERSION_CONFLICT','预约已更新，请重新扫码')
     if(row.state!=='open')throw new BusinessError('SESSION_UNAVAILABLE','一级场次未开放')
     if(now<millis(row.start_at)||now>=millis(row.end_at))throw new BusinessError('CHECKIN_OUTSIDE_WINDOW','不在一级入场时段内')
     await c.query('UPDATE fitness.booking_window_reservations SET checked_in_at=$1,checked_in_by=$2,admission_version=admission_version+1 WHERE admission_id=$3',
       [new Date(now),actor.accountId,row.admission_id])
     row.checked_in_at=new Date(now);row.admission_version=Number(row.admission_version)+1
    }
   }
   const person=(await c.query('SELECT * FROM fitness.students WHERE id=$1',[row.student_id])).rows[0]
   const clock=(v:unknown)=>new Date(millis(v)+8*3600000).toISOString().slice(11,16)
   return {id:String(row.admission_id),sessionId:String(row.window_id),student:student(person),credential:'',
    status:row.checked_in_at?'checked_in':'reserved',version:Number(row.admission_version),
    ...(row.checked_in_at?{checkedInAt:new Date(millis(row.checked_in_at)).toISOString()}:{}),
    admissionSession:{id:String(row.window_id),title:String(row.title),date:shanghaiDay(millis(row.start_at)),
      startTime:clock(row.start_at),endTime:clock(row.end_at),location:String(row.campus),state:row.state,
      capacity:0,booked:0,checkedIn:0,entered:0,completed:0,version:1,bookingDeadline:'',checkInDeadline:'',}}
  })
 }
}
