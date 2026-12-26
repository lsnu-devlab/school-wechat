import type { AdminBooking, AdminSession } from './models'
import { invalidateResource } from '../utils/resource'
import { getErrorMessage } from '../services/service-error'
import { bookingStatusText } from './labels'
export { stateText } from './labels'
export function bookingView(booking: AdminBooking, sessions: AdminSession[]) {
  const session = sessions.find((item) => item.id === booking.sessionId)
  return {
    ...booking,
    statusText: bookingStatusText(booking),
    checkedInText: booking.checkedInAt
      ? new Date(booking.checkedInAt).toLocaleString('zh-CN', { hour12: false })
      : '暂无签到记录',
    tone:
      booking.status === 'completed'
        ? 'success'
        : booking.status === 'reserved'
          ? 'warning'
          : 'primary',
    session,
    canCheckin:
      booking.status === 'reserved' &&
      !!session &&
      session.state === 'open' &&
      Date.now() >=
        new Date(session.date + 'T' + session.startTime).getTime() &&
      Date.now() < new Date(session.date + 'T' + session.endTime).getTime(),
  }
}
const disposed = new WeakSet<object>()
export function retire(owner: object) {
  disposed.add(owner)
  invalidateResource(owner)
}
export function isActive(owner: object) {
  return !disposed.has(owner)
}
interface ActionOwner {
  data: { busy: boolean }
  setData(value: Record<string, unknown>): void
}
export async function runAction<T>(
  owner: ActionOwner,
  request: () => Promise<T>,
  apply: (value: T) => void,
): Promise<void> {
  if (owner.data.busy || disposed.has(owner)) return
  invalidateResource(owner)
  owner.setData({ busy: true, actionError: '' })
  try {
    const value = await request()
    if (!disposed.has(owner)) apply(value)
  } catch (error) {
    if (!disposed.has(owner))
      owner.setData({ actionError: getErrorMessage(error), dialog: false })
  } finally {
    if (!disposed.has(owner)) owner.setData({ busy: false })
  }
}
