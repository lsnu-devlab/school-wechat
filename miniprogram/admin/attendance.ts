import type { BookingStatus } from '../models/fitness'

// 历史入场/完测状态仅用于兼容已有记录，不作为当前签到筛选选项。
export const attendanceOptions = [
  { value: 'all', label: '全部' },
  { value: 'pending', label: '待签到' },
  { value: 'signed', label: '已签到' },
]
export function isSigned(status: BookingStatus, checkedInAt?: string | null): boolean {
  return status === 'withdrawn'
    ? Boolean(checkedInAt)
    : ['checked_in', 'entered', 'completed'].includes(status)
}
export function matchesAttendance(
  status: BookingStatus,
  filter: string,
  checkedInAt?: string | null,
): boolean {
  return (
    filter === 'all' ||
    (filter === 'pending'
      ? status === 'reserved'
      : filter === 'signed' && isSigned(status, checkedInAt))
  )
}
