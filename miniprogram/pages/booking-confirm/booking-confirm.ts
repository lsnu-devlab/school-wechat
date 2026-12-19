import type { TestSlot, Booking, Student } from '../../models/fitness'
import { appointmentService } from '../../services/appointment.service'
import { identityService } from '../../services/identity.service'
import { loadResource, invalidateResource } from '../../utils/resource'
import { routes } from '../../utils/navigation'
import { pendingRequestId, clearPendingRequest } from '../../utils/pending-request'
import { getErrorMessage, ServiceError } from '../../services/service-error'
import { formatShanghaiDateTime } from '../../utils/booking-view'
const unloadedPages = new WeakSet<object>()
Component({
  data: { loading: true, error: '', id: '', bookingId: '', retest: false, retestReportId: '', submitting: false, submitError: '', operationId: '',
    slot: null as TestSlot | null, original: null as Booking | null, student: null as Student | null, cancelUntilText:'',checkInDeadlineText:'' },
  methods: {
    onLoad(query: Record<string, string>) {
      // retest/reportId 仅来自页面跳转参数，用于展示补测语境；createBooking 的入参仍只有 slotId 与 requestId。
      this.setData({ id: query.id || '', bookingId: query.bookingId || '', retest: query.retest === '1', retestReportId: query.reportId || '', operationId: pendingRequestId(['booking', query.id || '', query.bookingId || '']) })
    },
    onShow() { void this.refresh() },
    onUnload() { unloadedPages.add(this); invalidateResource(this) },
    async refresh() {
      if (unloadedPages.has(this)) return
      await loadResource(this, () => Promise.all([appointmentService.getSlot(this.data.id), identityService.getStudent(),
        this.data.bookingId ? appointmentService.getBooking(this.data.bookingId) : Promise.resolve(null)]),
        value => this.setData(value), ([slot, student, original]) => ({ slot, student, original,
          cancelUntilText:formatShanghaiDateTime(slot.cancelUntil),checkInDeadlineText:formatShanghaiDateTime(slot.checkInDeadline) }))
    },
    async submit() {
      if (unloadedPages.has(this) || this.data.submitting || !this.data.student || !this.data.slot) return
      this.setData({ submitting: true, submitError: '' })
      try {
        const input = { slotId: this.data.id, requestId: this.data.operationId }
        const booking = this.data.bookingId
          ? await appointmentService.rescheduleBooking({ ...input, bookingId: this.data.bookingId })
          : await appointmentService.createBooking(input)
        this.showBooking(booking)
      } catch (error) {
        if (unloadedPages.has(this)) return
        if (!(error instanceof ServiceError) || ['NETWORK_ERROR', 'INTERNAL_ERROR'].includes(error.code)) {
          try {
            const actual = this.data.bookingId
              ? await appointmentService.getBooking(this.data.bookingId)
              : (await appointmentService.getBookings({status:'active',slotId:this.data.id})).find(row => row.slotId === this.data.id && ['reserved', 'checked_in', 'entered'].includes(row.status))
            if (unloadedPages.has(this)) return
            if (actual && actual.slotId === this.data.id && ['reserved', 'checked_in', 'entered'].includes(actual.status)) {
              this.showBooking(actual)
              return
            }
          } catch { /* 重查也失败时，仍将结果保留为未知。 */ }
          if (unloadedPages.has(this)) return
          this.setData({ submitError: '暂无法确认预约结果，请到我的预约核实后重试' })
        } else this.setData({ submitError: getErrorMessage(error) })
        await this.refresh()
      } finally { if (!unloadedPages.has(this)) this.setData({ submitting: false }) }
    },
    showBooking(booking: Booking) {
      if (unloadedPages.has(this)) return
      clearPendingRequest(['booking', this.data.id, this.data.bookingId])
      getApp<IAppOption>().globalData.bookingToChange = ''
      // 预约成功即离开补测流程；重进成绩页时后端已把状态改为 pending。
      getApp<IAppOption>().globalData.retestReportId = ''
      wx.redirectTo({ url: routes.booking + '?id=' + encodeURIComponent(booking.id)+'&result=reserved' })
    },
  },
})

