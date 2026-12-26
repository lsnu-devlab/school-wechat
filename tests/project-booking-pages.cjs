// issue #74：小程序二级选项目页（二级预约）、场次列表入口、确认页提交/满额弹窗、详情与列表项目展示。
const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('../cloudfunctions/node_modules/typescript')
require.extensions['.ts'] = (m, f) => m._compile(ts.transpileModule(fs.readFileSync(f, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: f }).outputText, f)

const { buildSlotView, slotGroups, bookedCodesForRound, overlappingBookings, chipStateText } = require('../miniprogram/utils/booking-projects-view.ts')
const { studentQueryService } = require('../miniprogram/services/student-query.service.ts')
const { appointmentService } = require('../miniprogram/services/appointment.service.ts')
const { identityService } = require('../miniprogram/services/identity.service.ts')
const { ServiceError } = require('../miniprogram/services/service-error.ts')

const INDOOR = [
  { code: 'height', name: '身高', category: 'indoor', venue: '文体中心一楼', capacity: 5, remaining: 5 },
  { code: 'weight', name: '体重', category: 'indoor', venue: '文体中心一楼', capacity: 5, remaining: 5 },
  { code: 'vital', name: '肺活量', category: 'indoor', venue: '文体中心一楼', capacity: 5, remaining: 5 },
  { code: 'jump', name: '立定跳远', category: 'indoor', venue: '文体中心一楼', capacity: 5, remaining: 5 },
  { code: 'reach', name: '坐位体前屈', category: 'indoor', venue: '文体中心一楼', capacity: 5, remaining: 5 },
]
const OUTDOOR = [
  { code: 'pullup', name: '引体向上', category: 'outdoor', venue: '田径场', capacity: 5, remaining: 5 },
  { code: 'sprint', name: '50米跑', category: 'outdoor', venue: '田径场', capacity: 5, remaining: 5 },
  { code: 'run1000', name: '1000米跑', category: 'outdoor', venue: '田径场', capacity: 5, remaining: 5 },
]
const MALE_ITEMS = [...INDOOR, ...OUTDOOR]
function slot(extra = {}) {
  return {
    id: 's1', roundId: 'r1', date: '2026-12-24', time: '09:00—10:00', location: '文体中心一楼 / 田径场',
    campus: '苏稽校区', startAt: '2026-12-24T01:00:00.000Z', endAt: '2026-12-24T02:00:00.000Z',
    cancelUntil: '2026-12-24T00:30:00.000Z', bookingDeadline: '2026-12-24T00:00:00.000Z',
    checkInDeadline: '2026-12-24T01:15:00.000Z', remaining: 40, capacity: 40, status: 'open', statusText: '可预约',
    items: MALE_ITEMS, ...extra,
  }
}
function laterSlot(extra = {}) { // 10:00—11:00，与 s1 首尾相接不重叠
  return slot({ id: 's2', time: '10:00—11:00', startAt: '2026-12-24T02:00:00.000Z', endAt: '2026-12-24T03:00:00.000Z', ...extra })
}
function overlapSlot(extra = {}) { // 09:30—10:30，与 s1 重叠
  return slot({ id: 's9', time: '09:30—10:30', startAt: '2026-12-24T01:30:00.000Z', endAt: '2026-12-24T02:30:00.000Z', ...extra })
}
function brief(extra = {}) {
  return {
    id: 'b1', slotId: 's1', roundId: 'r1', date: '2026-12-24', time: '09:00—10:00',
    startAt: '2026-12-24T01:00:00.000Z', endAt: '2026-12-24T02:00:00.000Z', retest: false,
    items: [{ code: 'vital', name: '肺活量' }], ...extra,
  }
}
function originalBooking(extra = {}) {
  return {
    id: 'b1', slotId: 's1', roundName: '2026—2027 第一次', date: '2026-12-24', time: '09:00—10:00',
    location: '文体中心一楼 / 田径场', status: 'reserved', statusText: '已预约', credential: 'code', notice: '',
    actions: { cancel: true, reschedule: true, abandon: false },
    items: [{ code: 'vital', name: '肺活量', venue: '文体中心一楼' }, { code: 'sprint', name: '50米跑', venue: '田径场' }],
    ...extra,
  }
}
function response(items, extra = {}) {
  return {
    items, total: items.length, page: 1, pageSize: 20, date: '2026-12-24',
    calendar: [{ date: '2026-12-24', status: 'open', remaining: 1 }], months: { first: '2026-12', last: '2026-12' },
    booking: null, bookingId: '', activeBookings: [], ...extra,
  }
}
function page(relative) {
  let definition
  global.Component = value => { definition = value }
  const file = path.resolve(__dirname, '../miniprogram', relative)
  delete require.cache[require.resolve(file)]
  require(file)
  delete global.Component
  const instance = { data: JSON.parse(JSON.stringify(definition.data)), setData(value) { Object.assign(this.data, value) } }
  for (const [key, method] of Object.entries(definition.methods || {})) instance[key] = method.bind(instance)
  return instance
}
function wxMock(navigated, redirected) {
  return {
    navigateTo: input => navigated.push(input.url), redirectTo: input => redirected.push(input.url),
    switchTab: input => navigated.push(input.url), navigateBack: input => navigated.push('back:' + ((input && input.delta) || 1)),
    showToast() {}, stopPullDownRefresh() {},
    getStorageSync() { return '' }, setStorageSync() {}, removeStorageSync() {},
  }
}

