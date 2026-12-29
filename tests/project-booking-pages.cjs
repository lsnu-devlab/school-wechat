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
    switchTab: input => navigated.push(input.url), showModal: input => input.success({confirm:true}), showToast() {}, stopPullDownRefresh() {},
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

test('补测按项目进入独立时间页，分页只请求选中的项目，冲突时查看原单', async () => {
  const oldWx = global.wx, oldGetApp = global.getApp
  const navigated = [], redirected = [], app = { globalData: {} }
  global.wx = wxMock(navigated, redirected)
  global.getApp = () => app
  const previous = studentQueryService.slotBrowser
  const calls = []
  const items = [slot({id:'blocked',blockedBookingId:'b1',blockReason:'与已有预约时间重叠'}),slot({id:'free'})]
  studentQueryService.slotBrowser = async query => {
    calls.push(query)
    if(query.windowId&&query.itemCode)return {
      items:query.page===1?items:[slot({id:'on-second-page'})], total:3, page:query.page, pageSize:2,
      date:'2026-12-24',calendar:[],months:{},booking:null,bookingId:'',
    }
    return {items:query.itemCode?items:[],projectOptions:[{code:'vital',name:'肺活量',category:'indoor'}],
      total:2,page:query.page,pageSize:1,date:'2026-12-24',calendar:[],months:{},booking:null,bookingId:''}
  }
  try {
    const sessions = page('../miniprogram/pages/sessions/sessions.ts')
    await sessions.refresh()
    assert.equal(calls.length,0,'普通预约首页不请求旧场次')
    sessions.openProject({currentTarget:{dataset:{code:'vital'}}})
    assert.equal(navigated.length,0)
    sessions.setData({retestReportId:'r1'})
    await sessions.refresh()
    assert.equal(calls[0].wholeOnly,true)
    sessions.myBooking()
    assert.equal(navigated.pop(),'/pages/bookings/bookings')
    sessions.openProject({currentTarget:{dataset:{code:'vital'}}})
    assert.equal(navigated.pop(),'/pages/project-sessions/project-sessions?itemCode=vital&reportId=r1')
    const projects = page('../miniprogram/pages/project-sessions/project-sessions.ts')
    projects.onLoad({itemCode:'vital',reportId:'r1'})
    await projects.refresh()
    assert.equal(calls[1].itemCode,'vital')
    assert.equal(calls[1].retestReportId,'r1')
    wx.switchTab = input => navigated.push(input.url)
    projects.back()
    assert.equal(navigated.pop(),'/pages/sessions/sessions')
    let warning
    wx.showModal = input => { warning = input }
    projects.selectSlot({currentTarget:{dataset:{id:'blocked'}}})
    assert.equal(warning,undefined,'禁用时段不弹出说明')
    assert.equal(navigated.length,0,'不能从禁用时段发起预约')
    assert.equal(projects.data.slots[0].unavailable,true)
    assert.equal(projects.data.slots[0].tableAction,'')
    projects.selectSlot({currentTarget:{dataset:{id:'free'}}})
    assert.equal(navigated.pop(),'/pages/booking-confirm/booking-confirm?id=free&items=vital&retest=1&reportId=r1')
    projects.next()
    assert.equal(calls.at(-1).page,2)
    await projects.selectPeriod({detail:{value:'pm'}})
    assert.equal(calls.at(-1).page,1)
    assert.equal(calls.at(-1).period,'pm')
    const children = page('../miniprogram/pages/project-sessions/project-sessions.ts')
    const oldGetPages=global.getCurrentPages
    try {
      global.getCurrentPages=()=>[sessions,children]
      children.onShow()
      assert.equal(children.data.showFallbackBack,false)
      global.getCurrentPages=()=>[children]
      children.onShow()
      assert.equal(children.data.showFallbackBack,true)
    } finally {
      if(oldGetPages===undefined)delete global.getCurrentPages;else global.getCurrentPages=oldGetPages
    }
    children.onLoad({windowId:'window-1'})
    await children.refresh()
    assert.equal(calls.at(-1).windowId,'window-1')
    assert.equal(calls.at(-1).projectsOnly,true)
    assert.equal(children.data.slots.length,0)
    children.openProject({currentTarget:{dataset:{code:'vital'}}})
    assert.equal(navigated.pop(),'/pages/project-sessions/project-sessions?windowId=window-1&itemCode=vital')
    const times=page('../miniprogram/pages/project-sessions/project-sessions.ts')
    times.onLoad({windowId:'window-1',itemCode:'vital'})
    await times.refresh()
    assert.equal(calls.at(-1).windowId,'window-1')
    assert.equal(calls.at(-1).itemCode,'vital')
    assert.equal(calls.at(-1).projectsOnly,undefined)
    assert.deepEqual(calls.slice(-2).map(query=>[query.page,query.pageSize]),[[1,100],[2,2]])
    assert.deepEqual(times.data.slots.map(s=>s.id),['blocked','free','on-second-page'])
    times.selectSlot({currentTarget:{dataset:{id:'free'}}})
    assert.equal(navigated.pop(),'/pages/booking-confirm/booking-confirm?id=free&items=vital')
  } finally {
    studentQueryService.slotBrowser = previous
    global.wx = oldWx; if (oldGetApp === undefined) delete global.getApp; else global.getApp = oldGetApp
  }
})

