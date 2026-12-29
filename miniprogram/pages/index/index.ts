import {studentQueryService,type NextBooking} from '../../services/student-query.service'
import {startRefresh,stopRefresh} from '../../utils/page-refresh'
import {navigate,routes,syncTabBar} from '../../utils/navigation'
import {notificationService} from '../../services/notification.service'
import {loadResource,invalidateResource} from '../../utils/resource'
import type {Notice} from '../../models/notifications'
const bookingOwners=new WeakMap<object,object>()
Component({
 data:{loading:false,error:'',routes,messageLoading:false,messageError:'',nextBooking:null as NextBooking|null,bookingLoading:false,bookingError:'',messages:[] as Notice[],unread:0},
 methods:{
  bookingOwner(){let owner=bookingOwners.get(this);if(!owner){owner={};bookingOwners.set(this,owner)}return owner},
  async refreshBooking(){await loadResource(this.bookingOwner(),()=>studentQueryService.nextBooking(),
   value=>{this.setData({...(value.loading!==undefined?{bookingLoading:value.loading===true}:{}),...(value.error!==undefined?{bookingError:typeof value.error==='string'?value.error:''}:{})})},
   result=>{this.setData({nextBooking:result});return {}}
  )},
  openNextBooking(){
   const booking=this.data.nextBooking
   if(!booking)return
   navigate(booking.kind==='window'?routes.bookings+'?windowId='+encodeURIComponent(booking.id):routes.booking+'?id='+encodeURIComponent(booking.id))
  },

  onShow(){syncTabBar(this);void this.refresh();void this.refreshBooking();startRefresh(this,()=>{if(!this.data.bookingLoading)void this.refreshBooking()})},
  onHide(){stopRefresh(this);invalidateResource(this);invalidateResource(this.bookingOwner())},onUnload(){stopRefresh(this);invalidateResource(this);invalidateResource(this.bookingOwner())},
  async refresh(){await loadResource(this,()=>notificationService.page(1,3),value=>{const {loading,error,...rest}=value;this.setData({...rest,...(loading!==undefined?{messageLoading:loading===true}:{}),...(error!==undefined?{messageError:typeof error==='string'?error:''}:{})})},result=>({messages:result.items,unread:result.unread||0}))},
  openMessage(event:WechatMiniprogram.TouchEvent){const id=event.currentTarget.dataset.id;if(typeof id==='string')navigate(routes.messages+'?id='+encodeURIComponent(id))},
  go(event:WechatMiniprogram.TouchEvent){const url=event.currentTarget.dataset.url;if(typeof url==='string')navigate(url)},
 },
})