test('项目分组：苏稽按室内外分组各自场地，海棠合并为一组；已满/已预约项目标记禁用', () => {
  const suji = slot()
  const groups = slotGroups(suji, [])
  assert.deepEqual(groups.map(g => g.key), ['indoor', 'outdoor'])
  assert.equal(groups[0].venue, '文体中心一楼')
  assert.equal(groups[0].selectLabel, '全选室内')
  assert.equal(groups[1].venue, '田径场')
  assert.equal(groups[1].selectLabel, '全选室外')
  assert.deepEqual(groups[0].items.map(i => i.name), ['身高', '体重', '肺活量', '立定跳远', '坐位体前屈'])
  assert.deepEqual(groups[1].items.map(i => i.name), ['引体向上', '50米跑', '1000米跑'])
  assert.equal(groups[0].selectableCount, 5)
  assert.equal(groups[0].allSelected, false)
  const haitang = slot({ id: 's2', campus: '海棠校区', location: '北校区操场', items: MALE_ITEMS.map(i => ({ ...i, venue: '北校区操场' })) })
  const merged = slotGroups(haitang, [])
  assert.equal(merged.length, 1)
  assert.equal(merged[0].key, 'all')
  assert.equal(merged[0].title, '全部项目')
  assert.equal(merged[0].venue, '北校区操场')
  assert.equal(merged[0].selectLabel, '全选')
  assert.equal(merged[0].items.length, 8)
  const marked = slotGroups(slot({ items: MALE_ITEMS.map(i => i.code === 'height' ? { ...i, remaining: 0 } : i) }), [], { bookedCodes: ['vital'] })
  const indoor = marked[0]
  assert.equal(indoor.selectableCount, 3)
  const chip = code => indoor.items.find(i => i.code === code)
  assert.equal(chip('height').full, true); assert.equal(chip('height').disabled, true)
  assert.equal(chip('vital').alreadyBooked, true); assert.equal(chip('vital').disabled, true)
  assert.equal(chip('weight').disabled, false)
  assert.equal(chipStateText(chip('height')), '已约满')
  assert.equal(chipStateText(chip('vital')), '已预约')
  assert.equal(chipStateText(chip('weight')), '余 5')
  // 全选/取消全选只看可选项目：选中 height/weight/jump 即视为室内组已全选。
  const partial = slotGroups(slot({ items: MALE_ITEMS.map(i => i.code === 'height' ? { ...i, remaining: 0 } : i) }), ['weight', 'jump', 'reach'], { bookedCodes: ['vital'] })
  assert.equal(partial[0].allSelected, true)
})

test('普通视图：已满/本轮已预约项目置灰且不进入选中；时间重叠场次不可约并给出时段', () => {
  const withFull = slot({ items: MALE_ITEMS.map(i => i.code === 'height' ? { ...i, remaining: 0 } : i) })
  const view = buildSlotView(withFull, { selected: ['height', 'reach', 'vital'], bookedCodes: ['reach'] })
  assert.deepEqual(view.chosen, ['vital'])
  assert.equal(view.selectedCount, 1)
  assert.equal(view.availableCount, 6)
  assert.equal(view.selectable, true)
  assert.equal(view.actionText, '预约')
  assert.equal(view.confirmText, '去确认')
  assert.deepEqual(view.alreadyBookedCodes, ['reach'])
  assert.equal(view.blockedReason, '')
  const chips = view.groups.flatMap(g => g.items)
  assert.equal(chips.find(i => i.code === 'height').disabled, true)
  assert.equal(chips.find(i => i.code === 'reach').alreadyBooked, true)
  assert.equal(chips.find(i => i.code === 'vital').disabled, false)
  assert.equal(chips.find(i => i.code === 'vital').selected, true)
  const allFull = buildSlotView(slot({ items: MALE_ITEMS.map(i => ({ ...i, remaining: 0 })) }), { selected: [] })
  assert.equal(allFull.availableCount, 0)
  assert.equal(allFull.selectable, false)
  assert.equal(allFull.actionText, '暂无可约')
  assert.equal(allFull.blockedReason, '本轮可约项目均已预约或已约满')
  const closed = buildSlotView(slot({ status: 'closed', statusText: '预约已截止' }), { selected: [] })
  assert.equal(closed.selectable, false)
  assert.equal(closed.blockedReason, '预约已截止')
  assert.equal(closed.groups[0].items.every(chip => chip.disabled), true)
  const existing = buildSlotView(slot({ activeBookingId: 'b-old' }), { selected: [], changeCodes: null })
  assert.equal(existing.existingBookingId, 'b-old')
  assert.equal(existing.selectable, false)
  assert.equal(existing.actionText, '查看预约')
  assert.equal(existing.confirmText, '查看预约')
  // 不同场次同时间重叠：不可约，提示具体时段。
  const other = brief({ id: 'b2', slotId: 's2', time: '09:30—10:30', startAt: '2026-12-24T01:30:00.000Z', endAt: '2026-12-24T02:30:00.000Z' })
  const conflict = buildSlotView(slot(), { activeBookings: [other], retest: false })
  assert.deepEqual(conflict.conflictTimes, ['09:30—10:30'])
  assert.equal(conflict.selectable, false)
  assert.equal(conflict.actionText, '暂无可约')
  assert.equal(conflict.blockedReason, '该时段与已预约的 09:30—10:30 时间重叠')
  // 不同轮次、补测与普通预约之间不按时间重叠互相阻止。
  assert.equal(buildSlotView(slot(), { activeBookings: [{ ...other, roundId: 'r2' }], retest: false }).selectable, true)
  assert.equal(buildSlotView(slot(), { activeBookings: [other], retest: true }).selectable, true)
  const retestConflict = buildSlotView(slot({ isRetest: true }), { activeBookings: [{ ...other, retest: true }], retest: true })
  assert.equal(retestConflict.selectable, false)
  // 同轮普通预约已占用的项目按轮次汇总；补测占用不计入普通项目唯一。
  const active = [brief({ items: [{ code: 'vital', name: '肺活量' }] }), brief({ id: 'b2', retest: true, items: [{ code: 'sprint', name: '50米跑' }] }), brief({ id: 'b3', roundId: 'r2', items: [{ code: 'jump', name: '立定跳远' }] })]
  assert.deepEqual(bookedCodesForRound(active, 'r1'), ['vital'])
  assert.deepEqual(overlappingBookings(active, overlapSlot()).map(row => row.id), ['b1'])
})

