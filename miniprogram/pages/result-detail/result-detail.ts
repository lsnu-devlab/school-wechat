import { navigate, routes } from '../../utils/navigation'
import { loadResource, invalidateResource } from '../../utils/resource'
import type { FitnessReport } from '../../models/fitness'
import { resultService } from '../../services/result.service'
import { getRetestEntry } from '../../utils/retest-view'
import type { RetestEntry } from '../../utils/retest-view'
Component({
  data: { loading: true, error: '', routes, id: '', report: null as FitnessReport | null, retestEntry: getRetestEntry(null) as RetestEntry },
  methods: {
    onLoad(query: Record<string, string>) {
      this.setData({ id: query.reportId || query.id || '' })
      void this.refresh()
    },
    onUnload() { invalidateResource(this) },
    async refresh() {
      await loadResource(this, () => resultService.getReport(this.data.id),
        (value) => this.setData(value), (report) => ({ report, retestEntry: getRetestEntry(report) }))
    },
    openOtherRetestSessions() {
      const reportId = this.data.id
      if (!reportId || this.data.retestEntry.status !== 'pending') return
      const { globalData } = getApp<IAppOption>()
      globalData.retestReportId = reportId
      globalData.bookingToChange = ''
      navigate(routes.sessions)
    },
    openRetest() {
      const entry = this.data.retestEntry
      if (!entry.url) return
      const app = getApp<IAppOption>()
      // 与成绩页一致：进入补测流程时写入，跳到其他预约页前清空。
      app.globalData.retestReportId = entry.retest ? this.data.id : ''
      // 补测与改约互斥：清掉改约残留，避免确认页误把补测当成改约、改掉原预约。
      if (entry.retest) app.globalData.bookingToChange = ''
      navigate(entry.url)
    },
    go(event: WechatMiniprogram.TouchEvent) {
      const url: unknown = event.currentTarget.dataset.url
      if (typeof url === 'string') navigate(url)
    },
    
  },
})

