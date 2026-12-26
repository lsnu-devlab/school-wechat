// issue #74：小程序按项目预约的场次选择、确认页提交/满额弹窗、详情与列表项目展示。
const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('../cloudfunctions/node_modules/typescript')
require.extensions['.ts'] = (m, f) => m._compile(ts.transpileModule(fs.readFileSync(f, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: f }).outputText, f)

const { buildSlotView, slotGroups } = require('../miniprogram/utils/booking-projects-view.ts')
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
    switchTab: input => navigated.push(input.url), showToast() {}, stopPullDownRefresh() {},
    getStorageSync() { return '' }, setStorageSync() {}, removeStorageSync() {},
  }
}

test('项目分组：苏稽按室内外分组各自场地，海棠合并为一组', () => {
  const suji = slot()
  const groups = slotGroups(suji, [])
  assert.deepEqual(groups.map(g => g.key), ['indoor', 'outdoor'])
  assert.equal(groups[0].venue, '文体中心一楼')
  assert.equal(groups[0].selectLabel, '全选室内')
  assert.equal(groups[1].venue, '田径场')
  assert.equal(groups[1].selectLabel, '全选室外')
  assert.deepEqual(groups[0].items.map(i => i.name), ['身高', '体重', '肺活量', '立定跳远', '坐位体前屈'])
  assert.deepEqual(groups[1].items.map(i => i.name), ['引体向上', '50米跑', '1000米跑'])
  const haitang = slot({ id: 's2', campus: '海棠校区', location: '北校区操场', items: MALE_ITEMS.map(i => ({ ...i, venue: '北校区操场' })) })
  const merged = slotGroups(haitang, [])
  assert.equal(merged.length, 1)
  assert.equal(merged[0].key, 'all')
  assert.equal(merged[0].title, '全部项目')
  assert.equal(merged[0].venue, '北校区操场')
  assert.equal(merged[0].selectLabel, '全选')
  assert.equal(merged[0].items.length, 8)
})

test('改约视图：项目固定为原预约项目，目标场次缺项目不可选', () => {
  const view = buildSlotView(slot(), { selected: [], changeCodes: ['vital', 'sprint'] })
  assert.equal(view.selectable, true)
  assert.deepEqual(view.chosen, ['vital', 'sprint'])
  assert.equal(view.selectedCount, 2)
  assert.equal(view.actionText, '改到此场次')
  const missing = buildSlotView(slot({ items: INDOOR.concat(OUTDOOR.filter(i => i.code !== 'sprint')) }), { selected: [], changeCodes: ['vital', 'sprint'] })
  assert.equal(missing.selectable, false)
  assert.equal(missing.selectedCount, 0)
  // 原预约项目在旧整场场次上不适用。
  assert.equal(buildSlotView(slot({ items: undefined }), { selected: [], changeCodes: ['vital'] }).legacyBlocked, true)
  // 已有本时段预约：查看预约，不再可提交。
  const existing = buildSlotView(slot({ activeBookingId: 'b-old' }), { selected: [], changeCodes: null })
  assert.equal(existing.existingBookingId, 'b-old')
  assert.equal(existing.selectable, false)
  assert.equal(existing.actionText, '查看预约')
})