test('改约视图：项目固定，缺项目/名额不足/原场次/时间重叠/旧整场均给出明确原因', () => {
  const view = buildSlotView(laterSlot(), { selected: [], changeCodes: ['vital', 'sprint'] })
  assert.equal(view.selectable, true)
  assert.deepEqual(view.chosen, ['vital', 'sprint'])
  assert.equal(view.selectedCount, 2)
  assert.equal(view.actionText, '改到此场次')
  assert.equal(view.confirmText, '确认改约')
  const missing = buildSlotView(laterSlot({ items: MALE_ITEMS.filter(i => i.code !== 'sprint') }), { selected: [], changeCodes: ['vital', 'sprint'] })
  assert.equal(missing.selectable, false)
  assert.deepEqual(missing.chosen, ['vital'])
  assert.deepEqual(missing.missingCodes, ['sprint'])
  assert.deepEqual(missing.missingNames, ['50米跑'])
  assert.equal(missing.actionText, '不适用')
  assert.equal(missing.blockedReason, '目标场次未开放：50米跑')
  const full = buildSlotView(laterSlot({ items: MALE_ITEMS.map(i => i.code === 'sprint' ? { ...i, remaining: 0 } : i) }), { selected: [], changeCodes: ['vital', 'sprint'] })
  assert.equal(full.selectable, false)
  assert.deepEqual(full.fullCodes, ['sprint'])
  assert.equal(full.blockedReason, '目标场次名额不足：50米跑')
  assert.equal(full.groups.flatMap(g => g.items).find(i => i.code === 'sprint').disabled, true)
  const original = buildSlotView(slot(), { selected: [], changeCodes: ['vital', 'sprint'], originalSlotId: 's1' })
  assert.equal(original.originalSlot, true)
  assert.equal(original.selectable, false)
  assert.equal(original.blockedReason, '当前预约所在场次')
  // 改约排除原预约自身；其他有效预约与目标时段重叠仍然阻止。
  const b1 = brief({ id: 'b1', slotId: 's1', time: '09:00—10:00', items: [{ code: 'vital', name: '肺活量' }, { code: 'sprint', name: '50米跑' }] })
  const b2 = brief({ id: 'b2', slotId: 's2', time: '10:00—11:00', startAt: '2026-12-24T02:00:00.000Z', endAt: '2026-12-24T03:00:00.000Z', items: [{ code: 'jump', name: '立定跳远' }] })
  const overlap = buildSlotView(overlapSlot(), { changeCodes: ['vital', 'sprint'], activeBookings: [b1, b2], excludeBookingId: 'b1', originalSlotId: 's1' })
  assert.deepEqual(overlap.conflictTimes, ['10:00—11:00'])
  assert.equal(overlap.selectable, false)
  assert.equal(overlap.blockedReason, '该时段与已预约的 10:00—11:00 时间重叠')
  assert.equal(buildSlotView(laterSlot(), { changeCodes: ['vital'], activeBookings: [b1], excludeBookingId: 'b1' }).selectable, true)
  // 旧整场目标不适用；原预约是整场时也不能改到项目场次。
  assert.equal(buildSlotView(slot({ items: undefined }), { selected: [], changeCodes: ['vital'] }).legacyBlocked, true)
  assert.equal(buildSlotView(slot({ items: undefined }), { selected: [], changeCodes: ['vital'] }).selectable, false)
  const fromLegacy = buildSlotView(laterSlot(), { selected: [], changing: true })
  assert.equal(fromLegacy.selectable, false)
  assert.equal(fromLegacy.legacyBlocked, true)
  assert.match(fromLegacy.blockedReason, /整场预约不支持改到项目场次/)
})

