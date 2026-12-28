import type { TestSlot, Booking } from '../models/fitness'
export function formatShanghaiDateTime(value:string):string {
  const normalized=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(value)?value+'+08:00':value
  const time=Date.parse(normalized)
  return Number.isFinite(time)?new Date(time+8*3600000).toISOString().slice(0,16).replace('T',' '):'—'
}
export function dateOptions(slots: Pick<TestSlot,'date'>[]) {
  return slots.filter((slot, index, rows) => rows.findIndex(row => row.date === slot.date) === index).map(slot => {
    const date = new Date(slot.date + 'T12:00:00')
    return { value: slot.date, day: slot.date.slice(5).replace('-', '/'), week: '周' + '日一二三四五六'[date.getDay()] }
  })
}
export function requestId(): string { return Date.now().toString(36) + Math.random().toString(36).slice(2, 10) }
export function toDateKey(timestamp: number): string {
  const date = new Date(timestamp)
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
}
export function dateAvailability(slots: (Pick<TestSlot,'date'|'status'|'remaining'> & {reserved?:boolean})[]): Record<string, {label:string;tone:string}> {
  const result: Record<string,{label:string;tone:string}> = {}
  for (const date of [...new Set(slots.map(slot=>slot.date))]) {
    const rows=slots.filter(slot=>slot.date===date)
    result[date]=rows.some(slot=>slot.reserved) ? {label:'已预约',tone:'held'}
      : rows.some(slot=>slot.status==='open' && slot.remaining>0) ? {label:'可约',tone:'available'}
      : rows.every(slot=>slot.status==='paused') ? {label:'暂停',tone:'paused'}
      : rows.some(slot=>slot.status==='full' || (slot.status==='open' && slot.remaining<=0)) ? {label:'约满',tone:'full'}
      : rows.some(slot=>slot.status==='paused') ? {label:'暂停',tone:'paused'} : {label:'截止',tone:'closed'}
  }
  return result
}
export function bookingPresentation(booking: Booking, now = Date.now()) {
  const hints: Record<Booking['status'],string> = {
    reserved:'请携带学生证，按预约时间到场签到', checked_in:'已签到，请按现场安排完成测试',
    entered:'已入场，请按现场安排完成测试', completed:'测试已完成，成绩发布后可在成绩页查询',
    cancelled:'预约已取消，如需参加请重新选择场次', absent:'本次未在签到时限内到场，请按学校规定办理',
    withdrawn:'本次预约已结束，再次参加请按学校规定办理',
  }
  const times=(booking.time || '').match(/\d{2}:\d{2}/g) || []
  const start=Date.parse(booking.startAt || booking.date+'T'+times[0]+'+08:00')
  const end=Date.parse(booking.checkInDeadline || booking.date+'T'+times[1]+'+08:00')
  const inWindow=Number.isFinite(start)&&Number.isFinite(end)&&now>=start&&now<end
  const shortCode=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(booking.id)?booking.id.replace(/-/g,'').slice(0,10).toUpperCase():''
  return {shortCode,statusHint:booking.cancelReason==='timeout'?'':hints[booking.status],usableCode:booking.status==='reserved' && inWindow,
    nextAction:booking.status==='completed'?'results':booking.status==='cancelled'?'book':'',
    codeStatus:booking.status==='checked_in'?'已签到，预约码已核验':booking.status==='reserved' ? (now<start?'未到预约时段，预约码暂未生效':'签到时限已到，预约码已失效') : booking.status==='entered'?'已入场，预约码不再展示':booking.status==='completed'?'本次测试已完成，预约码已失效':'本次预约已失效'}
}
/** 取消原因文案：已知值取中文，未知值（后端后续下发）原样展示，避免空显示。 */
export function cancelReasonText(reason?: string): string {
  if (!reason) return ''
  const labels: Record<string, string> = { timeout: '超时未到场' }
  return labels[reason] || reason
}
export function updateTime(): string {
  const now=new Date()
  return [now.getHours(),now.getMinutes(),now.getSeconds()].map(part=>String(part).padStart(2,'0')).join(':')
}
