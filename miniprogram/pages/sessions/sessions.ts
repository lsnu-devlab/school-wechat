import {studentQueryService} from '../../services/student-query.service'
import { routes, syncTabBar } from '../../utils/navigation'
import { loadResource, invalidateResource } from '../../utils/resource'
import { dateOptions, toDateKey, updateTime } from '../../utils/booking-view'

import type { Booking, TestSlot } from '../../models/fitness'
type SelectableSlot = TestSlot & { activeBookingId?: string }
Component({
  data: { page:1,total:0,pageSize:20,month:'',calendarSlots:[] as Pick<TestSlot,'date'|'status'|'remaining'>[],calendarMonths:{} as {first?:string;last?:string},loading:true,loaded:false,error:'',refreshing:false,refreshError:'',updatedAt:'',slots:[] as SelectableSlot[],visibleSlots:[] as SelectableSlot[],
    dates:[] as ReturnType<typeof dateOptions>,calendarValue:0,date:'',period:'all',booking:null as Booking | null,bookingId:'',retestReportId:'' },
  methods: {
    onShow() {
      syncTabBar(this)
      const bookingId=getApp<IAppOption>().globalData.bookingToChange||''
      const retestReportId=getApp<IAppOption>().globalData.retestReportId||''
      this.setData({bookingId,retestReportId,...((bookingId!==this.data.bookingId||retestReportId!==this.data.retestReportId)?{page:1,date:'',month:''}:{})})
      void this.refresh(true)
      
    },
    onHide() { invalidateResource(this) },
    onUnload() { invalidateResource(this) },
    async onPullDownRefresh() { try { await this.refresh(true) } finally { wx.stopPullDownRefresh() } },
    refreshManually() { void this.refresh(true) },
    async refresh(quiet=false) {
      await loadResource(this,()=>studentQueryService.slotBrowser({date:this.data.date||undefined,month:this.data.month||undefined,page:this.data.page,period:this.data.period,bookingId:this.data.bookingId||undefined,retestReportId:this.data.retestReportId||undefined}),
        value=>this.setData(value),result=>{
          if(!result.bookingId)getApp<IAppOption>().globalData.bookingToChange=''
          return {loaded:true,slots:result.items,calendarSlots:result.calendar,calendarMonths:result.months,dates:dateOptions(result.calendar),date:result.date,month:result.date.slice(0,7),total:result.total,booking:result.booking,bookingId:result.bookingId,calendarValue:new Date(result.date+'T00:00:00').getTime(),updatedAt:updateTime(),visibleSlots:result.items}
        },{silent:quiet===true && this.data.loaded && !this.data.error})
    },
    async changeMonth(event:WechatMiniprogram.CustomEvent<{month:string}>){this.setData({month:event.detail.month,date:'',page:1});await this.refresh(true)},
    previous(){if(!this.data.loading&&!this.data.refreshing&&this.data.page>1){this.setData({page:this.data.page-1});void this.refresh(true)}},
    next(){if(!this.data.loading&&!this.data.refreshing&&this.data.page*20<this.data.total){this.setData({page:this.data.page+1});void this.refresh(true)}},
    filter(slots:SelectableSlot[],date:string,period:string) {
      return slots.filter(slot=>slot.date===date && (period==='all' || (Number(slot.time.slice(0,2))<12?'am':'pm')===period))
    },
    async selectCalendar(event:WechatMiniprogram.CustomEvent<{value:number}>) {
      await this.selectDate({currentTarget:{dataset:{date:toDateKey(event.detail.value)}}})
    },
    async selectDate(event:{currentTarget:{dataset:{date:string}}}) {
      const date=event.currentTarget.dataset.date
      this.setData({page:1,date,month:date.slice(0,7),calendarValue:new Date(date+'T00:00:00').getTime(),visibleSlots:this.filter(this.data.slots,date,this.data.period)})
      await this.refresh(true)
    },
    async selectPeriod(event:WechatMiniprogram.CustomEvent<{value:string}>) {
      const period=event.detail.value
      this.setData({page:1,period,visibleSlots:this.filter(this.data.slots,this.data.date,period)})
      await this.refresh(true)
    },
    selectSlot(event:WechatMiniprogram.TouchEvent) {
      const id=String(event.currentTarget.dataset.id),slot=this.data.slots.find(row=>row.id===id)
      if(slot?.activeBookingId && !this.data.bookingId) {
        wx.navigateTo({url:routes.booking+'?id='+encodeURIComponent(slot.activeBookingId)});return
      }
      if(!slot || slot.status!=='open' || slot.remaining<=0 || (this.data.bookingId && id===this.data.booking?.slotId)) return
      // 补测上下文只通过 URL 交给确认页，不塞进 createBooking 请求体（后端入参白名单保持不变）。
      const retest=this.data.retestReportId?'&retest=1&reportId='+encodeURIComponent(this.data.retestReportId):''
      // 两种模式互斥：补测模式下绝不拼 bookingId，否则确认页会误走改约、改掉原预约。
      const booking=!this.data.retestReportId&&this.data.bookingId?'&bookingId='+encodeURIComponent(this.data.bookingId):''
      wx.navigateTo({url:routes.confirm+'?id='+encodeURIComponent(id)+booking+retest})
    },
    myBooking() { wx.navigateTo({url:this.data.booking?routes.booking+'?id='+encodeURIComponent(this.data.booking.id):routes.bookings}) },
    guide() { wx.navigateTo({url:routes.guide}) },
    stopChange() { getApp<IAppOption>().globalData.bookingToChange='';this.setData({bookingId:'',page:1,date:'',month:''});void this.refresh(true) },
    /** 退出补测模式：只清前端上下文，后端无需配合 */
    stopRetest() { getApp<IAppOption>().globalData.retestReportId='';this.setData({retestReportId:'',page:1,date:'',month:''});void this.refresh(true) },
  },
})

