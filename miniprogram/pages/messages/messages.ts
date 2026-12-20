import {notificationService} from '../../services/notification.service'
import {loadResource,invalidateResource} from '../../utils/resource'
import {navigate,routes} from '../../utils/navigation'
import type {Notice} from '../../models/notifications'
const date=(value:string|null)=>value?value.slice(0,10):''
Component({
 data:{loading:true,error:'',page:1,pageSize:20,pageCount:0,total:0,unread:0,items:[] as Array<Notice&{date:string}>,detail:null as (Notice&{date:string})|null,id:''},
 methods:{
  onLoad(query:Record<string,string>){if(query.id)this.setData({id:query.id})},
  onShow(){void this.refresh()},
  onHide(){invalidateResource(this)},
  onUnload(){invalidateResource(this)},
  async refresh(){
   const id=this.data.id
   if(id)await loadResource(this,()=>notificationService.detail(id),v=>this.setData(v),detail=>({detail:{...detail,date:date(detail.publishedAt)}}))
   else await loadResource(this,()=>notificationService.page(this.data.page,this.data.pageSize),v=>this.setData(v),result=>({items:result.items.map(n=>({...n,date:date(n.publishedAt)})),total:result.total,pageCount:Math.ceil(result.total/this.data.pageSize),unread:result.unread||0,detail:null}))
  },
  open(event:WechatMiniprogram.TouchEvent){const id=event.currentTarget.dataset.id;if(typeof id==='string')navigate(routes.messages+'?id='+encodeURIComponent(id))},
  myFeedback(){navigate(routes.feedback+'?tab=mine')},
  openContext(){const d=this.data.detail?.destination;if(!d)return;
   // 「重新预约」复用详情页的改约链路：tab 页不能带 query，改约上下文走 globalData。
   // 停办/超时消息为 action=rebook；带 bookingId 时进入改约模式，未带时清空旧上下文，跳到场次列表自选。
   if(d.action==='rebook')getApp<IAppOption>().globalData.bookingToChange=d.bookingId||'';
   const simple:Record<string,string>={results:routes.results,sessions:routes.sessions,bookings:routes.bookings,exemption:routes.exempt,feedback:routes.feedback+'?tab=mine'};if(d.page==='advice'&&d.reportId)navigate(routes.advice+'?reportId='+encodeURIComponent(d.reportId));else if(simple[d.page])navigate(simple[d.page])},
  prev(){if(!this.data.loading&&this.data.page>1){this.setData({page:this.data.page-1});void this.refresh()}},
  next(){if(!this.data.loading&&this.data.page*this.data.pageSize<this.data.total){this.setData({page:this.data.page+1});void this.refresh()}},
 },
})