test('普通预约不打开旧整场，原有整场改约仍可选目标', async () => {
  const oldWx = global.wx, oldGetApp = global.getApp
  const navigated = [], redirected = [], app = { globalData: {} }
  global.wx = wxMock(navigated, redirected); global.getApp = () => app
  const oldSlotBrowser = studentQueryService.slotBrowser
  const booked = slot({ activeBookingId: 'b1' })
  const legacy = slot({ id: 'legacy', items: undefined, location: '旧操场', activeBookingId: '' })
  studentQueryService.slotBrowser = async () => ({ items: [booked, legacy], total: 2, page: 1, pageSize: 20, date: '2026-12-24', calendar: [{ date: '2026-12-24', status: 'open', remaining: 1 }], months: { first: '2026-12', last: '2026-12' }, booking: null, bookingId: 'old' })
  try {
    const sessions = page('../miniprogram/pages/sessions/sessions.ts')
    await sessions.refresh()
    const tap = { currentTarget: { dataset: { id: 'legacy' } } }
    sessions.setData({slots:[legacy]})
    sessions.selectSlot(tap)
    assert.equal(navigated.length,0,'旧整场按钮不能绕过两级普通预约')
    sessions.setData({bookingId:'old'})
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
    assert.equal(navigated.pop(), '/pages/booking-confirm/booking-confirm?id=legacy&bookingId=old')
  } finally {
    studentQueryService.slotBrowser = oldSlotBrowser
    global.wx = oldWx; if (oldGetApp === undefined) delete global.getApp; else global.getApp = oldGetApp
  }
})

test('确认页直接提交被后端判定已有预约时，显示拦截原因，且只在确认后打开原单', async () => {
  const oldWx=global.wx
  const navigated=[], redirects=[]
  const create=appointmentService.createBooking
  global.wx=wxMock(navigated,redirects)
  let warning
  wx.showModal=input=>{warning=input}
  appointmentService.createBooking=async()=>{
    throw new ServiceError('DUPLICATE_BOOKING','本轮已有预约，请先改约或取消。',{bookingId:'b-prior'})
  }
  try {
    const confirm=page('../miniprogram/pages/booking-confirm/booking-confirm.ts')
    confirm.onLoad({id:'slot'})
    confirm.setData({student:{id:'stu'},slot:slot()})
    await confirm.submit()
    assert.equal(warning.title,'无法预约')
    assert.match(warning.content,/本轮已有预约/)
    assert.deepEqual(redirects,[])
    assert.deepEqual(navigated,[])
    let returned=false
    wx.navigateBack=input=>{assert.equal(input.delta,1);returned=true}
    warning.success({cancel:true})
    assert.equal(returned,true)
    warning.success({confirm:true})
    assert.deepEqual(navigated,['/pages/booking-detail/booking-detail?id=b-prior'])
  } finally {
    appointmentService.createBooking=create
    global.wx=oldWx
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
    confirm.onLoad({ id: 's1', items: 'vital%2Csprint' })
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
    assert.equal(list.data.visibleBookings[0].itemNames, '肺活量、50米跑')
    const detail = page('../miniprogram/pages/booking-detail/booking-detail.ts')
    detail.onLoad({ id: 'b1' })
    await detail.refresh()
    assert.deepEqual(detail.data.booking.items.map(i => i.venue), ['文体中心一楼', '田径场'])
  } finally {
    studentQueryService.bookings = oldBookings; appointmentService.getBooking = oldGetBooking; identityService.getStudent = oldStudent
    global.wx = oldWx; if (oldGetApp === undefined) delete global.getApp; else global.getApp = oldGetApp
  }
})

