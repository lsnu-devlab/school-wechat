import type { BookingWindow, BookingWindowInput } from '../../../shared/booking-windows'
import { callCloud } from './cloud-client'

export const bookingWindowAdmin = {
  page(page: number, campus?:string) {
    return callCloud<{ items: BookingWindow[]; total: number }>('admin', 'getBookingWindowPage', [{ page, pageSize: 20, ...(campus?{campus}:{}) }])
  },
  save(input: BookingWindowInput) {
    return callCloud<BookingWindow>('admin', 'saveBookingWindow', [input])
  },
}
