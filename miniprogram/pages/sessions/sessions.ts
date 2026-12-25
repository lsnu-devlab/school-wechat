import {studentQueryService} from '../../services/student-query.service'
import { routes, syncTabBar } from '../../utils/navigation'
import { loadResource, invalidateResource } from '../../utils/resource'
import { dateOptions, toDateKey, updateTime } from '../../utils/booking-view'
import { buildSlotView } from '../../utils/booking-projects-view'

import type { Booking, TestSlot } from '../../models/fitness'
type SelectableSlot = TestSlot & { activeBookingId?: string }
type ViewSlot = SelectableSlot & ReturnType<typeof buildSlotView>
Component({
  data: { page:1,total:0,pageSize:20,month:'',calendarSlots:[] as Pick<TestSlot,'date'|'status'|'remaining'>[],calendarMonths:{} as {first?:string;last?:string},loading:true,loaded:false,error:'',refreshing:false,refreshError:'',updatedAt:'',slots:[] as SelectableSlot[],visibleSlots:[] as ViewSlot[],
    selected:{} as Record<string,string[]>,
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
    /** 改约上下文下，原预约的项目集合（固定不变）；非改约或原整场预约为 null。 */
    changeItemCodes(result?: {bookingId?: string; booking?: Booking | null}): string[] | null {
      const booking = result ? result.booking : this.data.booking
      const changing = result ? !!result.bookingId : !!this.data.bookingId
      if (!changing || !booking || !booking.items || !booking.items.length) return null
      return booking.items.map(item => item.code)
    },
    /** 只保留当前场次仍开放的项目选择，避免刷新后残留已失效的选中项。 */
    pruneSelected(slots: SelectableSlot[], selected: Record<string,string[]>) {
      const next: Record<string,string[]> = {}
      for (const slot of slots) {
        const offered = new Set((slot.items || []).map(item => item.code))
        const codes = (selected[slot.id] || []).filter(code => offered.has(code))
        if (codes.length) next[slot.id] = codes
      }
      return next
    },
    /** 按当前日期/时段筛选，并按选中态与改约上下文生成视图。 */
    buildVisible(slots: SelectableSlot[], date: string, period: string, selected: Record<string,string[]>, booking?: Booking | null, bookingId?: string) {
      const currentBooking = booking === undefined ? this.data.booking : booking
      const currentBookingId = bookingId === undefined ? this.data.bookingId : bookingId
      const changeCodes = this.changeItemCodes({bookingId: currentBookingId, booking: currentBooking})
      const originalSlotId = currentBookingId && currentBooking ? currentBooking.slotId : undefined
      const visible = slots.filter(slot => slot.date === date && (period==='all' || (Number(slot.time.slice(0,2))<12?'am':'pm')===period))
      this.setData({ visibleSlots: visible.map(slot => ({...slot, ...buildSlotView(slot, {selected: selected[slot.id] || [], changeCodes, originalSlotId})})) })
    },
    async refresh(quiet=false) {
      await loadResource(this,()=>studentQueryService.slotBrowser({date:this.data.date||undefined,month:this.data.month||undefined,page:this.data.page,period:this.data.period,bookingId:this.data.bookingId||undefined,retestReportId:this.data.retestReportId||undefined}),
        value=>this.setData(value),result=>{
          if(!result.bookingId)getApp<IAppOption>().globalData.bookingToChange=''
          const selected=this.pruneSelected(result.items,this.data.selected)
          const changeCodes=this.changeItemCodes({bookingId:result.bookingId,booking:result.booking})
          const originalSlotId=result.bookingId&&result.booking?result.booking.slotId:undefined
          const views=result.items.map(slot=>({...slot,...buildSlotView(slot,{selected:selected[slot.id]||[],changeCodes,originalSlotId})}))
          return {loaded:true,slots:result.items,calendarSlots:result.calendar,calendarMonths:result.months,dates:dateOptions(result.calendar),date:result.date,month:result.date.slice(0,7),total:result.total,booking:result.booking,bookingId:result.bookingId,calendarValue:new Date(result.date+'T00:00:00').getTime(),updatedAt:updateTime(),visibleSlots:views,selected}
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
      this.buildVisible(this.data.slots,date,this.data.period,this.data.selected)
      await this.refresh(true)
    },
    async selectPeriod(event:WechatMiniprogram.CustomEvent<{value:string}>) {
      const period=event.detail.value
      this.setData({page:1,period})
      this.buildVisible(this.data.slots,this.data.date,period,this.data.selected)
      await this.refresh(true)
    },
    /** 记录某个场次的选中项目；同一时间只保留一个场次的选中（一次提交针对同一场次）。 */
    updateSelection(slotId:string,codes:string[]) {
      const selected:Record<string,string[]>={}
      if(codes.length)selected[slotId]=codes
      this.setData({selected})
      this.buildVisible(this.data.slots,this.data.date,this.data.period,selected)
    },
    /** 逐项勾选/取消；改约时项目固定，不允许增减。 */
    onItemTap(event:WechatMiniprogram.TouchEvent) {
      if(this.data.bookingId)return
      const slotId=String(event.currentTarget.dataset.slot),code=String(event.currentTarget.dataset.code)
      const slot=this.data.slots.find(row=>row.id===slotId)
      if(!slot||slot.status!=='open'||(slot.activeBookingId&&!this.data.bookingId))return
      const current=(this.data.selected[slotId]||[]).slice()
      const index=current.indexOf(code)
      if(index>=0)current.splice(index,1);else current.push(code)
      this.updateSelection(slotId,current)
    },
    /** 一键全选/取消全选某一组（苏稽：室内/室外；海棠：本人全部项目）。 */
    onGroupSelect(event:WechatMiniprogram.TouchEvent) {
      if(this.data.bookingId)return
      const slotId=String(event.currentTarget.dataset.slot),groupKey=String(event.currentTarget.dataset.group)
      const slot=this.data.slots.find(row=>row.id===slotId)
      if(!slot||slot.status!=='open'||(slot.activeBookingId&&!this.data.bookingId))return
      const items=slot.items||[],groupItems=groupKey==='all'?items:items.filter(item=>item.category===groupKey)
      const groupCodes=groupItems.map(item=>item.code)
      const current=(this.data.selected[slotId]||[]).slice()
      const allSelected=groupCodes.length>0&&groupCodes.every(code=>current.includes(code))
      const next=allSelected?current.filter(code=>!groupCodes.includes(code)):[...new Set([...current,...groupCodes])]
      this.updateSelection(slotId,next)
    },
    /** 项目场次的确认入口：带上所选项目进入确认页；改约时项目固定为原预约项目。 */
    goConfirm(event:WechatMiniprogram.TouchEvent) {
      const slotId=String(event.currentTarget.dataset.slot)
      const view=this.data.visibleSlots.find(row=>row.id===slotId)
      if(!view||!view.projectMode)return
      if(view.existingBookingId){wx.navigateTo({url:routes.booking+'?id='+encodeURIComponent(view.existingBookingId)});return}
      if(!view.selectable||!view.selectedCount)return
      const codes=(view.groups||[]).reduce<string[]>((all,group)=>all.concat(group.items.filter(item=>item.selected).map(item=>item.code)),[])
      if(!codes.length)return
      const retest=this.data.retestReportId?'&retest=1&reportId='+encodeURIComponent(this.data.retestReportId):''
      const booking=this.data.bookingId?'&bookingId='+encodeURIComponent(this.data.bookingId):''
      wx.navigateTo({url:routes.confirm+'?id='+encodeURIComponent(slotId)+'&items='+encodeURIComponent(codes.join(','))+booking+retest})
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
    stopChange() { getApp<IAppOption>().globalData.bookingToChange='';this.setData({bookingId:'',booking:null,selected:{},page:1,date:'',month:''});void this.refresh(true) },
    /** 退出补测模式：只清前端上下文，后端无需配合 */
    stopRetest() { getApp<IAppOption>().globalData.retestReportId='';this.setData({retestReportId:'',page:1,date:'',month:''});void this.refresh(true) },
  },
})
