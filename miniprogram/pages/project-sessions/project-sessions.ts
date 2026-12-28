import { showBookingConflict } from '../../utils/booking-conflict'
import type { TestSlot } from '../../models/fitness'
import { studentQueryService, type BookableSlot, type ProjectOption } from '../../services/student-query.service'
import { toDateKey } from '../../utils/booking-view'
import { routes } from '../../utils/navigation'
import { invalidateResource, loadResource } from '../../utils/resource'

Component({
  data: {
    bookingId:'',windowId: '', itemCode: '', projectList:false, projects:[] as ProjectOption[], reportId: '', date: '', month: '', period: 'all',
    showFallbackBack: false, venue:'',
    page: 1, pageSize: 20, total: 0, loading: true, error: '',
    slots: [] as (BookableSlot & {tableAction?:string;unavailable?:boolean})[],
    calendar: [] as Pick<TestSlot, 'date' | 'status' | 'remaining'>[],
    months: {} as { first?: string; last?: string },
  },
  methods: {
    onLoad(query: Record<string, string>) {
      const windowId=query.windowId||'',itemCode=query.itemCode||''
      this.setData({bookingId:query.bookingId||'',windowId,itemCode,projectList:!!windowId&&!itemCode,reportId:query.reportId||''})
    },
    onShow() {
      this.setData({ showFallbackBack: getCurrentPages().length < 2 })
      void this.refresh()
    },
    onHide() { invalidateResource(this) },
    onUnload() { invalidateResource(this) },
    async onPullDownRefresh() {
      try { await this.refresh() } finally { wx.stopPullDownRefresh() }
    },
    back() {
      wx.switchTab({url:routes.sessions})
    },
    async refresh() {
      if (!this.data.itemCode && !this.data.windowId) {
        this.setData({ loading: false, error: '请返回预约页选择体测项目' })
        return
      }
      const {bookingId,itemCode, reportId, windowId, projectList, date, month, page, period}=this.data
      const query={
        bookingId:bookingId||undefined,itemCode:itemCode||undefined, retestReportId:reportId||undefined,
        windowId:windowId||undefined, projectsOnly:projectList||undefined,
        date:date||undefined, month:month||undefined, page, period,
      }
      await loadResource(this, async () => {
        if(!windowId||projectList)return studentQueryService.slotBrowser(query)
        const first=await studentQueryService.slotBrowser({...query,page:1,pageSize:100})
        const slots=new Map(first.items.map(slot=>[slot.id,slot]))
        for(let next=2;(next-1)*first.pageSize<first.total;next++){
          const chunk=await studentQueryService.slotBrowser({...query,date:first.date,page:next,pageSize:first.pageSize})
          for(const slot of chunk.items)slots.set(slot.id,slot)
        }
        return {...first,items:[...slots.values()]}
      }, value => this.setData(value), result => {
        if(result.projectName)wx.setNavigationBarTitle?.({title:result.projectName+'预约'})
        const firstVenue=result.items[0]?.items?.[0]?.venue||''
        const venue=this.data.windowId&&firstVenue&&result.items.every(slot=>slot.items?.[0]?.venue===firstVenue)?firstVenue:''
        return {
          venue, slots: result.items.map(slot=>({
            ...slot,unavailable:(!!bookingId&&slot.id===result.originalSlotId)||!slot.activeBookingId&&(!!slot.blockedBookingId||slot.status!=='open'||slot.remaining<=0),
            tableAction:bookingId&&slot.id===result.originalSlotId?'原时段':slot.activeBookingId?'查看':!slot.blockedBookingId&&slot.status==='open'&&slot.remaining>0?(slot.backfill?'补位':'预约'):'' ,
          })), projects:result.projectOptions||[], total: result.total, pageSize: result.pageSize,
          calendar: result.calendar, months: result.months, date: result.date,
          month: result.date.slice(0, 7),
        }
      })
    },
    openProject(event:WechatMiniprogram.TouchEvent) {
      const code=event.currentTarget.dataset.code
      if(this.data.loading||!this.data.projectList||!this.data.projects.some(project=>project.code===code))return
      wx.navigateTo({url:routes.projectSessions+'?windowId='+encodeURIComponent(this.data.windowId)+'&itemCode='+encodeURIComponent(code)})
    },
    async selectDate(event: WechatMiniprogram.CustomEvent<{ value: number }>) {
      const date = toDateKey(event.detail.value)
      this.setData({ date, month: date.slice(0, 7), page: 1 })
      await this.refresh()
    },
    async changeMonth(event: WechatMiniprogram.CustomEvent<{ month: string }>) {
      this.setData({ month: event.detail.month, date: '', page: 1 })
      await this.refresh()
    },
    async selectPeriod(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
      this.setData({ period: event.detail.value, page: 1 })
      await this.refresh()
    },
    previous() {
      if (this.data.loading || this.data.page <= 1) return
      this.setData({ page: this.data.page - 1 })
      void this.refresh()
    },
    next() {
      if (this.data.loading || this.data.page * this.data.pageSize >= this.data.total) return
      this.setData({ page: this.data.page + 1 })
      void this.refresh()
    },
    selectSlot(event: WechatMiniprogram.TouchEvent) {
      const slot = this.data.slots.find(row => row.id === event.currentTarget.dataset.id)
      if (!slot || this.data.loading) return
      if(slot.unavailable||slot.tableAction==='原时段'||(slot.blockedBookingId&&!slot.activeBookingId))return
      const bookingId = slot.activeBookingId
      if (bookingId) {
        showBookingConflict(slot.blockReason || '这个时段已有预约，请查看原预约。', bookingId)
        return
      }
      const itemCode=this.data.itemCode
      if (slot.status !== 'open' || slot.remaining <= 0 ||
          !itemCode || !slot.items?.some(item => item.code === itemCode)) return
      const context = this.data.bookingId?'&bookingId='+encodeURIComponent(this.data.bookingId):this.data.reportId ? '&retest=1&reportId=' + encodeURIComponent(this.data.reportId) : ''
      wx.navigateTo({ url: routes.confirm + '?id=' + encodeURIComponent(slot.id) +
        '&items=' + encodeURIComponent(itemCode) + context })
    },
  },
})
