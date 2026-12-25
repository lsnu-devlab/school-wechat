import type { SqlClient, Row } from './sql'
import { millis } from './sql'
import type { AdminStudent, AdminBooking, AdminSession } from '../../miniprogram/admin/models'
import type { Booking, TestSlot, FitnessReport, TestItem } from '../../miniprogram/models/fitness'
import { shanghaiDay } from './validation'
import { isSchool, type AccessContext } from '../../shared/access'
import { checkInDeadline, studentCancellationLimit } from '../../shared/booking'
import { bookingProjectName } from '../../shared/booking-projects'
export interface Actor { accountId: string; studentId?: string; roles: string[]; access?: AccessContext }
export function systemAdministrator(actor:Actor){if(!actor.roles.includes('super_administrator'))throw new BusinessError('FORBIDDEN','需要系统管理员权限')}
export function administrator(actor: Actor) {
  if (!isSchool(actor.roles)) throw new BusinessError('FORBIDDEN','需要学校管理员权限')
}
export function checkinStaff(actor: Actor) {
  if (!isSchool(actor.roles) && (actor.roles.includes('college_administrator') || !actor.roles.includes('checkin_staff'))) throw new BusinessError('FORBIDDEN','需要签到权限')
}
export function studentId(actor: Actor) {
  if(actor.access?.level==='college')throw new BusinessError('FORBIDDEN','学院账号不能使用学生个人数据入口')
  if (!actor.studentId) throw new BusinessError('STUDENT_NOT_BOUND','请联系管理员核实学生账号')
  return actor.studentId
}
import { BusinessError } from '../core/errors'
export function student(row: Row): AdminStudent {
  return {major:String(row.major||''),id:String(row.id),studentNo:String(row.student_no),name:String(row.name),college:String(row.college),
    className:String(row.class_name),campus:String(row.campus||''),sex:row.sex as AdminStudent['sex'],collegeYear:Number(row.college_year) as AdminStudent['collegeYear']}
}
const clockTime = (value: unknown) => new Date(millis(value)+8*3600000).toISOString().slice(11,16)
const dateKey = (value: unknown) => shanghaiDay(millis(value))
const states: Record<string,string> = {reserved:'已预约',checked_in:'已签到',cancelled:'已取消',absent:'未到场',withdrawn:'已放弃'}
export const sessionSelect = "SELECT s.*,ARRAY(SELECT college_id FROM fitness.session_colleges sc WHERE sc.session_id=s.id ORDER BY college_id) AS college_ids,r.name AS round_name,a.occupied_count,a.checked_in_count,a.remaining,a.backfill_remaining FROM fitness.sessions s JOIN fitness.test_rounds r ON r.id=s.round_id JOIN fitness.session_attendance a ON a.session_id=s.id"
export function adminSession(row: Row): AdminSession {
  return {id:String(row.id),roundId:String(row.round_id),version:Number(row.version),title:String(row.title),date:dateKey(row.start_at),
    collegeIds:row.college_ids as string[],collegeYears:row.college_years as number[],bookingOpenAt:row.booking_open_at?new Date(millis(row.booking_open_at)+8*3600000).toISOString().slice(0,16):null,
    startTime:clockTime(row.start_at),endTime:clockTime(row.end_at),location:String(row.location),campus:String(row.campus||''),
    capacity:Number(row.capacity),state:row.state as AdminSession['state'],
    cancelUntil:new Date(millis(row.cancel_until)+8*3600000).toISOString().slice(0,16),
    bookingDeadline:new Date(millis(row.booking_deadline)+8*3600000).toISOString().slice(0,16),
    checkInDeadline:new Date(checkInDeadline(millis(row.start_at),millis(row.end_at))+8*3600000).toISOString().slice(0,16),
    booked:Number(row.occupied_count),checkedIn:Number(row.checked_in_count),entered:0,completed:0}
}
export function slot(row: Row, now: number): TestSlot {
  const notOpen=!!row.booking_open_at&&now<millis(row.booking_open_at)
  const start=millis(row.start_at),end=millis(row.end_at),pastDeadline=now>=millis(row.booking_deadline)
  const remaining=pastDeadline?Number(row.backfill_remaining):Number(row.remaining)
  const status = notOpen || row.state === 'closed' || now>=end || (pastDeadline&&remaining<=0) ? 'closed' :
    row.state === 'paused' ? 'paused' : remaining<=0 ? 'full' : 'open'
  const backfill=pastDeadline&&status==='open'
  return {id:String(row.id),roundId:String(row.round_id),date:dateKey(row.start_at),
    time:clockTime(row.start_at)+'—'+clockTime(row.end_at),location:String(row.location),campus:String(row.campus||''),
    startAt:new Date(millis(row.start_at)).toISOString(),endAt:new Date(millis(row.end_at)).toISOString(),
    cancelUntil:new Date(millis(row.cancel_until)).toISOString(),remaining: status==='closed'&&pastDeadline?0:remaining,
    capacity:Number(row.capacity),status,backfill,statusText:notOpen?'预约尚未开放':{closed:'预约已截止',paused:'暂停预约',full:'已约满',open:backfill?'可补位':'可预约'}[status],
    bookingDeadline:new Date(millis(row.booking_deadline)).toISOString(),checkInDeadline:new Date(checkInDeadline(start,end,backfill?now:undefined)).toISOString()}
}
export const bookingSelect = `SELECT b.*,s.start_at,s.end_at,s.cancel_until,s.location,r.name AS round_name,
  CASE WHEN b.status='cancelled' THEN (SELECT e.details->>'message' FROM fitness.booking_events e WHERE e.booking_id=b.id AND e.action='cancel' AND e.details->>'reason'='emergency' LIMIT 1) END AS emergency_reason,
  (SELECT count(*) FROM fitness.bookings c WHERE c.student_id=b.student_id AND c.round_id=b.round_id AND c.cancel_reason='student') AS cancel_count
  FROM fitness.booking_lifecycle b JOIN fitness.sessions s ON s.id=b.session_id JOIN fitness.test_rounds r ON r.id=b.round_id`
