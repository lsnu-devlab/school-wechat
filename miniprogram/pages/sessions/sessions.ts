import {studentQueryService} from '../../services/student-query.service'
import { routes, syncTabBar } from '../../utils/navigation'
import { loadResource, invalidateResource } from '../../utils/resource'
import { dateOptions, toDateKey, updateTime } from '../../utils/booking-view'
import { buildSlotView, bookedCodesForRound } from '../../utils/booking-projects-view'

import type { ActiveBookingBrief, Booking, TestSlot } from '../../models/fitness'
type SelectableSlot = TestSlot & { activeBookingId?: string }
type ActiveBookingView = ActiveBookingBrief & { itemsText: string }
type ViewSlot = SelectableSlot & ReturnType<typeof buildSlotView> & {
  projectSummary: string
  projectNamesText: string
  bookedSummary: string
  actionDisabled: boolean
}
type ContextSource = { activeBookings?: ActiveBookingView[]; booking?: Booking | null; bookingId?: string; retestReportId?: string }

Component({
  data: { page:1,total:0,pageSize:20,month:'',calendarSlots:[] as Pick<TestSlot,'date'|'status'|'remaining'>[],calendarMonths:{} as {first?:string;last?:string},loading:true,loaded:false,error:'',refreshing:false,refreshError:'',updatedAt:'',slots:[] as SelectableSlot[],visibleSlots:[] as ViewSlot[],
    activeBookings:[] as ActiveBookingView[],
    dates:[] as ReturnType<typeof dateOptions>,calendarValue:0,date:'',period:'all',booking:null as Booking | null,bookingId:'',retestReportId:'' },
  methods: {
    onShow() {
      syncTabBar(this)
      const bookingId=getApp<IAppOption>().globalData.bookingToChange||''
      const retestReportId=getApp<IAppOption>().globalData.retestReportId||''
      this.setData({bookingId,retestReportId,...((bookingId!==this.data.bookingId||retestReportId!==this.data.retestReportId)?{page:1,date:'',month:'',activeBookings:[]}:{})})
      void this.refresh(true)
    },
    onHide() { invalidateResource(this) },
    onUnload() { invalidateResource(this) },
    async onPullDownRefresh() { try { await this.refresh(true) } finally { wx.stopPullDownRefresh() } },
    refreshManually() { void this.refresh(true) },
    /** 改约上下文下，原预约的项目集合（固定不变）；非改约或原整场预约为 null。 */
    changeItemCodes(result?: {bookingId?: string; booking?: Booking | null}): string[] | null {
      const booking = result ? result.booking : this.data.booking
      const changing = result ? !!result.bookingId : !!this.data.bookingId
      if (!changing || !booking || !booking.items || !booking.items.length) return null
      return booking.items.map(item => item.code)
    },
    /**
     * 给场次列表生成展示模型（此页不再内联选项目）：
     * 项目场次只展示摘要与「预约 / 查看预约 / 改到此场次 / 不适用」入口；
     * 改约受阻、本轮已预约、时间重叠等原因写在卡片上，点进二级页选项目。
     */
    decorateSlots(slots: SelectableSlot[], source: ContextSource = {}): ViewSlot[] {
      const booking = source.booking === undefined ? this.data.booking : source.booking
      const bookingId = source.bookingId === undefined ? this.data.bookingId : source.bookingId
      const retestReportId = source.retestReportId === undefined ? this.data.retestReportId : source.retestReportId
      const activeBookings = source.activeBookings || []
      const changing = !!bookingId
      const changeCodes = this.changeItemCodes({bookingId, booking})
      const originalSlotId = changing && booking ? booking.slotId : undefined
      return slots.map(slot => {
        const bookedCodes = retestReportId ? [] : bookedCodesForRound(activeBookings, slot.roundId, changing && booking ? booking.id : '')
        const view = buildSlotView(slot, { selected: [], changeCodes, originalSlotId, bookedCodes,
          activeBookings, excludeBookingId: changing && booking ? booking.id : undefined,
          retest: !!retestReportId, changing })
        const items = slot.items || []
        const bookedNames = items.filter(item => view.alreadyBookedCodes.includes(item.code)).map(item => item.name)
        let projectSummary = ''
        if (view.projectMode) {
          projectSummary = `${items.length} 个项目`
          if (view.existingBookingId) projectSummary += ' · 已预约'
          else if (changing) projectSummary += ' · 原项目固定'
          else projectSummary += ` · 可选 ${view.availableCount} 项`
        }
        return { ...slot, ...view,
          projectSummary,
          projectNamesText: items.map(item => item.name).join('、'),
          bookedSummary: bookedNames.length ? `本轮已约：${bookedNames.join('、')}` : '',
          actionDisabled: view.projectMode ? (view.existingBookingId ? false : !view.selectable) : false,
        }
      })
    },
    /** 按当前日期/时段筛选，并按改约上下文生成列表视图。 */
    buildVisible(slots: SelectableSlot[], date: string, period: string) {
      const visible = this.filter(slots, date, period)
      this.setData({ visibleSlots: this.decorateSlots(visible, {activeBookings: this.data.activeBookings}) })
    },
    async refresh(quiet=false) {
      await loadResource(this,()=>studentQueryService.slotBrowser({date:this.data.date||undefined,month:this.data.month||undefined,page:this.data.page,period:this.data.period,bookingId:this.data.bookingId||undefined,retestReportId:this.data.retestReportId||undefined}),
        value=>this.setData(value),result=>{
          if(!result.bookingId)getApp<IAppOption>().globalData.bookingToChange=''
          const activeBookings=(result.activeBookings||[]).map(booking=>({...booking,itemsText:booking.items.length?booking.items.map(item=>item.name).join('、'):'整场预约'}))
          const views=this.decorateSlots(result.items,{activeBookings,booking:result.booking,bookingId:result.bookingId,retestReportId:this.data.retestReportId})
          return {loaded:true,slots:result.items,calendarSlots:result.calendar,calendarMonths:result.months,dates:dateOptions(result.calendar),date:result.date,month:result.date.slice(0,7),total:result.total,booking:result.booking,bookingId:result.bookingId,calendarValue:new Date(result.date+'T00:00:00').getTime(),updatedAt:updateTime(),visibleSlots:views,activeBookings}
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
      this.setData({page:1,date,month:date.slice(0,7),calendarValue:new Date(date+'T00:00:00').getTime()})
      this.buildVisible(this.data.slots,date,this.data.period)
      await this.refresh(true)
    },
    async selectPeriod(event:WechatMiniprogram.CustomEvent<{value:string}>) {
      const period=event.detail.value
      this.setData({page:1,period})
      this.buildVisible(this.data.slots,this.data.date,period)
      await this.refresh(true)
    },
    /** 项目场次的入口：点击进入二级「选择项目」页；已在本场次预约时直接查看预约。 */
    onProjectAction(event:WechatMiniprogram.TouchEvent) {
      const slotId=String(event.currentTarget.dataset.slot)
      const view=this.data.visibleSlots.find(row=>row.id===slotId)
      if(!view||!view.projectMode)return
      if(view.existingBookingId){wx.navigateTo({url:routes.booking+'?id='+encodeURIComponent(view.existingBookingId)});return}
      if(!view.selectable)return
      // 补测与改约上下文互斥：补测模式绝不拼 bookingId，否则确认页会误走改约。
      const retest=this.data.retestReportId?'&retest=1&reportId='+encodeURIComponent(this.data.retestReportId):''
      const booking=!this.data.retestReportId&&this.data.bookingId?'&bookingId='+encodeURIComponent(this.data.bookingId):''
      wx.navigateTo({url:routes.projects+'?id='+encodeURIComponent(slotId)+'&date='+encodeURIComponent(view.date)+booking+retest})
    },
    /** 旧整场场次沿用原按钮：直接进入确认页（不经二级选项目页）。 */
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
    /** 本轮有效预约摘要中点某一条，进入对应预约详情。 */
    openBooking(event:WechatMiniprogram.TouchEvent) {
      const id=String(event.currentTarget.dataset.id)
      if(id)wx.navigateTo({url:routes.booking+'?id='+encodeURIComponent(id)})
    },
    myBooking() { wx.navigateTo({url:this.data.booking?routes.booking+'?id='+encodeURIComponent(this.data.booking.id):routes.bookings}) },
    guide() { wx.navigateTo({url:routes.guide}) },
    stopChange() { getApp<IAppOption>().globalData.bookingToChange='';this.setData({bookingId:'',booking:null,activeBookings:[],page:1,date:'',month:''});void this.refresh(true) },
    /** 退出补测模式：只清前端上下文，后端无需配合 */
    stopRetest() { getApp<IAppOption>().globalData.retestReportId='';this.setData({retestReportId:'',activeBookings:[],page:1,date:'',month:''});void this.refresh(true) },
  },
})
