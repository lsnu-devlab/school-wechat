import { studentQueryService } from '../../services/student-query.service'
import { loadResource, invalidateResource } from '../../utils/resource'
import { buildSlotView, bookedCodesForRound, type SlotItemChip, type SlotProjectView } from '../../utils/booking-projects-view'
import { routes } from '../../utils/navigation'
import type { ActiveBookingBrief, Booking, TestSlot } from '../../models/fitness'

type BrowserSlot = TestSlot & { activeBookingId?: string }
const unloadedPages = new WeakSet<object>()

/**
 * 二级选项目页（#74 二级预约）：
 * 场次列表只负责选时段；点「预约/改到此场次」后进入本页选择项目并去确认页。
 * - 已满 / 本轮已预约的项目置灰且不可点，全选只选可选项目；
 * - 改约保持原预约项目集合，目标场次缺项目/名额不足/时间重叠给出明确原因；
 * - 补测沿用本页：不限次数、可与普通预约共存，不按普通预约禁用项目。
 */
Component({
  data: {
    loading: true, loaded: false, error: '', refreshing: false, refreshError: '',
    id: '', date: '', bookingId: '', retestReportId: '', retest: false,
    slot: null as BrowserSlot | null, view: null as SlotProjectView | null,
    selected: [] as string[], activeBookings: [] as ActiveBookingBrief[],
    bookedCodes: [] as string[], changeCodes: [] as string[], original: null as Booking | null,
    existingBookingId: '', changeSummary: '', retestNotice: '',
  },
  methods: {
    onLoad(query: Record<string, string>) {
      this.setData({
        id: query.id || '', date: query.date || '', bookingId: query.bookingId || '',
        retestReportId: query.reportId || '', retest: !!query.reportId,
      })
    },
    onShow() { void this.refresh() },
    onHide() { invalidateResource(this) },
    onUnload() { unloadedPages.add(this); invalidateResource(this) },
    async onPullDownRefresh() { try { await this.refresh(true) } finally { wx.stopPullDownRefresh() } },
    refreshManually() { void this.refresh(true) },
    async refresh(quiet = false) {
      if (unloadedPages.has(this)) return
      await loadResource(this,
        () => studentQueryService.slotBrowser({
          date: this.data.date || undefined, page: 1, pageSize: 100, period: 'all',
          bookingId: this.data.bookingId || undefined, retestReportId: this.data.retestReportId || undefined,
        }),
        value => this.setData(value),
        result => {
          const slot = result.items.find(row => row.id === this.data.id)
          if (!slot) throw new Error('该场次已不存在或已下架，请返回场次列表')
          if (this.data.bookingId && !result.bookingId) throw new Error('原预约当前不可改约，请返回我的预约')
          if (!result.bookingId) getApp<IAppOption>().globalData.bookingToChange = ''
          const original = result.bookingId ? result.booking : null
          const changeCodes = original?.items?.length ? original.items.map(item => item.code) : []
          if (this.data.bookingId && !changeCodes.length) throw new Error('原预约未按项目预约，请取消后重新预约，或返回我的预约')
          const activeBookings = result.activeBookings || []
          // 普通预约把本轮已预约项目带上以禁用；改约保持原项目集合；补测不与普通预约互斥。
          const bookedCodes = this.data.retest ? [] : bookedCodesForRound(activeBookings, slot.roundId, original?.id || '')
          const view = buildSlotView(slot, {
            selected: this.data.selected, changeCodes: this.data.bookingId ? changeCodes : null,
            originalSlotId: original?.slotId, bookedCodes, activeBookings,
            excludeBookingId: original?.id, retest: this.data.retest, changing: !!this.data.bookingId,
          })
          const selected = this.data.bookingId ? changeCodes : view.chosen
          const changeSummary = original
            ? `原场次：${original.date} ${original.time} · 原项目：${original.items?.map(item => item.name).join('、') || '—'}（改约成功后原场次才释放）`
            : ''
          return {
            loaded: true, slot, view, selected, activeBookings, bookedCodes, changeCodes, original,
            existingBookingId: view.existingBookingId, changeSummary,
            retestNotice: this.data.retest ? '补测预约：不限次数，可与原预约共存；请选择需要补测的项目。' : '',
          }
        },
        { silent: quiet === true && this.data.loaded && !this.data.error })
    },
    /** 按当前选中态/上下文重新生成视图；已满或本轮已预约的项目选中态会被丢弃。 */
    buildView() {
      const slot = this.data.slot
      if (!slot) return
      const view = buildSlotView(slot, {
        selected: this.data.selected, changeCodes: this.data.bookingId ? this.data.changeCodes : null,
        originalSlotId: this.data.original?.slotId, bookedCodes: this.data.bookedCodes,
        activeBookings: this.data.activeBookings, excludeBookingId: this.data.original?.id,
        retest: this.data.retest, changing: !!this.data.bookingId,
      })
      this.setData({ view, selected: this.data.bookingId ? this.data.selected : view.chosen })
    },
    /** 逐项勾选/取消：改约时项目固定，已满/本轮已预约的项目不可点。 */
    onItemTap(event: WechatMiniprogram.TouchEvent) {
      if (this.data.bookingId) return
      const view = this.data.view
      if (!view || !view.selectable || view.existingBookingId) return
      const code = String(event.currentTarget.dataset.code)
      let chip: SlotItemChip | undefined
      for (const group of view.groups) { chip = group.items.find(item => item.code === code); if (chip) break }
      if (!chip || chip.disabled) return
      const current = this.data.selected.slice(), index = current.indexOf(code)
      if (index >= 0) current.splice(index, 1); else current.push(code)
      this.setData({ selected: current })
      this.buildView()
    },
    /** 一键全选/取消全选某一组：只选可选项目，已满/本轮已预约项目不进入选中。 */
    onGroupSelect(event: WechatMiniprogram.TouchEvent) {
      if (this.data.bookingId) return
      const view = this.data.view
      if (!view || !view.selectable || view.existingBookingId) return
      const groupKey = String(event.currentTarget.dataset.group)
      const group = view.groups.find(row => row.key === groupKey)
      if (!group || group.selectableCount === 0) return
      const selectableCodes = group.items.filter(item => !item.disabled).map(item => item.code)
      const allSelected = selectableCodes.every(code => this.data.selected.includes(code))
      const next = allSelected
        ? this.data.selected.filter(code => !selectableCodes.includes(code))
        : [...new Set([...this.data.selected, ...selectableCodes])]
      this.setData({ selected: next })
      this.buildView()
    },
    /** 去确认页：普通预约带 items；改约只带原 bookingId（项目由后端按原预约固定）；补测带原成绩。 */
    goConfirm() {
      const view = this.data.view, slot = this.data.slot
      if (!view || !slot) return
      if (view.existingBookingId) {
        wx.navigateTo({ url: routes.booking + '?id=' + encodeURIComponent(view.existingBookingId) }); return
      }
      if (!view.selectable || view.selectedCount === 0) return
      if (this.data.bookingId) {
        wx.navigateTo({ url: routes.confirm + '?id=' + encodeURIComponent(this.data.id) + '&bookingId=' + encodeURIComponent(this.data.bookingId) })
        return
      }
      const codes = view.groups.reduce<string[]>((all, group) => all.concat(group.items.filter(item => item.selected && !item.disabled).map(item => item.code)), [])
      if (!codes.length) return
      const retest = this.data.retestReportId ? '&retest=1&reportId=' + encodeURIComponent(this.data.retestReportId) : ''
      wx.navigateTo({ url: routes.confirm + '?id=' + encodeURIComponent(this.data.id) + '&items=' + encodeURIComponent(codes.join(',')) + retest })
    },
    backToSessions() { wx.navigateBack({ delta: 1 }) },
  },
})
