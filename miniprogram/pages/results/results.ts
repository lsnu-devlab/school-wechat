import { studentQueryService } from '../../services/student-query.service'
import type { QueryPage } from '../../services/student-query.service'
import { loadResource, invalidateResource } from '../../utils/resource'
import type { FitnessReport } from '../../models/fitness'
import { resultService } from '../../services/result.service'
import { syncTabBar, routes, navigate } from '../../utils/navigation'
import { getRetestEntry } from '../../utils/retest-view'
import type { RetestEntry } from '../../utils/retest-view'

type RecordOption = { label: string; value: string }

type ResultViewData = {
  reports: FitnessReport[]
  total: number
  selectedIndex: number
  selected: FitnessReport | null
  desiredReportId: string
  retestEntry: RetestEntry
  recordOptions: RecordOption[]
  choices: string[]
}

const PAGE_SIZE = 20

/** 切换记录下拉框里显示的一行文字。 */
function reportLabel(report: FitnessReport): string {
  return report.academicYear + ' · ' + report.batch
}

/** 把成绩列表整理成下拉选项和标题列表。 */
function buildReportOptions(reports: FitnessReport[]) {
  return {
    recordOptions: reports.map(report => ({ label: reportLabel(report), value: report.id })),
    choices: reports.map(reportLabel),
  }
}

/** 列表结果 + 当前报告 → 页面要显示的全部数据。补考入口只在这里做一次展示翻译。 */
function buildResultView(
  result: QueryPage<FitnessReport>,
  selectedIndex: number,
  selected: FitnessReport | null,
): ResultViewData {
  return {
    reports: result.items,
    total: result.total,
    selectedIndex,
    selected,
    desiredReportId: selected?.id || '',
    retestEntry: getRetestEntry(selected),
    ...buildReportOptions(result.items),
  }
}

Component({
  data: {
    // 加载和分页状态
    desiredReportId: '',
    pageVisible: true,
    page: 1,
    total: 0,
    pageSize: PAGE_SIZE,
    loading: true,
    error: '',

    // 成绩记录与当前选中报告
    reports: [] as FitnessReport[],
    selectedIndex: 0,
    selected: null as FitnessReport | null,
    recordPickerVisible: false,
    recordOptions: [] as RecordOption[],
    choices: [] as string[],

    // 补考入口的展示指令；还没有报告时默认隐藏
    retestEntry: getRetestEntry(null) as RetestEntry,
  },
  methods: {
    onShow() {
      this.setData({ pageVisible: true })
      syncTabBar(this)
      void this.refresh()
    },
    onHide() {
      this.setData({ pageVisible: false })
      invalidateResource(this)
      this.closeRecordPicker()
    },
    onUnload() {
      this.setData({ pageVisible: false })
      invalidateResource(this)
    },
    goAnalysis() {
      this.openReportPage(routes.analysis)
    },
    goAdvice() {
      this.openReportPage(routes.advice)
    },
    /** 成绩列表 → 单次体测详情；详情页复用同一份补考翻译结果。 */
    goDetail() {
      this.openReportPage(routes.result)
    },
    /** 补考入口：可跳转时先放好跨页上下文，再走统一导航。 */
    openOtherRetestSessions() {
      const reportId = this.data.selected?.id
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
      // 只有 eligible 才进入补测流程；pending 等其他可跳转状态必须清掉旧上下文，避免场次页误入补测模式。
      app.globalData.retestReportId = entry.retest ? (this.data.selected?.id || '') : ''
      // 补测与改约互斥：从改约页切回来时必须清掉旧预约 ID，否则确认页会误走改约、改掉原预约。
      if (entry.retest) app.globalData.bookingToChange = ''
      navigate(entry.url)
    },
    openReportPage(route: string) {
      const reportId = this.data.selected ? this.data.selected.id : ''
      if (!reportId) {
        wx.showToast({ title: '请先选择体测记录', icon: 'none' })
        return
      }
      wx.navigateTo({
        url: route + '?reportId=' + encodeURIComponent(reportId),
        fail: error => {
          console.error('成绩详情入口跳转失败', route, error.errMsg)
          wx.showToast({
            title: /limit|stack|层级/i.test(error.errMsg) ? '页面层级已满，请返回后重试' : '页面暂时无法打开，请重新编译后重试',
            icon: 'none',
          })
        },
      })
    },
    openRecordPicker() {
      this.setData({ recordPickerVisible: true })
    },
    closeRecordPicker() {
      this.setData({ recordPickerVisible: false })
    },
    confirmRecord(event: WechatMiniprogram.CustomEvent<{ value: string[] }>) {
      const selectedId = event.detail.value[0]
      const selectedIndex = this.data.reports.findIndex(report => report.id === selectedId)
      if (selectedIndex >= 0) {
        this.selectReport({ detail: { value: String(selectedIndex) } } as WechatMiniprogram.CustomEvent<{ value: string }>)
      }
      this.closeRecordPicker()
    },
    /** 刷新列表，并重新查询当前选中记录的完整报告。 */
    async refresh() {
      const fetchResult = async () => {
        const result = await studentQueryService.reports(this.data.page)
        const desiredId = this.data.desiredReportId || this.data.selected?.id
        const selectedIndex = Math.max(0, result.items.findIndex(report => report.id === desiredId))
        const current = result.items[selectedIndex]
        // 页面已经离开时不再继续查详情，避免无意义的请求。
        const selected = this.data.pageVisible && current
          ? await resultService.getReport(current.id)
          : null
        return { result, selectedIndex, selected }
      }

      await loadResource(
        this,
        fetchResult, // 1. 取数据
        value => this.setData(value), // 2. 加载成功后写入页面
        ({ result, selectedIndex, selected }) => buildResultView(result, selectedIndex, selected), // 3. 整理成展示数据
      )
    },
    goToPage(page: number) {
      this.setData({ page, selected: null, desiredReportId: '' })
      void this.refresh()
    },
    previous() {
      if (this.data.loading || this.data.page <= 1) return
      this.goToPage(this.data.page - 1)
    },
    next() {
      if (this.data.loading || this.data.page * this.data.pageSize >= this.data.total) return
      this.goToPage(this.data.page + 1)
    },
    /** 切换被选中的成绩记录，并重新翻译它的补考入口。 */
    async selectReport(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
      const selectedIndex = Number(event.detail.value)
      const report = this.data.reports[selectedIndex]
      if (!Number.isInteger(selectedIndex) || !report) return

      const reportId = report.id
      this.setData({ desiredReportId: reportId })
      await loadResource(
        this,
        () => resultService.getReport(reportId),
        value => this.setData(value),
        selected => ({
          selectedIndex,
          selected,
          desiredReportId: reportId,
          retestEntry: getRetestEntry(selected),
        }),
      )
    },
  },
})
