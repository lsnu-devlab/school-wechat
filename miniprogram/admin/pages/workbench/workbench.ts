import {teacherQueryService} from '../../services/query.service'
import type { AdminSession } from '../../models'
import { stateText, retire } from '../../view'
import { loadResource, invalidateResource } from '../../../utils/resource'
import { authService } from '../../../services/auth.service'
import { getImpersonation, getPlatformSession } from '../../../services/cloud-client'
Component({
  data: {
    group:'indoor',groups:[{value:'pullup',label:'引体向上'},{value:'sprint',label:'50米跑'},{value:'endurance',label:'800/1000米跑'},{value:'indoor',label:'室内项目'},{value:'all',label:'全部'}],
    page:1,total:0,pageSize:20,loading: true,
    loaded:false,refreshing:false,refreshError:'',
    error: '',
    today: '',
    sessions: [] as (AdminSession & { stateText: string })[],
    counts: { booked: 0, checkedIn: 0 },
    pendingExemptions: 0,
    canReviewExemptions: false,
  },
  methods: {
    onShow() {
      const roles = getPlatformSession()?.roles ?? []
      this.setData({canReviewExemptions:roles.includes('administrator')&&!roles.includes('super_administrator')&&!getImpersonation()})
      void this.refresh()
    },
    onHide(){invalidateResource(this)},
    onUnload() {
      invalidateResource(this)
      retire(this)
    },
    async refresh() {
      await loadResource(this,()=>teacherQueryService.workbench(this.data.page,this.data.group),
        value=>this.setData(value),result=>({
          loaded:true,today:result.day,sessions:result.items.map(item=>({...item,stateText:stateText[item.state]})),
          counts:result.counts,total:result.total,pendingExemptions:0,
        }),{silent:this.data.loaded&&!this.data.error})
    },
    selectGroup(event:WechatMiniprogram.CustomEvent<{value:string}>) {
      const group=event.detail.value
      if(group===this.data.group||!this.data.groups.some(item=>item.value===group))return
      this.setData({group,page:1,loaded:false,sessions:[],counts:{booked:0,checkedIn:0},total:0})
      return this.refresh()
    },
    exemptReview() {
      if (!this.data.canReviewExemptions) return
      wx.navigateTo({ url: '/admin/pages/exempt-review/exempt-review' })
    },
    previous(){if(!this.data.loading&&!this.data.refreshing&&this.data.page>1){this.setData({page:this.data.page-1});void this.refresh()}},
    next(){if(!this.data.loading&&!this.data.refreshing&&this.data.page*20<this.data.total){this.setData({page:this.data.page+1});void this.refresh()}},
    scan() {
      wx.navigateTo({ url: '/admin/pages/checkin/checkin' })
    },
    bookings(event: WechatMiniprogram.TouchEvent) {
      const id = event.currentTarget.dataset.id
      wx.navigateTo({
        url:
          '/admin/pages/bookings/bookings' +
          (typeof id === 'string'
            ? '?sessionId=' + encodeURIComponent(id)
            : ''),
      })
    },
    switchIdentity() {
      void authService.logout().catch(() => {})
      wx.reLaunch({ url: '/pages/login/login' })
    },
  },
})