test('场次页：本轮已预约摘要、项目场次只显示入口；已约/时间重叠/旧整场行为正确', async () => {
  const oldWx = global.wx, oldGetApp = global.getApp
  const navigated = [], redirected = [], app = { globalData: {} }
  global.wx = wxMock(navigated, redirected); global.getApp = () => app
  const oldSlotBrowser = studentQueryService.slotBrowser
  const s1 = slot({ activeBookingId: 'b1' })
  const s2 = laterSlot()
  const s9 = overlapSlot()
  const legacy = slot({ id: 'legacy', items: undefined, location: '旧操场', activeBookingId: '' })
  const b1 = brief()
  studentQueryService.slotBrowser = async () => response([s1, s2, s9, legacy], { activeBookings: [b1] })
  try {
    const sessions = page('../miniprogram/pages/sessions/sessions.ts')
    await sessions.refresh()
    assert.equal(sessions.data.visibleSlots.length, 4)
    assert.equal(sessions.data.activeBookings.length, 1)
    assert.equal(sessions.data.activeBookings[0].itemsText, '肺活量')
    assert.equal(sessions.data.activeBookings[0].time, '09:00—10:00')
    // 已在本场次预约 → 查看预约。
    const bookedView = sessions.data.visibleSlots[0]
    assert.equal(bookedView.existingBookingId, 'b1')
    assert.equal(bookedView.actionText, '查看预约')
    assert.equal(bookedView.actionDisabled, false)
    assert.equal(bookedView.projectSummary, '8 个项目 · 已预约')
    // 其他场次仍可进入二级页选项目；本轮已约项目在列表中提示、在二级页禁用。
    const openView = sessions.data.visibleSlots[1]
    assert.equal(openView.selectable, true)
    assert.equal(openView.actionText, '预约')
    assert.equal(openView.actionDisabled, false)
    assert.equal(openView.availableCount, 7)
    assert.deepEqual(openView.alreadyBookedCodes, ['vital'])
    assert.equal(openView.bookedSummary, '本轮已约：肺活量')
    assert.equal(openView.projectSummary, '8 个项目 · 可选 7 项')
    // 时间与已预约场次重叠 → 卡片上明确原因且不能进入。
    const overlapView = sessions.data.visibleSlots[2]
    assert.deepEqual(overlapView.conflictTimes, ['09:00—10:00'])
    assert.equal(overlapView.selectable, false)
    assert.equal(overlapView.actionText, '暂无可约')
    assert.equal(overlapView.actionDisabled, true)
    assert.equal(overlapView.blockedReason, '该时段与已预约的 09:00—10:00 时间重叠')
    // 点预约 → 二级选项目页（带日期）；点已预约 → 预约详情；被阻止/已约的场次不跳二级页。
    sessions.onProjectAction({ currentTarget: { dataset: { slot: 's2' } } })
    assert.equal(navigated.pop(), '/pages/booking-projects/booking-projects?id=s2&date=2026-12-24')
    sessions.onProjectAction({ currentTarget: { dataset: { slot: 's1' } } })
    assert.equal(navigated.pop(), '/pages/booking-detail/booking-detail?id=b1')
    const before = navigated.length
    sessions.onProjectAction({ currentTarget: { dataset: { slot: 's9' } } })
    assert.equal(navigated.length, before)
    // 旧整场仍然直接去确认页，不经过二级页。
    assert.equal(sessions.data.visibleSlots[3].projectMode, false)
    sessions.selectSlot({ currentTarget: { dataset: { id: 'legacy' } } })
    assert.equal(navigated.pop(), '/pages/booking-confirm/booking-confirm?id=legacy')
    // 场次页 WXML 不再内联项目 chips；入口走二级页。
    const wxml = fs.readFileSync(path.resolve(__dirname, '../miniprogram/pages/sessions/sessions.wxml'), 'utf8')
    assert.equal(wxml.includes('onItemTap'), false)
    assert.equal(wxml.includes('onGroupSelect'), false)
    assert.equal(wxml.includes('project-chip'), false)
    assert.match(wxml, /onProjectAction/)
    assert.match(wxml, /active-bookings/)
    assert.ok(JSON.parse(fs.readFileSync(path.resolve(__dirname, '../miniprogram/app.json'), 'utf8')).pages.includes('pages/booking-projects/booking-projects'))
  } finally {
    studentQueryService.slotBrowser = oldSlotBrowser
    global.wx = oldWx; if (oldGetApp === undefined) delete global.getApp; else global.getApp = oldGetApp
  }
})

test('场次页：补测模式进二级页带原成绩；改约模式显示受阻原因并带 bookingId 进入二级页', async () => {
  const oldWx = global.wx, oldGetApp = global.getApp
  const navigated = [], redirected = [], app = { globalData: {} }
  global.wx = wxMock(navigated, redirected); global.getApp = () => app
  const oldSlotBrowser = studentQueryService.slotBrowser
  try {
    // 补测：补测场次也走二级选项目页，URL 带 retest/reportId，不拼 bookingId。
    const retestSlot = slot({ id: 'rt1', isRetest: true })
    studentQueryService.slotBrowser = async query => response([retestSlot], { activeBookings: [] })
    const retestPage = page('../miniprogram/pages/sessions/sessions.ts')
    retestPage.setData({ retestReportId: 'rpt-1' })
    await retestPage.refresh()
    retestPage.onProjectAction({ currentTarget: { dataset: { slot: 'rt1' } } })
    assert.equal(navigated.pop(), '/pages/booking-projects/booking-projects?id=rt1&date=2026-12-24&retest=1&reportId=rpt-1')
    // 改约：原场次 / 缺项目均显示原因；可选目标可进入二级页并带 bookingId。
    const original = originalBooking()
    const valid = laterSlot()
    const missing = slot({ id: 's3', time: '11:00—12:00', startAt: '2026-12-24T03:00:00.000Z', endAt: '2026-12-24T04:00:00.000Z', items: MALE_ITEMS.filter(i => i.code !== 'sprint') })
    const legacy = slot({ id: 'legacy', items: undefined, activeBookingId: '' })
    studentQueryService.slotBrowser = async query => response([slot({ activeBookingId: 'b1' }), valid, missing, legacy], {
      bookingId: 'b1', booking: original, activeBookings: [brief({ items: [{ code: 'vital', name: '肺活量' }, { code: 'sprint', name: '50米跑' }] })],
    })
    const changePage = page('../miniprogram/pages/sessions/sessions.ts')
    changePage.setData({ bookingId: 'b1' })
    await changePage.refresh()
    assert.equal(changePage.data.booking.id, 'b1')
    const views = changePage.data.visibleSlots
    assert.equal(views[0].selectable, false)
    assert.equal(views[0].actionText, '不适用')
    assert.equal(views[0].blockedReason, '当前预约所在场次')
    assert.equal(views[1].selectable, true)
    assert.equal(views[1].actionText, '改到此场次')
    assert.equal(views[1].actionDisabled, false)
    assert.equal(views[1].selectedCount, 2)
    assert.deepEqual(views[1].chosen, ['vital', 'sprint'])
    assert.equal(views[1].projectSummary, '8 个项目 · 原项目固定')
    assert.equal(views[2].actionText, '不适用')
    assert.equal(views[2].blockedReason, '目标场次未开放：50米跑')
    assert.equal(views[2].actionDisabled, true)
    assert.match(views[3].blockedReason, /目标场次未按项目预约/)
    changePage.onProjectAction({ currentTarget: { dataset: { slot: 's2' } } })
    assert.equal(navigated.pop(), '/pages/booking-projects/booking-projects?id=s2&date=2026-12-24&bookingId=b1')
    const before = navigated.length
    changePage.onProjectAction({ currentTarget: { dataset: { slot: 's3' } } })
    assert.equal(navigated.length, before)
  } finally {
    studentQueryService.slotBrowser = oldSlotBrowser
    global.wx = oldWx; if (oldGetApp === undefined) delete global.getApp; else global.getApp = oldGetApp
  }
})