export const activeBookingFilter = "b.effective_status IN ('reserved','checked_in','entered')"
export function booking(row: Row, now: number, decrypt: (value:string)=>string): Booking {
  const start=millis(row.start_at)
  const deadline=millis(row.checkin_deadline ?? checkInDeadline(start,millis(row.end_at),row.backfill_at?millis(row.backfill_at):undefined))
  const status=(row.effective_status ?? row.status) as Booking['status']
  const timedOut=(row.effective_cancel_reason ?? row.cancel_reason)==='timeout'
  const reserved=status==='reserved', before=now<millis(row.cancel_until)
  const remaining=row.cancel_count===undefined?undefined:Math.max(0,studentCancellationLimit-Number(row.cancel_count))
  return {id:String(row.id),slotId:String(row.session_id),roundName:String(row.round_name),
    date:dateKey(row.start_at),time:clockTime(row.start_at)+'—'+clockTime(row.end_at),location:String(row.location),
    status,statusText:timedOut?'超时取消':states[status] || '状态异常',
    ...(row.emergency_reason?{emergencyReason:String(row.emergency_reason)}:{}),
    ...(timedOut?{cancelReason:'timeout' as const}:{}),
    ...(remaining!==undefined?{cancelRemaining:remaining}:{}),
    startAt:new Date(start).toISOString(),checkInDeadline:new Date(deadline).toISOString(),
    credential:reserved && row.credential_ciphertext ? decrypt(String(row.credential_ciphertext)) : '',
    notice:timedOut?'':reserved?'请在签到截止前向现场教师出示预约码。':'请以当前预约状态为准',
    actions:{cancel:reserved&&before&&remaining!==0,reschedule:reserved&&before,abandon:reserved&&now>=start&&now<deadline}}
}
export async function adminBooking(client: SqlClient, row: Row, decrypt?: (value: string) => string, personRow?: Row): Promise<AdminBooking> {
  const person=personRow||(await client.query('SELECT * FROM fitness.students WHERE id=$1',[row.student_id])).rows[0]
  const status=(row.effective_status ?? row.status) as AdminBooking['status']
  const itemCode=row.item_code?String(row.item_code):undefined
  return {id:String(row.id),sessionId:String(row.session_id),student:student(person),
    credential:status!=='cancelled' && decrypt && row.credential_ciphertext ? decrypt(String(row.credential_ciphertext)) : '',
    status,version:Number(row.version),
    ...(itemCode?{itemCode,itemName:bookingProjectName(itemCode)}:{}),
    ...(row.checked_in_at?{checkedInAt:new Date(millis(row.checked_in_at)).toISOString()}: {})}
}
const names:Record<string,string>={height:'身高',weight:'体重',vital:'肺活量',sprint:'50 米跑',reach:'坐位体前屈',jump:'立定跳远',pullup:'引体向上',situp:'1 分钟仰卧起坐',run800:'800 米跑',run1000:'1000 米跑'}
export async function report(client:SqlClient,row:Row,preloadedItems?:Row[]):Promise<FitnessReport>{
  const raw=preloadedItems||(await client.query('SELECT * FROM fitness.report_items WHERE report_id=$1 ORDER BY item_code',[row.id])).rows
  const items:TestItem[]=raw.map(x=>({id:String(x.item_code),name:names[String(x.item_code)]||String(x.item_code),
    value:x.measured_value===null?null:Number(x.measured_value),unit:x.unit==='s'?'秒':x.unit==='count'?'次':String(x.unit),
    ...(x.review_score!==null&&x.review_score!==undefined?{scoreSource:'school_review' as const,reviewReason:String(x.review_reason),reviewBonus:Number(x.review_bonus)}:{}),
    score:x.review_score!=null?Number(x.review_score):x.score===null?null:Number(x.score),status:x.status as TestItem['status'],
    statusText:({measured:'已测量',missing:'缺测',exempt:'免测',pending:'待核分'} as Record<string,string>)[String(x.status)]}))
  const start=Number(row.academic_year_start)
  return {id:String(row.id),academicYear:start+'—'+(start+1),batch:String(row.batch_name),date:String(row.test_date).slice(0,10),
    totalScore:row.total_score===null?null:Number(row.total_score),grade:row.grade?String(row.grade):'待评定',
    source:row.source === 'exempt' ? 'exempt' : 'import',scoringVersion:String(row.scoring_version),
    updatedAt:new Date(millis(row.updated_at)).toISOString(),sex:row.sex_snapshot as FitnessReport['sex'],
    collegeYear:Number(row.college_year_snapshot) as FitnessReport['collegeYear'],items}
}
export const reportSelect="SELECT f.*,b.name AS batch_name,b.academic_year_start,b.test_date::text AS test_date FROM fitness.fitness_reports f JOIN fitness.result_batches b ON b.id=f.batch_id"
