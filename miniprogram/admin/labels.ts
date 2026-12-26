import type { BookingStatus } from '../models/fitness'
import { isSigned } from './attendance'

const statusText: Record<BookingStatus, string> = {
  reserved: '待签到',
  checked_in: '已签到',
  entered: '已签到',
  completed: '已签到',
  cancelled: '已取消',
  absent: '未到场',
  withdrawn: '已放弃',
}
export function bookingStatusText(booking: { status: BookingStatus; checkedInAt?: string | null }): string {
  return isSigned(booking.status, booking.checkedInAt) ? '已签到' : statusText[booking.status]
}

export const stateText = { open: '开放中', paused: '已暂停', closed: '已关闭' }