test('二级选项目页：已满/本轮已预约项目不可点，全选只选可选项目；提交 URL 带所选项目', async () => {
  const oldWx = global.wx, oldGetApp = global.getApp
  const navigated = [], redirected = [], app = { globalData: {} }
  global.wx = wxMock(navigated, redirected); global.getApp = () => app
  const oldSlotBrowser = studentQueryService.slotBrowser
  const target = laterSlot({ items: MALE_ITEMS.map(i => i.code === 'vital' ? { ...i, remaining: 0 } : i) })
  const active = brief({ id: 'b1', slotId: 's1', items: [{ code: 'reach', name: '坐位体前屈' }] })
  studentQueryService.slotBrowser = async () => response([target], { activeBookings: [active] })
  try {
    const projects = page('../miniprogram/pages/booking-projects/booking-projects.ts')
    projects.onLoad({ id: 's2', date: '2026-12-24' })
    await projects.refresh()
    assert.equal(projects.data.loaded, true)
    assert.equal(projects.data.slot.id, 's2')
    assert.equal(projects.data.view.projectMode, true)
    assert.equal(projects.data.view.selectable, true)
    assert.equal(projects.data.view.availableCount, 6)
    assert.deepEqual(projects.data.view.alreadyBookedCodes, ['reach'])
    const chip = code => projects.data.view.groups.flatMap(g => g.items).find(i => i.code === code)
    assert.equal(chip('vital').disabled, true); assert.equal(chip('vital').full, true)
    assert.equal(chip('reach').disabled, true); assert.equal(chip('reach').alreadyBooked, true)
    assert.equal(chip('height').disabled, false)
    // 已满、本轮已预约的项目点了也不选中。
    projects.onItemTap({ currentTarget: { dataset: { code: 'vital' } } })
    projects.onItemTap({ currentTarget: { dataset: { code: 'reach' } } })
    assert.deepEqual(projects.data.selected, [])
    assert.equal(projects.data.view.selectedCount, 0)
    projects.onItemTap({ currentTarget: { dataset: { code: 'height' } } })
    assert.deepEqual(projects.data.selected, ['height'])
    assert.equal(projects.data.view.selectedCount, 1)
    // 全选室内只选 height/weight/jump（vital 已满、reach 已预约不可选）。
    projects.onGroupSelect({ currentTarget: { dataset: { group: 'indoor' } } })
    assert.deepEqual(projects.data.selected, ['height', 'weight', 'jump'])
    assert.equal(projects.data.view.groups[0].allSelected, true)
    projects.onGroupSelect({ currentTarget: { dataset: { group: 'indoor' } } })
    assert.deepEqual(projects.data.selected, [])
    projects.onGroupSelect({ currentTarget: { dataset: { group: 'outdoor' } } })
    assert.deepEqual(projects.data.selected, ['pullup', 'sprint', 'run1000'])
    projects.goConfirm()
    assert.equal(navigated.pop(), '/pages/booking-confirm/booking-confirm?id=s2&items=pullup%2Csprint%2Crun1000')
    projects.backToSessions()
    assert.equal(navigated.pop(), 'back:1')
  } finally {
    studentQueryService.slotBrowser = oldSlotBrowser
    global.wx = oldWx; if (oldGetApp === undefined) delete global.getApp; else global.getApp = oldGetApp
  }
})

