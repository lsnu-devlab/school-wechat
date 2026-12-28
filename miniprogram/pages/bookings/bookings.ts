import { startRefresh, stopRefresh } from '../../utils/page-refresh'
import { navigate, routes } from '../../utils/navigation'
import { loadResource, invalidateResource } from '../../utils/resource'
import { cancelReasonText } from '../../utils/booking-view'
import type { Booking } from '../../models/fitness'
import {studentQueryService} from '../../services/student-query.service'
Component({
  data: { loading: true, refreshing:false, error: '', routes, pendingWindowId:'',hasReservedWindow:false, bookings: [] as Booking[], visibleBookings: [] as (Booking & { cancelReasonText?: string; itemNames?: string })[], page:1,total:0,pageSize:20,status: 'active' },
  methods: {
    onLoad(query: Record<string, string>) {
      this.setData({pendingWindowId:query.windowId||''})
    },
    onShow() {
      void this.refresh()
      startRefresh(this,()=>{if(!this.data.loading&&!this.data.refreshing&&this.data.visibleBookings.some(b=>b.status==='reserved'))void this.refresh(true)})
    },
    onHide() { stopRefresh(this);invalidateResource(this) },
    onUnload() { stopRefresh(this);invalidateResource(this) },
    async refresh(quiet=false) {
      await loadResource(this, () => studentQueryService.bookings(this.data.page,this.data.status),
        (value) => this.setData(value), (result) => ({bookings:result.items,visibleBookings:result.items.map(item=>({...item,cancelReasonText:cancelReasonText(item.cancelReason),itemNames:(item.items||[]).map(row=>row.name).join('、')})),total:result.total}),{silent:quiet===true})
    },
    updateReservedWindows(event:WechatMiniprogram.CustomEvent<{hasReserved:boolean}>) {
      this.setData({hasReservedWindow:event.detail.hasReserved})
      if(this.data.pendingWindowId&&event.detail.hasReserved){
        const id=this.data.pendingWindowId
        this.setData({pendingWindowId:''})
        const component=this.selectComponent('#reserved-booking-windows') as {viewReservation?:(event:unknown)=>void}
        component?.viewReservation?.({currentTarget:{dataset:{id}}})
      }
    },
    filter(rows: Booking[], status: string) {
      return status === 'all' ? rows : rows.filter(row => ['reserved', 'checked_in', 'entered'].includes(row.status))
    },
    async selectStatus(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
      const status = event.detail.value
      this.setData({status,page:1});await this.refresh()
    },
    previous(){if(!this.data.loading&&this.data.page>1){this.setData({page:this.data.page-1});void this.refresh()}},
    next(){if(!this.data.loading&&this.data.page*20<this.data.total){this.setData({page:this.data.page+1});void this.refresh()}},
    go(event: WechatMiniprogram.TouchEvent) {
      const url: unknown = event.currentTarget.dataset.url
      if (typeof url === 'string') navigate(url)
    },
    
  },
})