test('一级按日查询，成功进入项目页，返回后从原时段继续', async () => {
  const previousWx=global.wx,previousApp=global.getApp
  global.getApp=()=>({globalData:{}})
  const windowPage=studentQueryService.bookingWindows,reserve=studentQueryService.reserveWindow
  const calls=[],nav=[]
  const target={id:'window',title:'上午体测',canReserve:true,reserved:false,startAt:'2026-12-26T01:00:00Z',endAt:'2026-12-26T04:00:00Z'}
  let reserved=false
  studentQueryService.bookingWindows=async(page,view,filters)=>{
    calls.push({page,view,filters})
    return {total:1,items:[{...target,reserved}],date:'2026-12-26',calendar:[{date:'2026-12-26',status:'open',remaining:1,reserved}]}
  }
  studentQueryService.reserveWindow=async id=>{assert.equal(id,target.id);reserved=true;return {...target,reserved:true}}
  global.wx=wxMock(nav,[])
  try{
    const windows=page('../miniprogram/components/booking-windows/booking-windows.ts')
    windows.properties={reservedOnly:false}
    await windows.refresh()
    assert.deepEqual(calls.pop(),{page:1,view:'schedule',filters:{date:undefined,month:undefined,period:'all'}})
    await windows.selectPeriod({detail:{value:'am'}})
    assert.equal(calls.pop().filters.period,'am')
    await windows.selectDate({detail:{value:new Date('2026-12-26T00:00:00').getTime()}})
    assert.deepEqual(calls.pop().filters,{date:'2026-12-26',month:'2026-12',period:'all'})
    windows.choose({currentTarget:{dataset:{id:target.id}}})
    assert.equal(windows.data.choice.id,target.id)
    await windows.confirm()
    assert.equal(windows.data.choice,null)
    assert.equal(windows.data.items[0].reserved,true)
    assert.equal(windows.data.calendar[0].reserved,true)
    assert.deepEqual(nav,['/pages/project-sessions/project-sessions?windowId=window'])
    await windows.refresh()
    windows.choose({currentTarget:{dataset:{id:target.id}}})
    assert.equal(nav.length,2,'从首页原时段再次进入项目时间')
    windows.properties.reservedOnly=true
    let event
    windows.triggerEvent=(name,detail)=>event={name,detail}
    await windows.refresh()
    assert.deepEqual(calls.pop(),{page:1,view:'reserved',filters:undefined})
    assert.deepEqual(event,{name:'loaded',detail:{hasReserved:true}})
    assert.equal(windows.data.items[0].reserved,true)
    windows.choose({currentTarget:{dataset:{id:target.id}}})
    assert.equal(nav.at(-1),'/pages/project-sessions/project-sessions?windowId=window')
  }finally{
    global.getApp=previousApp
    studentQueryService.bookingWindows=windowPage
    studentQueryService.reserveWindow=reserve
    global.wx=previousWx
  }
})

test('一级共用详情页：显示编号和身份，未到时间隐藏二维码，到时显示',async()=>{
 const previousWx=global.wx,previousAdmission=studentQueryService.windowAdmission,previousStudent=identityService.getStudent
 let usable=false
 global.wx=wxMock([],[])
 identityService.getStudent=async()=>({name:'测试学生',studentNo:'20260001'})
 studentQueryService.windowAdmission=async()=>({id:'admission-id',windowId:'w1',title:'上午场',campus:'海棠校区',
   startAt:'2026-12-30T01:00:00Z',endAt:'2026-12-30T04:00:00Z',credential:'W:test-code',usable,checkedIn:false})
 try{
  const detail=page('../miniprogram/pages/booking-detail/booking-detail.ts')
  detail.onLoad({windowId:'w1'})
  await detail.refresh()
  assert.equal(detail.data.booking.id,'admission-id')
  assert.equal(detail.data.statusHint,'请携带学生证，按预约时间到场签到')
  assert.equal(detail.data.student.studentNo,'20260001')
  assert.equal(detail.data.usableCode,false)
  assert.equal(detail.data.booking.actions.cancel,true)
  usable=true
  await detail.refresh()
  assert.equal(detail.data.usableCode,true)
  assert.equal(detail.data.booking.credential,'W:test-code')
 }finally{
  global.wx=previousWx;studentQueryService.windowAdmission=previousAdmission;identityService.getStudent=previousStudent
 }
})