test('二级选项目页：时间重叠场次禁止选择并提示；已在本场次预约时转查看详情；场次缺失报错', async () => {
  const oldWx = global.wx, oldGetApp = global.getApp
  const navigated = [], redirected = [], app = { globalData: {} }
  global.wx = wxMock(navigated, redirected); global.getApp = () => app
  const oldSlotBrowser = studentQueryService.slotBrowser
  const b1 = brief({ items: [{ code: 'vital', name: '肺活量' }] })
  try {
    // 时间重叠：09:30—10:30 与已预约 09:00—10:00 重叠。
    studentQueryService.slotBrowser = async () => response([overlapSlot()], { activeBookings: [b1] })
    const blocked = page('../miniprogram/pages/booking-projects/booking-projects.ts')
    blocked.onLoad({ id: 's9', date: '2026-12-24' })
    await blocked.refresh()
    assert.equal(blocked.data.view.selectable, false)
    assert.deepEqual(blocked.data.view.conflictTimes, ['09:00—10:00'])
    assert.equal(blocked.data.view.blockedReason, '该时段与已预约的 09:00—10:00 时间重叠')
    assert.equal(blocked.data.view.actionText, '暂无可约')
    blocked.onItemTap({ currentTarget: { dataset: { code: 'sprint' } } })
    assert.deepEqual(blocked.data.selected, [])
    blocked.goConfirm()
    assert.equal(navigated.length, 0)
    // 已在本场次预约（直接进入二级页）：提供查看预约入口。
    studentQueryService.slotBrowser = async () => response([slot({ activeBookingId: 'b1' })], { activeBookings: [b1] })
    const existing = page('../miniprogram/pages/booking-projects/booking-projects.ts')
    existing.onLoad({ id: 's1', date: '2026-12-24' })
    await existing.refresh()
    assert.equal(existing.data.view.existingBookingId, 'b1')
    assert.equal(existing.data.view.confirmText, '查看预约')
    existing.goConfirm()
    assert.equal(navigated.pop(), '/pages/booking-detail/booking-detail?id=b1')
    // 场次不存在：页面进入错误态，不显示半成品。
    studentQueryService.slotBrowser = async () => response([])
    const missing = page('../miniprogram/pages/booking-projects/booking-projects.ts')
    missing.onLoad({ id: 'gone', date: '2026-12-24' })
    await missing.refresh()
    assert.equal(missing.data.loading, false)
    assert.match(missing.data.error, /场次已不存在或已下架/)
  } finally {
    studentQueryService.slotBrowser = oldSlotBrowser
    global.wx = oldWx; if (oldGetApp === undefined) delete global.getApp; else global.getApp = oldGetApp
  }
})

test('二级选项目页改约：原项目固定不可增减；缺项目/名额不足给出原因；确认 URL 只带 bookingId', async () => {
  const oldWx = global.wx, oldGetApp = global.getApp
  const navigated = [], redirected = [], app = { globalData: {} }
  global.wx = wxMock(navigated, redirected); global.getApp = () => app
  const oldSlotBrowser = studentQueryService.slotBrowser
  const original = originalBooking()
  const valid = laterSlot()
  const missing = slot({ id: 's3', time: '11:00—12:00', startAt: '2026-12-24T03:00:00.000Z', endAt: '2026-12-24T04:00:00.000Z', items: MALE_ITEMS.filter(i => i.code !== 'sprint') })
  const full = slot({ id: 's4', time: '12:00—13:00', startAt: '2026-12-24T04:00:00.000Z', endAt: '2026-12-24T05:00:00.000Z', items: MALE_ITEMS.map(i => i.code === 'sprint' ? { ...i, remaining: 0 } : i) })
  studentQueryService.slotBrowser = async query => response([valid, missing, full], {
    bookingId: 'b1', booking: original, activeBookings: [brief({ items: [{ code: 'vital', name: '肺活量' }, { code: 'sprint', name: '50米跑' }] })],
  })
  try {
    const projects = page('../miniprogram/pages/booking-projects/booking-projects.ts')
    projects.onLoad({ id: 's2', date: '2026-12-24', bookingId: 'b1' })
    await projects.refresh()
    assert.equal(projects.data.original.id, 'b1')
    assert.match(projects.data.changeSummary, /原场次：2026-12-24 09:00—10:00/)
    assert.match(projects.data.changeSummary, /肺活量、50米跑/)
    assert.deepEqual(projects.data.view.chosen, ['vital', 'sprint'])
    assert.equal(projects.data.view.selectedCount, 2)
    assert.equal(projects.data.view.selectable, true)
    assert.equal(projects.data.view.confirmText, '确认改约')
    assert.equal(projects.data.view.actionText, '改到此场次')
    assert.deepEqual(projects.data.selected, ['vital', 'sprint'])
    projects.onItemTap({ currentTarget: { dataset: { code: 'height' } } })
    projects.onGroupSelect({ currentTarget: { dataset: { group: 'outdoor' } } })
    assert.deepEqual(projects.data.selected, ['vital', 'sprint'], '改约时不能增减项目')
    projects.goConfirm()
    assert.equal(navigated.pop(), '/pages/booking-confirm/booking-confirm?id=s2&bookingId=b1')
    // 目标场次缺原项目。
    const miss = page('../miniprogram/pages/booking-projects/booking-projects.ts')
    miss.onLoad({ id: 's3', date: '2026-12-24', bookingId: 'b1' })
    await miss.refresh()
    assert.equal(miss.data.view.selectable, false)
    assert.equal(miss.data.view.actionText, '不适用')
    assert.equal(miss.data.view.blockedReason, '目标场次未开放：50米跑')
    const before = navigated.length
    miss.goConfirm()
    assert.equal(navigated.length, before)
    // 目标场次名额不足。
    const fullPage = page('../miniprogram/pages/booking-projects/booking-projects.ts')
    fullPage.onLoad({ id: 's4', date: '2026-12-24', bookingId: 'b1' })
    await fullPage.refresh()
    assert.equal(fullPage.data.view.selectable, false)
    assert.equal(fullPage.data.view.blockedReason, '目标场次名额不足：50米跑')
    assert.deepEqual(fullPage.data.view.fullCodes, ['sprint'])
  } finally {
    studentQueryService.slotBrowser = oldSlotBrowser
    global.wx = oldWx; if (oldGetApp === undefined) delete global.getApp; else global.getApp = oldGetApp
  }
})

