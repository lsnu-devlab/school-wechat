import { showBookingConflict } from '../../utils/booking-conflict'
import {studentQueryService,type ProjectOption,type BookableSlot} from '../../services/student-query.service'
import { routes, syncTabBar } from '../../utils/navigation'
import { loadResource, invalidateResource } from '../../utils/resource'
import { dateOptions, toDateKey, updateTime } from '../../utils/booking-view'
import { buildSlotView } from '../../utils/booking-projects-view'

import type { Booking, TestSlot } from '../../models/fitness'
type SelectableSlot = BookableSlot
type ViewSlot = SelectableSlot & ReturnType<typeof buildSlotView>
Component({
  data: { expandedSlotId:'',page:1,total:0,pageSize:20,month:'',calendarSlots:[] as Pick<TestSlot,'date'|'status'|'remaining'>[],calendarMonths:{} as {first?:string;last?:string},loading:true,loaded:false,error:'',refreshing:false,refreshError:'',updatedAt:'',slots:[] as SelectableSlot[],visibleSlots:[] as ViewSlot[],
    projectOptions:[] as ProjectOption[],
    dates:[] as ReturnType<typeof dateOptions>,calendarValue:0,date:'',period:'all',booking:null as Booking | null,bookingId:'',retestReportId:'' },
  methods: {
    onShow() {
      syncTabBar(this)
      const bookingId=getApp<IAppOption>().globalData.bookingToChange||''
      const retestReportId=getApp<IAppOption>().globalData.retestReportId||''
      this.setData({bookingId,retestReportId,...((bookingId!==this.data.bookingId||retestReportId!==this.data.retestReportId)?{page:1,date:'',month:''}:{})})
      if(bookingId||retestReportId)void this.refresh(true)
    },
    clearWindowChange(){getApp<IAppOption>().globalData.windowToChange=''},
    onHide() { this.clearWindowChange();invalidateResource(this) },
    onUnload() { this.clearWindowChange();invalidateResource(this) },
    async onPullDownRefresh() {
      try {
        if(this.data.bookingId||this.data.retestReportId)await this.refresh(true)
        else await (this.selectComponent('#booking-windows') as {refresh?():Promise<void>} | null)?.refresh?.()
      } finally { wx.stopPullDownRefresh() }
    },
    refreshManually() { void this.refresh(true) },
    /** 改约上下文下，原预约的项目集合（固定不变）；非改约或原整场预约为 null。 */
    changeItemCodes(result?: {bookingId?: string; booking?: Booking | null}): string[] | null {
      const booking = result ? result.booking : this.data.booking
      const changing = result ? !!result.bookingId : !!this.data.bookingId
      if (!changing || !booking || !booking.items || !booking.items.length) return null
      return booking.items.map(item => item.code)
    },
    async refresh(quiet=false) {
      if(!this.data.bookingId&&!this.data.retestReportId){invalidateResource(this);return}
      await loadResource(this,()=>studentQueryService.slotBrowser({date:this.data.date||undefined,month:this.data.month||undefined,page:this.data.page,period:this.data.period,bookingId:this.data.bookingId||undefined,retestReportId:this.data.retestReportId||undefined,...(this.data.bookingId?{}:{wholeOnly:true})}),
        value=>this.setData(value),result=>{
          if(!result.bookingId)getApp<IAppOption>().globalData.bookingToChange=''
          if(result.bookingId&&result.booking?.items?.length===1){
            const original=result.booking
            getApp<IAppOption>().globalData.bookingToChange=''
            wx.navigateTo({url:routes.projectSessions+'?bookingId='+encodeURIComponent(original.id)+'&itemCode='+encodeURIComponent(original.items![0].code)})
            return {loaded:true,bookingId:'',booking:null,slots:[],visibleSlots:[],projectOptions:[]}
          }
          const changeCodes=this.changeItemCodes({bookingId:result.bookingId,booking:result.booking})
          const originalSlotId=result.bookingId&&result.booking?result.booking.slotId:undefined
          const views=result.items.map(slot=>({...slot,...buildSlotView(slot,{selected:[],changeCodes,originalSlotId})}))
          return {loaded:true,projectOptions:result.projectOptions||[],slots:result.items,calendarSlots:result.calendar,calendarMonths:result.months,dates:dateOptions(result.calendar),date:result.date,month:result.date.slice(0,7),total:result.total,booking:result.booking,bookingId:result.bookingId,calendarValue:new Date(result.date+'T00:00:00').getTime(),updatedAt:updateTime(),visibleSlots:views}
        },{silent:quiet===true && this.data.loaded && !this.data.error})
    },
    async changeMonth(event:WechatMiniprogram.CustomEvent<{month:string}>){this.setData({month:event.detail.month,date:'',page:1});await this.refresh(true)},
    previous(){if(!this.data.loading&&!this.data.refreshing&&this.data.page>1){this.setData({page:this.data.page-1});void this.refresh(true)}},
    next(){if(!this.data.loading&&!this.data.refreshing&&this.data.page*20<this.data.total){this.setData({page:this.data.page+1});void this.refresh(true)}},
    async selectCalendar(event:WechatMiniprogram.CustomEvent<{value:number}>) {
      await this.selectDate({currentTarget:{dataset:{date:toDateKey(event.detail.value)}}})
    },
    async selectDate(event:{currentTarget:{dataset:{date:string}}}) {
      const date=event.currentTarget.dataset.date
      this.setData({page:1,date,month:date.slice(0,7),calendarValue:new Date(date+'T00:00:00').getTime()})
      await this.refresh(true)
    },
    async selectPeriod(event:WechatMiniprogram.CustomEvent<{value:string}>) {
      const period=event.detail.value
      this.setData({page:1,period})
      await this.refresh(true)
    },
    toggleProjects(event:WechatMiniprogram.TouchEvent){const id=String(event.currentTarget.dataset.id);this.setData({expandedSlotId:this.data.expandedSlotId===id?'':id})},
    /** 已有项目预约改约时，带上原项目进入确认页。 */
    goConfirm(event:WechatMiniprogram.TouchEvent) {
      if(!this.data.bookingId)return
      const slotId=String(event.currentTarget.dataset.slot)
      const view=this.data.visibleSlots.find(row=>row.id===slotId)
      if(!view||!view.projectMode)return
      const conflict=view.blockedBookingId||view.existingBookingId
      if(conflict){
        showBookingConflict(view.blockReason||'这个时段已有预约，请查看原预约。',conflict)
        return
      }
      if(!view.selectable||!view.selectedCount)return
      const codes=(view.groups||[]).reduce<string[]>((all,group)=>all.concat(group.items.filter(item=>item.selected).map(item=>item.code)),[])
      if(!codes.length)return
      const retest=this.data.retestReportId?'&retest=1&reportId='+encodeURIComponent(this.data.retestReportId):''
      const booking=this.data.bookingId?'&bookingId='+encodeURIComponent(this.data.bookingId):''
      wx.navigateTo({url:routes.confirm+'?id='+encodeURIComponent(slotId)+'&items='+encodeURIComponent(codes.join(','))+booking+retest})
    },
    selectSlot(event:WechatMiniprogram.TouchEvent) {
      if(!this.data.bookingId&&!this.data.retestReportId)return
      const id=String(event.currentTarget.dataset.id),slot=this.data.slots.find(row=>row.id===id)
      const conflict=slot?.blockedBookingId||(!this.data.bookingId?slot?.activeBookingId:'')
      if(conflict){
        showBookingConflict(slot?.blockReason||'本轮已有预约，请查看原预约后改约或取消。',conflict)
        return
      }
      if(!slot || slot.status!=='open' || slot.remaining<=0 || (this.data.bookingId && id===this.data.booking?.slotId)) return
      // 补测上下文只通过 URL 交给确认页，不塞进 createBooking 请求体（后端入参白名单保持不变）。
      const retest=this.data.retestReportId?'&retest=1&reportId='+encodeURIComponent(this.data.retestReportId):''
      // 两种模式互斥：补测模式下绝不拼 bookingId，否则确认页会误走改约、改掉原预约。
      const booking=!this.data.retestReportId&&this.data.bookingId?'&bookingId='+encodeURIComponent(this.data.bookingId):''
      wx.navigateTo({url:routes.confirm+'?id='+encodeURIComponent(id)+booking+retest})
    },
    openProject(event:WechatMiniprogram.TouchEvent) {
      if(!this.data.retestReportId||this.data.bookingId)return
      const code=event.currentTarget.dataset.code
      const project=this.data.projectOptions.find(item=>item.code===code)
      if(!project)return
      const report=this.data.retestReportId
      const context=report?'&reportId='+encodeURIComponent(report):''
      wx.navigateTo({url:routes.projectSessions+'?itemCode='+encodeURIComponent(project.code)+context})
    },
    myBooking() { wx.navigateTo({url:routes.bookings}) },
    guide() { wx.navigateTo({url:routes.guide}) },
    stopChange() { getApp<IAppOption>().globalData.bookingToChange='';this.setData({bookingId:'',booking:null,page:1,date:'',month:''});void this.refresh(true) },
    /** 退出补测模式：只清前端上下文，后端无需配合 */
    stopRetest() { getApp<IAppOption>().globalData.retestReportId='';this.setData({retestReportId:'',page:1,date:'',month:''});void this.refresh(true) },
  },
})
