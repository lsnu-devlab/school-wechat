import { pendingRequestId, clearPendingRequest } from '../../utils/pending-request'
import type { Booking, Student } from '../../models/fitness'
import { identityService } from '../../services/identity.service'
import { appointmentService } from '../../services/appointment.service'
import { loadResource, invalidateResource } from '../../utils/resource'
import { bookingPresentation, formatShanghaiDateTime, updateTime } from '../../utils/booking-view'
import { startRefresh, stopRefresh } from '../../utils/page-refresh'
import { ServiceError } from '../../services/service-error'
import { routes } from '../../utils/navigation'
import {wechatCapabilityService} from '../../services/wechat-capabilities.service'
import type {SubscriptionScene} from '../../../shared/wechat-capabilities'

const unloadedPages = new WeakSet<object>()
Component({
  data: { showSuccess:false,resultPopup:false,capabilityBusy:false,capabilityMessage:'',loading: true, error: '', id: '', booking: null as Booking | null, student: null as Student | null, dialog: false, action: '', busy: false, codePopup:false, usableCode:false, shortCode:'', statusHint:'', codeStatus:'', nextAction:'', updatedAt:'', refreshing:false, refreshError:'', checkInDeadlineText:'' },
  methods: {
    onLoad(query: Record<string, string>) { this.setData({ id: query.id || '',showSuccess:query.result==='reserved',resultPopup:false,capabilityBusy:false,capabilityMessage:'' }) },
    closeResult(){this.setData({resultPopup:false,showSuccess:false})},
    async subscribeReminder(event:WechatMiniprogram.TouchEvent){
      if(this.data.capabilityBusy)return
      const scene=String(event.currentTarget.dataset.scene)
      if(!['appointment_reminder','session_changed','results_published'].includes(scene))return
      this.setData({capabilityBusy:true,capabilityMessage:''})
      try{
        const result=await wechatCapabilityService.subscribe(scene as SubscriptionScene)
        if(!unloadedPages.has(this))this.setData({capabilityMessage:result==='accept'?'已同意本次订阅申请':'未开启本次微信提醒'})
      }catch(error){if(!unloadedPages.has(this))this.setData({capabilityMessage:error instanceof Error?error.message:'订阅授权未完成'})}
      finally{if(!unloadedPages.has(this))this.setData({capabilityBusy:false})}
    },
    async locateArrival(){
      if(this.data.capabilityBusy)return
      this.setData({capabilityBusy:true,capabilityMessage:''})
      try{
        const result=await wechatCapabilityService.arrival()
        if(!unloadedPages.has(this))this.setData({capabilityMessage:result.status==='inside'?'已到达场馆附近，请向教师出示预约码':result.status==='outside'?'当前位置在场馆范围外':'定位精度不足，请到场后由教师核验'})
      }catch(error){if(!unloadedPages.has(this))this.setData({capabilityMessage:error instanceof Error?error.message:'位置获取失败'})}
      finally{if(!unloadedPages.has(this))this.setData({capabilityBusy:false})}
    },
    onShow() {
      void this.refresh()
      startRefresh(this, () => {
        const booking = this.data.booking
        if (booking?.status !== 'reserved' || this.data.busy || this.data.refreshing) return
        const state = bookingPresentation(booking)
        this.setData({...state, codePopup:state.usableCode && this.data.codePopup})
        void this.refresh(true)
      })
    },
    onHide() { stopRefresh(this);invalidateResource(this);this.setData({codePopup:false}) },
    onUnload() { stopRefresh(this);unloadedPages.add(this);invalidateResource(this) },
    async refresh(quiet=false) {
      if (unloadedPages.has(this)) return
      await loadResource(this, () => Promise.all([appointmentService.getBooking(this.data.id), identityService.getStudent()]),
        value => this.setData(value), ([booking, student]) => {
          const state=bookingPresentation(booking)
          return {booking,student,...state,checkInDeadlineText:booking.checkInDeadline?formatShanghaiDateTime(booking.checkInDeadline):'',
            resultPopup:!!this.data.showSuccess&&booking.status==='reserved',updatedAt:updateTime(),codePopup:state.usableCode && this.data.codePopup}
        },{silent:quiet===true && !!this.data.booking && !this.data.error})
    },
    openCode() { if(this.data.booking)this.setData(bookingPresentation(this.data.booking)); if(this.data.usableCode) this.setData({codePopup:true}) },
    closeCode() { this.setData({codePopup:false}) },
    refreshManually() { void this.refresh(true) },
    nextStep() {
      // 普通「查看成绩 / 重新预约」不继承补测或改约上下文：取消后的「重新预约」必须进普通选场，不能误入补测/改约。
      const app = getApp<IAppOption>()
      app.globalData.retestReportId = ''
      if (this.data.nextAction !== 'results') app.globalData.bookingToChange = ''
      wx.switchTab({ url: this.data.nextAction === 'results' ? routes.results : routes.sessions })
    },
    reschedule() {
      if (!this.data.booking?.actions.reschedule) return
      const app = getApp<IAppOption>()
      // 改约与补测互斥：清掉补测残留，避免场次页误入补测模式。
      app.globalData.retestReportId = ''
      app.globalData.bookingToChange = this.data.id
      wx.switchTab({ url: routes.sessions })
    },
    ask(event: WechatMiniprogram.TouchEvent) { this.setData({ dialog: true, action: String(event.currentTarget.dataset.action) }) },
    closeDialog() { if (!this.data.busy) this.setData({ dialog: false }) },
    async confirmAction() {
      if (unloadedPages.has(this) || this.data.busy) return
      const action = this.data.action
      const expected = action === 'cancel' ? 'cancelled' : 'withdrawn'
      this.setData({ busy: true })
      try {
        const context = { requestId: pendingRequestId([this.data.id, action]) }
        const booking = action === 'cancel'
          ? await appointmentService.cancelBooking(this.data.id, context)
          : await appointmentService.abandonBooking(this.data.id, context)
        clearPendingRequest([this.data.id, action])
        this.applyActionResult(booking)
      } catch (error) {
        if (unloadedPages.has(this)) return
        if (error instanceof ServiceError && error.code === 'CANCEL_LIMIT_REACHED') {
          this.setData({dialog:false})
          wx.showToast({title:error.message,icon:'none'})
          await this.refresh(true)
          return
        }
        try {
          const actual = await appointmentService.getBooking(this.data.id)
          if (unloadedPages.has(this)) return
          if (actual.status === expected) clearPendingRequest([this.data.id, action])
          this.applyActionResult(actual)
          if (actual.status !== expected) wx.showToast({ title: '当前状态：' + actual.statusText + '，请核实后重试', icon: 'none' })
        } catch {
          if (!unloadedPages.has(this)) {
            this.setData({ usableCode: false, codePopup: false, codeStatus: '操作结果待确认，请刷新后出示预约码', refreshError: '操作结果待确认' })
            wx.showToast({ title: '暂无法确认操作结果，请刷新预约状态后核实', icon: 'none' })
          }
        }
      }
      finally { if (!unloadedPages.has(this)) this.setData({ busy: false }) }
    },
    applyActionResult(booking: Booking) {
      if (unloadedPages.has(this)) return
      const state = bookingPresentation(booking)
      invalidateResource(this)
      this.setData({ booking, ...state, dialog: false, codePopup: false, loading: false, refreshing: false, error: '', refreshError: '', updatedAt: updateTime() })
    },
  },
})