test('二级选项目页补测：普通已约项目不禁用补测项目；URL 透传 retest/reportId；retest 时间重叠仍阻止', async () => {
  const oldWx = global.wx, oldGetApp = global.getApp
  const navigated = [], redirected = [], app = { globalData: {} }
  global.wx = wxMock(navigated, redirected); global.getApp = () => app
  const oldSlotBrowser = studentQueryService.slotBrowser
  const retestSlot = laterSlot({ id: 'rt2', isRetest: true })
  const normalActive = brief({ id: 'b1', slotId: 'ns1', items: [{ code: 'reach', name: '坐位体前屈' }] })
  try {
    studentQueryService.slotBrowser = async () => response([retestSlot], { activeBookings: [normalActive] })
    const projects = page('../miniprogram/pages/booking-projects/booking-projects.ts')
    projects.onLoad({ id: 'rt2', date: '2026-12-24', retest: '1', reportId: 'rpt-1' })
    await projects.refresh()
    assert.equal(projects.data.retest, true)
    assert.match(projects.data.retestNotice, /补测预约/)
    assert.deepEqual(projects.data.view.alreadyBookedCodes, [])
    assert.equal(projects.data.view.availableCount, 8)
    assert.equal(projects.data.view.groups.flatMap(g => g.items).find(i => i.code === 'reach').disabled, false)
    projects.onItemTap({ currentTarget: { dataset: { code: 'reach' } } })
    projects.goConfirm()
    assert.equal(navigated.pop(), '/pages/booking-confirm/booking-confirm?id=rt2&items=reach&retest=1&reportId=rpt-1')
    // 补测预约之间时间重叠仍按同一时段唯一处理。
    const retestActive = brief({ id: 'rtb1', retest: true, slotId: 'rt1', time: '09:30—10:30', startAt: '2026-12-24T01:30:00.000Z', endAt: '2026-12-24T02:30:00.000Z', items: [{ code: 'vital', name: '肺活量' }] })
    studentQueryService.slotBrowser = async () => response([retestSlot], { activeBookings: [normalActive, retestActive] })
    const blocked = page('../miniprogram/pages/booking-projects/booking-projects.ts')
    blocked.onLoad({ id: 'rt2', date: '2026-12-24', retest: '1', reportId: 'rpt-1' })
    await blocked.refresh()
    assert.equal(blocked.data.view.selectable, false)
    assert.equal(blocked.data.view.blockedReason, '该时段与已预约的 09:30—10:30 时间重叠')
  } finally {
    studentQueryService.slotBrowser = oldSlotBrowser
    global.wx = oldWx; if (oldGetApp === undefined) delete global.getApp; else global.getApp = oldGetApp
  }
})

test('确认页：展示项目与场地，提交带 itemCodes；ITEM_FULL 弹窗列出满额项目', async () => {
  const oldWx = global.wx, oldGetApp = global.getApp
  const navigated = [], redirected = [], app = { globalData: {} }
  global.wx = wxMock(navigated, redirected); global.getApp = () => app
  const saved = { slot: appointmentService.getSlot, create: appointmentService.createBooking, student: identityService.getStudent, bookings: appointmentService.getBookings }
  const target = slot()
  appointmentService.getSlot = async () => target
  identityService.getStudent = async () => ({ id: 'st1', name: '测试学生', studentNo: '20260001', college: '体育学院', className: '体教2601', campus: '苏稽校区' })
  let submitted = null
  appointmentService.createBooking = async input => {
    submitted = input
    if (input.itemCodes && input.itemCodes.includes('vital') && input.itemCodes.length > 1) {
      throw new ServiceError('ITEM_FULL', '以下项目名额已满：肺活量，请预约下一场', { itemCodes: ['vital'], itemNames: ['肺活量'] })
    }
    return { id: 'b-new', slotId: input.slotId, status: 'reserved', items: [{ code: 'vital', name: '肺活量', venue: '文体中心一楼' }] }
  }
  try {
    const confirm = page('../miniprogram/pages/booking-confirm/booking-confirm.ts')
    confirm.onLoad({ id: 's1', items: 'vital,sprint' })
    await confirm.refresh()
    assert.deepEqual(confirm.data.items.map(i => i.name), ['肺活量', '50米跑'])
    assert.deepEqual(confirm.data.items.map(i => i.venue), ['文体中心一楼', '田径场'])
    await confirm.submit()
    assert.deepEqual(submitted.itemCodes, ['vital', 'sprint'])
    assert.equal(confirm.data.fullDialog, true)
    assert.match(confirm.data.fullDialogText, /肺活量/)
    assert.match(confirm.data.fullDialogText, /请预约下一场/)
    assert.equal(confirm.data.submitError, '')
    assert.equal(redirected.length, 0, '满额不得跳转到预约成功')
    confirm.closeFullDialog()
    assert.equal(confirm.data.fullDialog, false)
    // 改选未满的单项：只带这一项，可以成功并跳到详情。
    const again = page('../miniprogram/pages/booking-confirm/booking-confirm.ts')
    again.onLoad({ id: 's1', items: 'sprint' })
    await again.refresh()
    await again.submit()
    assert.deepEqual(submitted.itemCodes, ['sprint'])
    assert.match(redirected.pop(), /booking-detail\/booking-detail\?id=b-new&result=reserved/)
    assert.equal(app.globalData.retestReportId, '')
    // 旧整场：没有 items 参数，不带 itemCodes。
    const legacySlot = slot({ id: 'legacy', items: undefined })
    appointmentService.getSlot = async () => legacySlot
    const legacyConfirm = page('../miniprogram/pages/booking-confirm/booking-confirm.ts')
    legacyConfirm.onLoad({ id: 'legacy' })
    await legacyConfirm.refresh()
    assert.deepEqual(legacyConfirm.data.items, [])
    await legacyConfirm.submit()
    assert.equal('itemCodes' in submitted, false)
  } finally {
    appointmentService.getSlot = saved.slot; appointmentService.createBooking = saved.create
    identityService.getStudent = saved.student; appointmentService.getBookings = saved.bookings
    global.wx = oldWx; if (oldGetApp === undefined) delete global.getApp; else global.getApp = oldGetApp
  }
})

