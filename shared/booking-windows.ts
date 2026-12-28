export interface BookingWindowInput {
  id?: string
  version?: number
  title: string
  roundId: string
  campus: string
  startAt: string
  endAt: string
  bookingDeadline: string
  capacity: number
  state: 'open' | 'closed'
}

export interface BookingWindow extends BookingWindowInput {
  id: string
  version: number
  remaining: number
  reserved: boolean
  blockedWindowId?: string
  canReserve: boolean
  canCancel: boolean
}
