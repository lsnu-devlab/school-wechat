import { routes } from './navigation'

export function showBookingConflict(message: string, bookingId?: string, onContinue?: () => void) {
  wx.showModal({
    title: '无法预约',
    content: message,
    confirmText: '查看预约',
    cancelText: '继续选',
    success: result => {
      if (result.confirm) wx.navigateTo({
        url: bookingId ? routes.booking + '?id=' + encodeURIComponent(bookingId) : routes.bookings,
      })
      else if (result.cancel) onContinue?.()
    },
  })
}