test('单项目改约直接进入项目时间表，不进入一级预约页',()=>{
 const oldWx=global.wx,oldApp=global.getApp,nav=[]
 global.wx=wxMock(nav,[])
 const app={globalData:{bookingToChange:''}}
 global.getApp=()=>app
 try{
  const detail=page('../miniprogram/pages/booking-detail/booking-detail.ts')
  detail.setData({id:'b1',booking:{items:[{code:'vital'}],actions:{reschedule:true}}})
  detail.reschedule()
  assert.equal(nav[0],'/pages/project-sessions/project-sessions?bookingId=b1&itemCode=vital')
  assert.equal(app.globalData.bookingToChange,'')
 }finally{global.wx=oldWx;global.getApp=oldApp}
})

test('离开一级预约页会结束改约上下文，再进入可正常预约',()=>{
 const previous=global.getApp
 const app={globalData:{windowToChange:'original-window'}}
 global.getApp=()=>app
 try{
  const sessions=page('../miniprogram/pages/sessions/sessions.ts')
  sessions.onHide()
  assert.equal(app.globalData.windowToChange,'')
  app.globalData.windowToChange='another-window'
  sessions.onUnload()
  assert.equal(app.globalData.windowToChange,'')
 }finally{global.getApp=previous}
})
test('历史独立项目改约可以切换日期并保持原预约上下文',async()=>{
 const old=studentQueryService.slotBrowser,oldWx=global.wx
 const calls=[]
 global.wx=wxMock([],[])
 studentQueryService.slotBrowser=async query=>{
  calls.push(query)
  return {items:[],total:0,page:1,pageSize:20,date:query.date||'2026-12-30',
    calendar:[{date:'2026-12-30',status:'open',remaining:1},{date:'2026-12-31',status:'open',remaining:1}],
    months:{first:'2026-12',last:'2026-12'},bookingId:'old',booking:{id:'old'},originalSlotId:'old-slot'}
 }
 try{
  const times=page('../miniprogram/pages/project-sessions/project-sessions.ts')
  times.onLoad({bookingId:'old',itemCode:'vital'})
  await times.refresh()
  await times.selectDate({detail:{value:new Date('2026-12-31T00:00:00').getTime()}})
  assert.equal(calls.at(-1).date,'2026-12-31')
  assert.equal(calls.at(-1).bookingId,'old')
  assert.equal(calls.at(-1).itemCode,'vital')
  const template=fs.readFileSync(path.join(__dirname,'../miniprogram/pages/project-sessions/project-sessions.wxml'),'utf8')
  assert(template.includes('calendar.length > 1'),'同月跨日也应显示日期选择')
 }finally{studentQueryService.slotBrowser=old;global.wx=oldWx}
})

test('工作台切换分类回第一页，旧分类的迟到响应不覆盖新分类',async()=>{
 const {teacherQueryService}=require('../miniprogram/admin/services/query.service.ts')
 const old=teacherQueryService.workbench
 let finish
 const calls=[]
 teacherQueryService.workbench=(page,group)=>{
  calls.push({page,group})
  if(group==='indoor')return new Promise(resolve=>finish=resolve)
  return Promise.resolve({items:[],total:1,day:'2026-12-30',counts:{booked:2,checkedIn:1}})
 }
 try{
  const work=page('../miniprogram/admin/pages/workbench/workbench.ts')
  work.setData({page:3})
  const stale=work.refresh()
  await work.selectGroup({detail:{value:'sprint'}})
  finish({items:[],total:99,day:'2026-12-30',counts:{booked:99,checkedIn:99}})
  await stale
  assert.deepEqual(calls,[{page:3,group:'indoor'},{page:1,group:'sprint'}])
  assert.equal(work.data.total,1)
  assert.equal(work.data.counts.booked,2)
 }finally{teacherQueryService.workbench=old}
})
