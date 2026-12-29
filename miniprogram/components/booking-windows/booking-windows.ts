import type { BookingWindow } from '../../../shared/booking-windows'
import { studentQueryService, type BookingCalendarDay } from '../../services/student-query.service'
import { formatShanghaiDateTime, toDateKey } from '../../utils/booking-view'
import { routes } from '../../utils/navigation'
import { getErrorMessage, ServiceError } from '../../services/service-error'
import { loadResource, invalidateResource } from '../../utils/resource'

function displayWindow(item:BookingWindow) {
  const start=formatShanghaiDateTime(item.startAt)
  const time=start.slice(-5)+'—'+formatShanghaiDateTime(item.endAt).slice(-5)
  return {...item,date:start.slice(0,10),time}
}

Component({
  properties: { reservedOnly: Boolean },
  data: {
    items: [] as ReturnType<typeof displayWindow>[], total: 0, page: 1,
    date:'', month:'', period:'all', calendar:[] as BookingCalendarDay[], months:{} as {first?:string;last?:string},
    changing:false,loading: true, error: '', busy: false, choice: null as ReturnType<typeof displayWindow> | null, cancelling: false,
  },
  pageLifetimes: {
    show() { void this.refresh() },
    hide() { invalidateResource(this) },
  },
  lifetimes: {
    attached() { void this.refresh() },
    detached() { invalidateResource(this) },
  },
  methods: {
    stopChange(){getApp<IAppOption>().globalData.windowToChange='';this.setData({changing:false})},
    async refresh() {
      this.setData({changing:!!getApp<IAppOption>().globalData.windowToChange})
      const reservedOnly=this.properties.reservedOnly
      const {page,date,month,period}=this.data
      const filters=reservedOnly?undefined:{date:date||undefined,month:month||undefined,period}
      await loadResource(this, () => studentQueryService.bookingWindows(page,reservedOnly?'reserved':'schedule',filters), value => this.setData(value),
        result => {
          return {
            total:result.total, items:result.items.map(displayWindow),
            ...(reservedOnly?{}:{page:result.page??page,date:result.date??date,calendar:result.calendar??[],months:result.months??{}}),
          }
        })
      if(reservedOnly&&!this.data.error)this.triggerEvent('loaded',{hasReserved:this.data.total>0})
    },
    selectDate(event:WechatMiniprogram.CustomEvent<{value:number}>) {
      const date=toDateKey(event.detail.value)
      this.setData({date,month:date.slice(0,7),page:1,period:'all'})
      return this.refresh()
    },
    changeMonth(event:WechatMiniprogram.CustomEvent<{month:string}>) {
      this.setData({date:'',month:event.detail.month,page:1,period:'all'})
      return this.refresh()
    },
    selectPeriod(event:WechatMiniprogram.CustomEvent<{value:string}>) {
      this.setData({period:event.detail.value,page:1})
      return this.refresh()
    },
    previous() { if(this.data.page>1&&!this.data.loading){this.setData({page:this.data.page-1});void this.refresh()} },
    next() { if(this.data.page*20<this.data.total&&!this.data.loading){this.setData({page:this.data.page+1});void this.refresh()} },
    viewReservation(event:WechatMiniprogram.TouchEvent) {
      const id=event.currentTarget.dataset.id
      if(this.data.items.some(row=>row.id===id&&row.reserved))
        wx.navigateTo({url:routes.booking+'?windowId='+encodeURIComponent(id)})
    },
    enter(id:string) {
      wx.navigateTo({
        url:routes.projectSessions+'?windowId='+encodeURIComponent(id),
        fail:()=>wx.showToast({icon:'none',title:'打开失败，请重试'}),
      })
    },
    showConflict(id?:string) {
      wx.showModal({
        title:'无法预约',content:'该大场次与已有一级预约时间重叠，请查看原预约或选择其他时间。',
        confirmText:'查看预约',cancelText:'继续选',showCancel:Boolean(id),
        success:result=>{if(result.confirm&&id)this.enter(id)},
      })
    },
    choose(event:WechatMiniprogram.TouchEvent) {
      const item=this.data.items.find(row=>row.id===event.currentTarget.dataset.id)
      if(!item||this.data.busy)return
      if(item.reserved){if(!this.data.changing)this.enter(item.id);return}
      if(item.blockedWindowId&&item.blockedWindowId!==getApp<IAppOption>().globalData.windowToChange)return
      if(item.canReserve||(this.data.changing&&item.blockedWindowId===getApp<IAppOption>().globalData.windowToChange))this.setData({choice:item,cancelling:false})
    },
    askCancel(event:WechatMiniprogram.TouchEvent) {
      const item=this.data.items.find(row=>row.id===event.currentTarget.dataset.id)
      if(item?.canCancel&&!this.data.busy)this.setData({choice:item,cancelling:true})
    },
    dismiss() { if(!this.data.busy)this.setData({choice:null}) },
    async confirm() {
      const choice=this.data.choice
      if(!choice||this.data.busy)return
      const cancelling=this.data.cancelling
      this.setData({busy:true})
      try {
        if(cancelling){
          await studentQueryService.cancelWindow(choice.id)
          this.setData({choice:null})
          await this.refresh()
        }else{
          const changing=getApp<IAppOption>().globalData.windowToChange
          const reservation=changing?await studentQueryService.rescheduleWindow(changing,choice.id):await studentQueryService.reserveWindow(choice.id)
          getApp<IAppOption>().globalData.windowToChange=''
          this.setData({
            choice:null,
            items:this.data.items.map(item=>item.id===reservation.id?displayWindow(reservation):item),
            calendar:this.data.calendar.map(day=>day.date===choice.date?{...day,reserved:true}:day),
          })
          this.enter(reservation.id)
        }
      } catch(error) {
        if(error instanceof ServiceError&&error.code==='DUPLICATE_BOOKING'){
          const details=error.details as {windowId?:unknown}|undefined
          this.showConflict(typeof details?.windowId==='string'?details.windowId:undefined)
        }else wx.showToast({icon:'none',title:getErrorMessage(error)})
        this.setData({choice:null})
        await this.refresh()
      } finally {this.setData({busy:false})}
    },
  },
})
