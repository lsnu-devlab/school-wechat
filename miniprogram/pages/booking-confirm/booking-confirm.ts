import { showBookingConflict } from '../../utils/booking-conflict'
import type { TestSlot, Booking, Student } from '../../models/fitness'
import { appointmentService } from '../../services/appointment.service'
import { identityService } from '../../services/identity.service'
import { loadResource, invalidateResource } from '../../utils/resource'
import { routes } from '../../utils/navigation'
import { pendingRequestId, clearPendingRequest } from '../../utils/pending-request'
import { getErrorMessage, ServiceError } from '../../services/service-error'
import { formatShanghaiDateTime } from '../../utils/booking-view'
type ConfirmItem = { code: string; name: string; venue: string }
const unloadedPages = new WeakSet<object>()
Component({
  data: { loading: true, error: '', id: '', bookingId: '', retest: false, retestReportId: '', submitting: false, submitError: '', operationId: '',
    itemCodes: [] as string[], items: [] as ConfirmItem[], fullDialog: false, fullDialogText: '',
    slot: null as TestSlot | null, original: null as Booking | null, student: null as Student | null, cancelUntilText:'',checkInDeadlineText:'' },
  methods: {
    onLoad(query: Record<string, string>) {
      // retest/reportId 来自成绩页补考入口的跳转参数：用于展示补测语境，并随 createBooking 提交原成绩 id（服务端校验）。
      this.setData({ id: query.id || '', bookingId: query.bookingId || '', retest: query.retest === '1', retestReportId: query.reportId || '',
        // 微信页面可能收到仍保留编码的查询参数。项目编号只包含字母和数字，逗号用于分隔。
        itemCodes: (query.items || '').split(/,|%2c/i).filter(Boolean),
        operationId: pendingRequestId(['booking', query.id || '', query.bookingId || '']) })
    },
    onShow() { void this.refresh() },
    onUnload() { unloadedPages.add(this); invalidateResource(this) },
    async refresh() {
      if (unloadedPages.has(this)) return
      await loadResource(this, () => Promise.all([appointmentService.getSlot(this.data.id), identityService.getStudent(),
        this.data.bookingId ? appointmentService.getBooking(this.data.bookingId) : Promise.resolve(null)]),
        value => this.setData(value), ([slot, student, original]) => ({ slot, student, original, items: this.confirmItems(slot, original),
          cancelUntilText:formatShanghaiDateTime(slot.cancelUntil),checkInDeadlineText:formatShanghaiDateTime(slot.checkInDeadline) }))
    },
    /** 本次要提交的项目：改约沿用原预约项目；新预约用场次页传来的项目。 */
    confirmItems(slot: TestSlot | null, original: Booking | null): ConfirmItem[] {
      const codes = original?.items?.length ? original.items.map(item => item.code) : this.data.itemCodes
      if (!codes.length) return []
      const source = (slot?.items || []).filter(item => codes.includes(item.code))
      // 场次已关停项目或配置变化时，仍把已选项目名称/场地展示出来，由服务端给出明确错误。
      return codes.map(code => {
        const found = source.find(item => item.code === code)
        const fromOriginal = original?.items?.find(item => item.code === code)
        return { code, name: found?.name || fromOriginal?.name || code, venue: found?.venue || fromOriginal?.venue || '' }
      })
    },
    async submit() {
      if (unloadedPages.has(this) || this.data.submitting || !this.data.student || !this.data.slot) return
      this.setData({ submitting: true, submitError: '' })
      try {
        const codes = this.data.items.map(item => item.code)
        const input = { slotId: this.data.id, requestId: this.data.operationId,
          ...(this.data.bookingId || !codes.length ? {} : { itemCodes: codes }),
          // 补测预约（#76）：带原成绩 id 供服务端校验原成绩归属/轮次；普通预约与改约不带。
          ...(!this.data.bookingId && this.data.retest && this.data.retestReportId ? { retestReportId: this.data.retestReportId } : {}) }
        const booking = this.data.bookingId
          ? await appointmentService.rescheduleBooking({ ...input, bookingId: this.data.bookingId })
          : await appointmentService.createBooking(input)
        this.showBooking(booking)
      } catch (error) {
        if (unloadedPages.has(this)) return
        if (error instanceof ServiceError && error.code === 'DUPLICATE_BOOKING') {
          const details=error.details as { bookingId?: unknown } | undefined
          const booked=typeof details?.bookingId==='string'?details.bookingId:undefined
          this.setData({ submitError: error.message })
          showBookingConflict(error.message, booked, () => {
            wx.navigateBack({delta:1,fail:()=>wx.switchTab({url:routes.sessions})})
          })
          return
        }
        if (error instanceof ServiceError && error.code === 'ITEM_FULL') {
          // 任一项目满额：整单失败、不产生部分预约；弹窗列出满额项目并提示换场。
          const details = error.details as { itemNames?: string[] } | undefined
          const names = Array.isArray(details?.itemNames) ? details!.itemNames!.filter(Boolean) : []
          this.setData({ fullDialog: true, fullDialogText: names.length
            ? `以下项目名额已满：${names.join('、')}。请预约下一场。`
            : '所选项目中有名额已满，请预约下一场。' })
          await this.refresh()
          return
        }
        if (!(error instanceof ServiceError) || ['NETWORK_ERROR', 'INTERNAL_ERROR'].includes(error.code)) {
          try {
            const actual = this.data.bookingId
              ? await appointmentService.getBooking(this.data.bookingId)
              : (await appointmentService.getBookings({status:'active',slotId:this.data.id})).find(row => row.slotId === this.data.id && ['reserved', 'checked_in', 'entered'].includes(row.status))
            if (unloadedPages.has(this)) return
            if (actual && actual.slotId === this.data.id && ['reserved', 'checked_in', 'entered'].includes(actual.status)) {
              this.showBooking(actual, false)
              return
            }
          } catch { /* 重查也失败时，仍将结果保留为未知。 */ }
          if (unloadedPages.has(this)) return
          this.setData({ submitError: '暂无法确认预约结果，请到我的预约核实后重试' })
        } else this.setData({ submitError: getErrorMessage(error) })
        await this.refresh()
      } finally { if (!unloadedPages.has(this)) this.setData({ submitting: false }) }
    },
    openMyBookings() { wx.navigateTo({ url: routes.bookings }) },
    closeFullDialog() { if (!unloadedPages.has(this)) this.setData({ fullDialog: false }) },
    backToSessions() { if (!unloadedPages.has(this)) this.setData({ fullDialog: false }); wx.navigateBack({ delta: 1 }) },
    showBooking(booking: Booking, confirmed = true) {
      if (unloadedPages.has(this)) return
      clearPendingRequest(['booking', this.data.id, this.data.bookingId])
      getApp<IAppOption>().globalData.bookingToChange = ''
      // 预约成功即离开补测流程；重进成绩页时后端已把状态改为 pending。
      getApp<IAppOption>().globalData.retestReportId = ''
      wx.redirectTo({ url: routes.booking + '?id=' + encodeURIComponent(booking.id)+(confirmed?'&result=reserved':'') })
    },
  },
})