test('场次页：分组全选、逐项勾选、单项预约与换场清空，提交 URL 带项目', async () => {
  const oldWx = global.wx, oldGetApp = global.getApp
  const navigated = [], redirected = [], app = { globalData: {} }
  global.wx = wxMock(navigated, redirected); global.getApp = () => app
  const oldSlotBrowser = studentQueryService.slotBrowser
  const first = slot(), second = slot({ id: 's2', time: '14:00—15:00', startAt: '2026-12-24T06:00:00.000Z', endAt: '2026-12-24T07:00:00.000Z' })
  const haitang = slot({ id: 's3', campus: '海棠校区', date: '2026-12-25', location: '北校区操场', items: MALE_ITEMS.map(i => ({ ...i, venue: '北校区操场' })) })
  studentQueryService.slotBrowser = async () => ({ items: [first, second], total: 2, page: 1, pageSize: 20, date: '2026-12-24', calendar: [{ date: '2026-12-24', status: 'open', remaining: 1 }], months: { first: '2026-12', last: '2026-12' }, booking: null, bookingId: '' })
  try {
    const sessions = page('../miniprogram/pages/sessions/sessions.ts')
    await sessions.refresh()
    assert.equal(sessions.data.visibleSlots.length, 2)
    const view = sessions.data.visibleSlots[0]
    assert.equal(view.projectMode, true)
    assert.equal(view.groups.length, 2)
    assert.equal(view.selectedCount, 0)
    assert.equal(view.actionText, '去确认')
    // 全选室内 → 5 项
    sessions.onGroupSelect({ currentTarget: { dataset: { slot: 's1', group: 'indoor' } } })
    assert.equal(sessions.data.visibleSlots[0].selectedCount, 5)
    assert(sessions.data.visibleSlots[0].groups[0].allSelected)
    assert.deepEqual(sessions.data.visibleSlots[0].groups[1].items.filter(i => i.selected), [])
    // 再全选室外 → 8 项
    sessions.onGroupSelect({ currentTarget: { dataset: { slot: 's1', group: 'outdoor' } } })
    assert.equal(sessions.data.visibleSlots[0].selectedCount, 8)
    // 逐项取消肺活量 → 7 项
    sessions.onItemTap({ currentTarget: { dataset: { slot: 's1', code: 'vital' } } })
    assert.equal(sessions.data.visibleSlots[0].selectedCount, 7)
    assert.equal(sessions.data.visibleSlots[0].groups[0].items.find(i => i.code === 'vital').selected, false)
    // 再次全选室内会把缺的补回
    sessions.onGroupSelect({ currentTarget: { dataset: { slot: 's1', group: 'indoor' } } })
    assert.equal(sessions.data.visibleSlots[0].selectedCount, 8)
    // 去确认：URL 带 items（按展示顺序）
    sessions.goConfirm({ currentTarget: { dataset: { slot: 's1' } } })
    const url = navigated.pop()
    assert.match(url, /^\/pages\/booking-confirm\/booking-confirm\?id=s1&items=/)
    const items = decodeURIComponent(url.split('items=')[1])
    assert.deepEqual(items.split(','), ['height', 'weight', 'vital', 'jump', 'reach', 'pullup', 'sprint', 'run1000'])
    // 选另一个场次：之前场次的选中被清空，只保留新场次
    sessions.onItemTap({ currentTarget: { dataset: { slot: 's2', code: 'vital' } } })
    assert.equal(sessions.data.visibleSlots[0].selectedCount, 0)
    assert.deepEqual(sessions.data.visibleSlots[1].chosen, ['vital'])
    sessions.goConfirm({ currentTarget: { dataset: { slot: 's2' } } })
    assert.match(navigated.pop(), /id=s2&items=vital$/)
    // 只选一个单项也能提交
    sessions.onItemTap({ currentTarget: { dataset: { slot: 's2', code: 'vital' } } })
    assert.equal(sessions.data.visibleSlots[1].selectedCount, 0)
    sessions.goConfirm({ currentTarget: { dataset: { slot: 's2' } } })
    assert.equal(navigated.length, 0)
    // 海棠：不分组，一键全选本人全部项目
    studentQueryService.slotBrowser = async () => ({ items: [haitang], total: 1, page: 1, pageSize: 20, date: '2026-12-25', calendar: [{ date: '2026-12-25', status: 'open', remaining: 1 }], months: { first: '2026-12', last: '2026-12' }, booking: null, bookingId: '' })
    await sessions.refresh()
    const hatView = sessions.data.visibleSlots[0]
    assert.equal(hatView.groups.length, 1)
    assert.equal(hatView.groups[0].venue, '北校区操场')
    sessions.onGroupSelect({ currentTarget: { dataset: { slot: 's3', group: 'all' } } })
    assert.equal(sessions.data.visibleSlots[0].selectedCount, 8)
    sessions.goConfirm({ currentTarget: { dataset: { slot: 's3' } } })
    assert.match(navigated.pop(), /^\/pages\/booking-confirm\/booking-confirm\?id=s3&items=/)
  } finally {
    studentQueryService.slotBrowser = oldSlotBrowser
    global.wx = oldWx; if (oldGetApp === undefined) delete global.getApp; else global.getApp = oldGetApp
  }
})

test('场次页：已有本时段预约时显示查看预约，旧整场仍走原按钮', async () => {
  const oldWx = global.wx, oldGetApp = global.getApp
  const navigated = [], redirected = [], app = { globalData: {} }
  global.wx = wxMock(navigated, redirected); global.getApp = () => app
  const oldSlotBrowser = studentQueryService.slotBrowser
  const booked = slot({ activeBookingId: 'b1' })
  const legacy = slot({ id: 'legacy', items: undefined, location: '旧操场', activeBookingId: '' })
  studentQueryService.slotBrowser = async () => ({ items: [booked, legacy], total: 2, page: 1, pageSize: 20, date: '2026-12-24', calendar: [{ date: '2026-12-24', status: 'open', remaining: 1 }], months: { first: '2026-12', last: '2026-12' }, booking: null, bookingId: '' })
  try {
    const sessions = page('../miniprogram/pages/sessions/sessions.ts')
    await sessions.refresh()
    const first = sessions.data.visibleSlots[0]
    assert.equal(first.existingBookingId, 'b1')
    assert.equal(first.actionText, '查看预约')
    assert.equal(first.selectable, false)
    sessions.goConfirm({ currentTarget: { dataset: { slot: 's1' } } })
    assert.equal(navigated.pop(), '/pages/booking-detail/booking-detail?id=b1')
    // 旧整场场次：无 projectMode，点按钮走原 selectSlot 路径（不带 items）。
    const legacyView = sessions.data.visibleSlots[1]
    assert.equal(legacyView.projectMode, false)
    sessions.selectSlot({ currentTarget: { dataset: { id: 'legacy' } } })
    assert.equal(navigated.pop(), '/pages/booking-confirm/booking-confirm?id=legacy')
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

test('改约确认页：沿用原预约项目，不传 itemCodes', async () => {
  const oldWx = global.wx, oldGetApp = global.getApp
  const navigated = [], redirected = [], app = { globalData: {} }
  global.wx = wxMock(navigated, redirected); global.getApp = () => app
  const saved = { slot: appointmentService.getSlot, booking: appointmentService.getBooking, reschedule: appointmentService.rescheduleBooking, student: identityService.getStudent }
  appointmentService.getSlot = async () => slot({ id: 's2' })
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