test('确认页：重复/时间重叠错误显示明确并引导去我的预约', async () => {
  const oldWx = global.wx, oldGetApp = global.getApp
  const navigated = [], redirected = [], app = { globalData: {} }
  global.wx = wxMock(navigated, redirected); global.getApp = () => app
  const saved = { slot: appointmentService.getSlot, create: appointmentService.createBooking, student: identityService.getStudent }
  appointmentService.getSlot = async () => slot()
  identityService.getStudent = async () => ({ id: 'st1', name: '测试学生', studentNo: '20260001', college: '体育学院', className: '体教2601' })
  appointmentService.createBooking = async () => { throw new ServiceError('DUPLICATE_BOOKING', '该时段与已有预约时间重叠，请选择其他场次') }
  try {
    const confirm = page('../miniprogram/pages/booking-confirm/booking-confirm.ts')
    confirm.onLoad({ id: 's1', items: 'vital' })
    await confirm.refresh()
    await confirm.submit()
    assert.equal(confirm.data.submitError, '该时段与已有预约时间重叠，请选择其他场次')
    assert.equal(confirm.data.fullDialog, false)
    assert.equal(redirected.length, 0)
    confirm.myBookings()
    assert.equal(navigated.pop(), '/pages/bookings/bookings')
  } finally {
    appointmentService.getSlot = saved.slot; appointmentService.createBooking = saved.create; identityService.getStudent = saved.student
    global.wx = oldWx; if (oldGetApp === undefined) delete global.getApp; else global.getApp = oldGetApp
  }
})

test('改约确认页：沿用原预约项目，不传 itemCodes', async () => {
  const oldWx = global.wx, oldGetApp = global.getApp
  const navigated = [], redirected = [], app = { globalData: {} }
  global.wx = wxMock(navigated, redirected); global.getApp = () => app
  const saved = { slot: appointmentService.getSlot, booking: appointmentService.getBooking, reschedule: appointmentService.rescheduleBooking, student: identityService.getStudent }
  appointmentService.getSlot = async () => laterSlot()
  appointmentService.getBooking = async () => ({ id: 'b1', slotId: 's1', status: 'reserved', date: '2026-12-24', time: '09:00—10:00', location: '文体中心一楼 / 田径场', items: [{ code: 'vital', name: '肺活量', venue: '文体中心一楼' }, { code: 'sprint', name: '50米跑', venue: '田径场' }] })
  identityService.getStudent = async () => ({ id: 'st1', name: '测试学生', studentNo: '20260001', college: '体育学院', className: '体教2601' })
  let rescheduled = null
  appointmentService.rescheduleBooking = async input => { rescheduled = input; return { id: input.bookingId, slotId: input.slotId, status: 'reserved' } }
  try {
    const confirm = page('../miniprogram/pages/booking-confirm/booking-confirm.ts')
    confirm.onLoad({ id: 's2', bookingId: 'b1', items: 'vital,sprint' })
    await confirm.refresh()
    assert.deepEqual(confirm.data.items.map(i => i.name), ['肺活量', '50米跑'])
    await confirm.submit()
    assert.equal(rescheduled.slotId, 's2')
    assert.equal('itemCodes' in rescheduled, false)
    assert.equal(redirected.length, 1)
  } finally {
    appointmentService.getSlot = saved.slot; appointmentService.getBooking = saved.booking
    appointmentService.rescheduleBooking = saved.reschedule; identityService.getStudent = saved.student
    global.wx = oldWx; if (oldGetApp === undefined) delete global.getApp; else global.getApp = oldGetApp
  }
})

test('我的预约与详情展示项目及场地', async () => {
  const oldWx = global.wx, oldGetApp = global.getApp
  const app = { globalData: {} }
  global.wx = wxMock([], []); global.getApp = () => app
  const oldBookings = studentQueryService.bookings, oldGetBooking = appointmentService.getBooking, oldStudent = identityService.getStudent
  const booking = { id: 'b1', slotId: 's1', roundName: '2026—2027 第一次', date: '2026-12-24', time: '09:00—10:00', location: '文体中心一楼 / 田径场', status: 'reserved', statusText: '已预约', credential: 'code', notice: '', startAt: '2026-12-24T01:00:00.000Z', checkInDeadline: '2026-12-24T01:15:00.000Z', actions: { cancel: true, reschedule: true, abandon: false }, items: [{ code: 'vital', name: '肺活量', venue: '文体中心一楼' }, { code: 'sprint', name: '50米跑', venue: '田径场' }] }
  studentQueryService.bookings = async () => ({ items: [booking], total: 1, page: 1, pageSize: 20 })
  appointmentService.getBooking = async () => booking
  identityService.getStudent = async () => ({ id: 'st1', name: '测试学生', studentNo: '20260001', college: '体育学院', className: '体教2601' })
  try {
    const list = page('../miniprogram/pages/bookings/bookings.ts')
    await list.refresh()
    assert.equal(list.data.visibleBookings[0].itemNames, '肺活量（文体中心一楼）、50米跑（田径场）')
    const detail = page('../miniprogram/pages/booking-detail/booking-detail.ts')
    detail.onLoad({ id: 'b1' })
    await detail.refresh()
    assert.deepEqual(detail.data.booking.items.map(i => i.venue), ['文体中心一楼', '田径场'])
  } finally {
    studentQueryService.bookings = oldBookings; appointmentService.getBooking = oldGetBooking; identityService.getStudent = oldStudent
    global.wx = oldWx; if (oldGetApp === undefined) delete global.getApp; else global.getApp = oldGetApp
  }
})
