// issue #53：补考资格五态翻译、页面入口与跨页预约上下文回归。
// 资格规则属于后端 #52；这里验证前端拿到什么状态就显示什么、跳到哪里、上下文怎么清理。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

function loadComponent(relativeFile) {
  let definition
  const previousComponent = global.Component
  global.Component = value => { definition = value }
  const resolved = require.resolve(relativeFile)
  delete require.cache[resolved]
  try { require(resolved) } finally { global.Component = previousComponent }
  assert(definition, '未捕获组件定义：' + relativeFile)
  const page = {
    data: JSON.parse(JSON.stringify(definition.data || {})),
    setData(value) { Object.assign(this.data, value) },
  }
  for (const [key, method] of Object.entries(definition.methods || {})) page[key] = method.bind(page)
  return page
}

function restoreGlobal(name, value) {
  if (value === undefined) delete global[name]
  else global[name] = value
}

exports.run = async root => {
  const sourceRoot = path.join(root, 'miniprogram')
  const { getRetestEntry } = require('../miniprogram/utils/retest-view.ts')
  const { routes } = require('../miniprogram/utils/navigation.ts')

  const report = (retest, id = 'r1') => ({ id, academicYear: '2026—2027', batch: '第一批', date: '',
    totalScore: null, grade: '', updatedAt: '', items: [], retest })
  const base = { status: 'eligible', reasonText: '后端写好的说明', attemptsUsed: 0, attemptsLimit: 2 }

  // 1. 纯函数：没有字段 / 老成绩 / 已结束都隐藏，页面不受影响。
  assert.equal(getRetestEntry(null).visible, false)
  assert.equal(getRetestEntry(undefined).visible, false)
  assert.equal(getRetestEntry(report(undefined)).visible, false)
  assert.equal(getRetestEntry(report({ ...base, status: 'closed' })).visible, false)
  // 未知状态兜底：后端以后新增、本版本不认识的状态按隐藏处理，不显示空白卡片也不可点击。
  for (const status of ['waiting', 'unknown', '']) {
    const unknown = getRetestEntry(report({ ...base, status }))
    assert.equal(unknown.visible, false, `未知状态 ${JSON.stringify(status)} 应隐藏`)
    assert.equal(unknown.url, '')
    assert.equal(unknown.retest, false)
  }

  // eligible：高亮入口，跳场次页，并标记需要写跨页上下文。
  const eligibleEntry = getRetestEntry(report(base))
  assert.equal(eligibleEntry.visible, true)
  assert.equal(eligibleEntry.label, '补考预约')
  assert.equal(eligibleEntry.url, routes.sessions)
  assert.equal(eligibleEntry.tone, 'primary')
  assert.equal(eligibleEntry.retest, true)
  assert.equal(eligibleEntry.attemptsText, '已用 0 / 2 次')
  assert.equal(eligibleEntry.reason, '后端写好的说明')

  // pending：有预约 id 跳详情（并编码），没有就跳预约列表。
  const pendingEntry = getRetestEntry(report({ ...base, status: 'pending', pendingBookingId: 'bk/1' }))
  assert.equal(pendingEntry.label, '查看补测预约')
  assert.equal(pendingEntry.url, routes.booking + '?id=bk%2F1')
  assert.equal(pendingEntry.tone, 'primary')
  assert.equal(pendingEntry.retest, false)
  assert.equal(getRetestEntry(report({ ...base, status: 'pending' })).url, routes.bookings)

  // ineligible / no_session：展示后端原因与次数，但不可点、不跳转。
  const informational = { ineligible: '暂无补测资格', no_session: '暂无补测场次' }
  for (const status of Object.keys(informational)) {
    const entry = getRetestEntry(report({ ...base, status }))
    assert.equal(entry.visible, true)
    assert.equal(entry.label, informational[status])
    assert.equal(entry.attemptsText, '已用 0 / 2 次')
    assert.equal(entry.url, '')
    assert.equal(entry.tone, 'default')
    assert.equal(entry.retest, false)
    assert.equal(entry.reason, '后端写好的说明')
  }
  assert.equal(getRetestEntry(report({ ...base, attemptsLimit: 0 })).attemptsText, '')
  assert.equal(getRetestEntry(report({ status: 'eligible', reasonText: '次数口径未确认' })).attemptsText, '', '后端未下发次数时应隐藏，前端不能编造上限')

  // 2. 页面确实复用了翻译层，WXML 也确实绑定了入口；翻译层不直接碰服务。
  const read = relative => fs.readFileSync(path.join(sourceRoot, relative), 'utf8')
  const resultsSource = read('pages/results/results.ts')
  const detailSource = read('pages/result-detail/result-detail.ts')
  assert(/getRetestEntry\s*\(\s*selected\s*\)/.test(resultsSource), '成绩页未接入补考入口')
  assert(/getRetestEntry\s*\(\s*report\s*\)/.test(detailSource), '详情页未接入补考入口')
  assert(read('pages/results/results.wxml').includes('bind:tap="openRetest"'))
  assert(read('pages/result-detail/result-detail.wxml').includes('bind:tap="openRetest"'))
  // 不可点的资格说明卡片不能挂按钮语义/按压反馈；只有有跳转地址的卡片才可点。
  for (const file of ['pages/results/results.wxml', 'pages/result-detail/result-detail.wxml']) {
    const template = read(file)
    assert(template.includes('bind:tap="openOtherRetestSessions"'))
    assert(!template.includes('bind:tap="openRetest" aria-role="button"'), file + ' 补考卡片不应固定 aria-role=button')
    assert(template.includes("aria-role=\"{{retestEntry.url ? 'button' : ''}}\""), file + ' 只有可跳转卡片才挂 button 语义')
    assert(template.includes("hover-class=\"{{retestEntry.url ? 'retest-card--pressed' : 'none'}}\""), file + ' 只有可跳转卡片有按压反馈')
  }
  assert(read('pages/sessions/sessions.wxml').includes('bind:tap="stopRetest"'))
  assert(read('pages/booking-confirm/booking-confirm.wxml').includes('wx:if="{{retest}}"'))
  const view = read('utils/retest-view.ts')
  assert(!/callCloud|studentQueryService|resultService/.test(view), '翻译层不应直接调用服务')

  // 3. 页面行为：上下文写入/清理、参数兼容、场次页透传、确认页展示与清理。
  const app = { globalData: {} }
  const oldGetApp = global.getApp
  const oldGetPages = global.getCurrentPages
  const oldWx = global.wx
  const events = []
  const { resultService } = require('../miniprogram/services/result.service.ts')
  const { studentQueryService } = require('../miniprogram/services/student-query.service.ts')
  global.getApp = () => app
  global.wx = {
    ...(oldWx || {}),
    switchTab: input => events.push(['switchTab', input.url]),
    navigateTo: input => events.push(['navigateTo', input.url]),
    redirectTo: input => events.push(['redirectTo', input.url]),
    showToast() {},
    getStorageSync() { return '' },
    setStorageSync() {},
    removeStorageSync() {},
  }
  try {
    // 成绩页：eligible 写上下文并切到场次 tab；pending 清掉旧上下文再跳预约详情。
    const resultsPage = loadComponent('../miniprogram/pages/results/results.ts')
    const eligibleReport = report(base)
    resultsPage.setData({ selected: eligibleReport, retestEntry: getRetestEntry(eligibleReport) })
    app.globalData.retestReportId = 'stale-report'
    app.globalData.bookingToChange = 'old-booking'
    events.length = 0
    resultsPage.openRetest()
    assert.equal(app.globalData.retestReportId, 'r1')
    assert.equal(app.globalData.bookingToChange, '', '进补测必须清掉改约残留，否则确认页会误改原预约')
    assert.deepEqual(events, [['switchTab', routes.sessions]])

    const pendingReport = report({ ...base, status: 'pending', pendingBookingId: 'bk/1' })
    resultsPage.setData({ selected: pendingReport, retestEntry: getRetestEntry(pendingReport) })
    app.globalData.retestReportId = 'r1'
    events.length = 0
    resultsPage.openRetest()
    assert.equal(app.globalData.retestReportId, '', '去查看已有补测预约前应清掉补测上下文')
    assert.deepEqual(events, [['navigateTo', routes.booking + '?id=bk%2F1']])

    events.length = 0
    app.globalData.bookingToChange = 'stale'
    resultsPage.openOtherRetestSessions()
    assert.deepEqual(events, [['switchTab', routes.sessions]])
    assert.equal(app.globalData.retestReportId, 'r1')
    assert.equal(app.globalData.bookingToChange, '')

    resultsPage.setData({ selected: report({ ...base, status: 'pending' }), retestEntry: getRetestEntry(report({ ...base, status: 'pending' })) })
    app.globalData.retestReportId = 'r1'
    events.length = 0
    resultsPage.openRetest()
    assert.equal(app.globalData.retestReportId, '')
    assert.deepEqual(events, [['navigateTo', routes.bookings]])

    resultsPage.setData({ selected: report({ ...base, status: 'ineligible' }), retestEntry: getRetestEntry(report({ ...base, status: 'ineligible' })) })
    app.globalData.retestReportId = 'keep-me'
    events.length = 0
    resultsPage.openRetest()
    assert.equal(events.length, 0, '不可点的资格说明不应发生跳转')
    assert.equal(app.globalData.retestReportId, 'keep-me', '点击不可用卡片不应产生副作用')

    // refresh/selectReport 真实执行：页面应自动从报告翻译补考入口，切换记录后重算。
    const originalReports = studentQueryService.reports
    const originalGetReport = resultService.getReport
    try {
      const firstReport = report(base, 'r1')
      const secondReport = report({ ...base, status: 'ineligible' }, 'r2')
      studentQueryService.reports = async () => ({ items: [firstReport, secondReport], total: 2, page: 1, pageSize: 20 })
      resultService.getReport = async id => id === 'r2' ? secondReport : firstReport
      const refreshPage = loadComponent('../miniprogram/pages/results/results.ts')
      await refreshPage.refresh()
      assert.equal(refreshPage.data.selected.id, 'r1')
      assert.equal(refreshPage.data.retestEntry.label, '补考预约')
      assert.equal(refreshPage.data.retestEntry.tone, 'primary')
      await refreshPage.selectReport({ detail: { value: '1' } })
      assert.equal(refreshPage.data.selected.id, 'r2')
      assert.equal(refreshPage.data.retestEntry.label, '暂无补测资格')
      assert.equal(refreshPage.data.retestEntry.tone, 'default')
    } finally {
      studentQueryService.reports = originalReports
      resultService.getReport = originalGetReport
    }

    // 详情页：onLoad 兼容 reportId 和旧 id；openRetest 与成绩页同规则。
    const detailPage = loadComponent('../miniprogram/pages/result-detail/result-detail.ts')
    detailPage.refresh = () => {}
    for (const [query, expected] of [
      [{ reportId: 'report-1' }, 'report-1'],
      [{ id: 'legacy-1' }, 'legacy-1'],
      [{ reportId: '', id: 'legacy-2' }, 'legacy-2'],
    ]) {
      detailPage.onLoad(query)
      assert.equal(detailPage.data.id, expected, '详情页应兼容 reportId 与旧 id 参数')
    }
    detailPage.setData({ id: 'r1', retestEntry: getRetestEntry(eligibleReport) })
    app.globalData.retestReportId = ''
    app.globalData.bookingToChange = 'old-booking'
    events.length = 0
    detailPage.openRetest()
    assert.equal(app.globalData.retestReportId, 'r1')
    assert.equal(app.globalData.bookingToChange, '', '详情页进补测同样要清改约残留')
    assert.deepEqual(events, [['switchTab', routes.sessions]])

    detailPage.setData({ id: 'r1', retestEntry: getRetestEntry(pendingReport) })
    events.length = 0
    app.globalData.bookingToChange = 'stale'
    detailPage.openOtherRetestSessions()
    assert.deepEqual(events, [['switchTab', routes.sessions]])
    assert.equal(app.globalData.retestReportId, 'r1')
    assert.equal(app.globalData.bookingToChange, '')

    app.globalData.retestReportId = 'r1'
    events.length = 0
    detailPage.openRetest()
    assert.equal(app.globalData.retestReportId, '')
    assert.deepEqual(events, [['navigateTo', routes.booking + '?id=bk%2F1']])

    // 场次页：onShow 读取上下文；选场次时只通过 URL 透传，不污染预约入参。
    const sessionsPage = loadComponent('../miniprogram/pages/sessions/sessions.ts')
    const slot = { id: 'slot/1', status: 'open', remaining: 5, date: '2026-12-18', time: '09:00—10:00' }
    sessionsPage.refresh = () => {}
    app.globalData.retestReportId = 'report/1'
    global.getCurrentPages = () => []
    sessionsPage.onShow()
    assert.equal(sessionsPage.data.retestReportId, 'report/1')

    sessionsPage.setData({ slots: [slot], visibleSlots: [slot], booking: null, bookingId: '', retestReportId: 'report/1' })
    events.length = 0
    sessionsPage.selectSlot({ currentTarget: { dataset: { id: 'slot/1' } } })
    assert.deepEqual(events, [['navigateTo', routes.confirm + '?id=slot%2F1&retest=1&reportId=report%2F1']])

    // 防御：两个上下文意外并存时，补测模式优先，绝不拼 bookingId（否则确认页走改约改掉原预约）。
    sessionsPage.setData({ bookingId: 'bk/old', retestReportId: 'report/1' })
    events.length = 0
    sessionsPage.selectSlot({ currentTarget: { dataset: { id: 'slot/1' } } })
    assert.deepEqual(events, [['navigateTo', routes.confirm + '?id=slot%2F1&retest=1&reportId=report%2F1']], '补测模式不得携带改约 ID')

    sessionsPage.setData({ bookingId: '', retestReportId: '' })
    events.length = 0
    sessionsPage.selectSlot({ currentTarget: { dataset: { id: 'slot/1' } } })
    assert.deepEqual(events, [['navigateTo', routes.confirm + '?id=slot%2F1']], '普通预约 URL 不应多出补测参数')

    let stoppedRefresh = false
    sessionsPage.refresh = () => { stoppedRefresh = true }
    app.globalData.retestReportId = 'report/1'
    sessionsPage.setData({ retestReportId: 'report/1', page: 2, date: '2026-12-18', month: '2026-12' })
    sessionsPage.stopRetest()
    assert.equal(app.globalData.retestReportId, '')
    assert.equal(sessionsPage.data.retestReportId, '')
    assert.equal(sessionsPage.data.page, 1)
    assert.equal(sessionsPage.data.date, '')
    assert.equal(stoppedRefresh, true)

    const originalSlotBrowser = studentQueryService.slotBrowser
    const seenQueries = []
    try {
      studentQueryService.slotBrowser = async query => {
        seenQueries.push(query)
        return { items: [], total: 0, page: 1, pageSize: 20, calendar: [], months: {}, date: '2026-12-18', booking: null, bookingId: '' }
      }
      const queryPage = loadComponent('../miniprogram/pages/sessions/sessions.ts')
      queryPage.setData({ retestReportId: 'report/1' })
      await queryPage.refresh(true)
      assert.equal(seenQueries.length, 1)
      assert.equal(seenQueries[0].retestReportId, 'report/1', '场次查询应携带补测上下文')
    } finally {
      studentQueryService.slotBrowser = originalSlotBrowser
    }

    // 确认页：读取补测语境用于提示；预约成功后清理全局上下文。
    const confirmPage = loadComponent('../miniprogram/pages/booking-confirm/booking-confirm.ts')
    confirmPage.onLoad({ id: 'slot/1', retest: '1', reportId: 'report/1' })
    assert.equal(confirmPage.data.retest, true)
    assert.equal(confirmPage.data.retestReportId, 'report/1')
    app.globalData.retestReportId = 'report/1'
    events.length = 0
    confirmPage.showBooking({ id: 'booking/1' })
    assert.equal(app.globalData.retestReportId, '')
    assert.deepEqual(events, [['redirectTo', routes.booking + '?id=booking%2F1&result=reserved']])

    const normalConfirm = loadComponent('../miniprogram/pages/booking-confirm/booking-confirm.ts')
    normalConfirm.onLoad({ id: 'slot/1' })
    assert.equal(normalConfirm.data.retest, false)
    assert.equal(normalConfirm.data.retestReportId, '')

    // 消息里的普通「重新预约」必须同时清掉改约与补测上下文，不能误入补测/改约流程。
    const detailBookingPage = loadComponent('../miniprogram/pages/booking-detail/booking-detail.ts')
    const messagesPage = loadComponent('../miniprogram/pages/messages/messages.ts')
    messagesPage.setData({ detail: { destination: { page: 'sessions', action: 'rebook', studentId: 'stu-1' } } })
    app.globalData.retestReportId = 'report/1'
    app.globalData.bookingToChange = 'bk/old'
    events.length = 0
    messagesPage.openContext()
    assert.equal(app.globalData.retestReportId, '', '消息重新预约应清掉旧补测上下文')
    assert.equal(app.globalData.bookingToChange, '', '消息重新预约应清掉旧改约上下文')
    assert.deepEqual(events, [['switchTab', routes.sessions]])
    // 非重新预约的消息跳转（如查看成绩）不强行改上下文。
    messagesPage.setData({ detail: { destination: { page: 'results', action: 'view' } } })
    app.globalData.retestReportId = 'report/1'
    events.length = 0
    messagesPage.openContext()
    assert.equal(app.globalData.retestReportId, 'report/1')
    assert.deepEqual(events, [['switchTab', routes.results]])

    // 预约详情底部普通「重新预约」（取消后）/「查看体测成绩」不继承补测上下文。
    detailBookingPage.setData({ nextAction: 'book' })
    app.globalData.retestReportId = 'report/1'
    app.globalData.bookingToChange = 'bk/old'
    events.length = 0
    detailBookingPage.nextStep()
    assert.equal(app.globalData.retestReportId, '', '取消后重新预约应清掉旧补测上下文')
    assert.equal(app.globalData.bookingToChange, '', '取消后重新预约应清掉旧改约上下文')
    assert.deepEqual(events, [['switchTab', routes.sessions]])
    detailBookingPage.setData({ nextAction: 'results' })
    app.globalData.retestReportId = 'report/1'
    events.length = 0
    detailBookingPage.nextStep()
    assert.equal(app.globalData.retestReportId, '', '去查看成绩同样不保留补测上下文')
    assert.deepEqual(events, [['switchTab', routes.results]])

    // 反向互斥：从预约详情点改约时，必须清掉补测残留，避免场次页误入补测模式。
    detailBookingPage.setData({ id: 'bk/old', booking: { actions: { reschedule: true } } })
    app.globalData.retestReportId = 'report/1'
    app.globalData.bookingToChange = ''
    events.length = 0
    detailBookingPage.reschedule()
    assert.equal(app.globalData.retestReportId, '', '改约入口应清掉补测残留')
    assert.equal(app.globalData.bookingToChange, 'bk/old')
    assert.deepEqual(events, [['switchTab', routes.sessions]])

    // #76 真接口：补测确认页提交 createBooking 时携带 retestReportId（普通预约/改约不带）；详情页展示补测标识。
    assert(read('pages/booking-detail/booking-detail.wxml').includes('booking.retest'), '预约详情页展示补测预约标识')
    const { appointmentService } = require('../miniprogram/services/appointment.service.ts')
    const { identityService } = require('../miniprogram/services/identity.service.ts')
    const savedAppointment = { create: appointmentService.createBooking, getSlot: appointmentService.getSlot, student: identityService.getStudent, booking: appointmentService.getBooking, reschedule: appointmentService.rescheduleBooking }
    const retestSlot = { id: 'slot/retest', roundId: 'round/1', date: '2026-12-27', time: '09:00—10:00', location: '文体中心一楼 / 田径场', campus: '苏稽校区', status: 'open', statusText: '可预约', remaining: 4, capacity: 4, startAt: new Date().toISOString(), endAt: new Date(Date.now() + 3600000).toISOString(), cancelUntil: new Date(Date.now() + 1800000).toISOString(), bookingDeadline: new Date(Date.now() + 1800000).toISOString(), checkInDeadline: new Date(Date.now() + 1800000).toISOString(), isRetest: true, items: [{ code: 'vital', name: '肺活量', category: 'indoor', venue: '文体中心一楼', capacity: 2, remaining: 2 }, { code: 'sprint', name: '50米跑', category: 'outdoor', venue: '田径场', capacity: 2, remaining: 2 }] }
    try {
      let submitted = null
      appointmentService.getSlot = async () => retestSlot
      identityService.getStudent = async () => ({ id: 'stu-1', name: '测试学生', studentNo: '20260001', college: '体育学院', className: '体育 2601 班' })
      appointmentService.createBooking = async input => { submitted = input; return { id: 'bk/retest', slotId: input.slotId, roundName: '', date: '', time: '', location: '', status: 'reserved', statusText: '待签到', credential: '', notice: '', actions: { cancel: true, reschedule: false, abandon: false }, items: [], retest: true } }
      events.length = 0
      const retestConfirm = loadComponent('../miniprogram/pages/booking-confirm/booking-confirm.ts')
      retestConfirm.onLoad({ id: 'slot/retest', items: 'vital,sprint', retest: '1', reportId: 'report/1' })
      await retestConfirm.refresh()
      await retestConfirm.submit()
      assert.deepEqual(submitted.itemCodes, ['vital', 'sprint'])
      assert.equal(submitted.retestReportId, 'report/1', '补测预约提交须携带原成绩 id 供服务端校验')
      assert.equal('bookingId' in submitted, false)
      assert.equal(app.globalData.retestReportId, '', '预约成功后清掉补测上下文')
      assert.equal(events[0][0], 'redirectTo')
      // 普通预约不带 retestReportId。
      submitted = null
      const plainConfirm = loadComponent('../miniprogram/pages/booking-confirm/booking-confirm.ts')
      plainConfirm.onLoad({ id: 'slot/retest', items: 'vital' })
      await plainConfirm.refresh()
      await plainConfirm.submit()
      assert.equal('retestReportId' in submitted, false)
      assert.deepEqual(submitted.itemCodes, ['vital'])
      // 改约沿用原预约项目，不带 retestReportId。
      submitted = null
      appointmentService.getBooking = async () => ({ id: 'bk/old', slotId: 'slot/old', roundName: '', date: '', time: '', location: '', status: 'reserved', statusText: '待签到', credential: '', notice: '', actions: { cancel: true, reschedule: true, abandon: false }, items: [{ code: 'vital', name: '肺活量', venue: '文体中心一楼' }] })
      appointmentService.rescheduleBooking = async input => { submitted = input; return { id: input.bookingId, slotId: input.slotId, roundName: '', date: '', time: '', location: '', status: 'reserved', statusText: '待签到', credential: '', notice: '', actions: { cancel: true, reschedule: true, abandon: false }, items: [] } }
      const changeConfirm = loadComponent('../miniprogram/pages/booking-confirm/booking-confirm.ts')
      changeConfirm.onLoad({ id: 'slot/retest', bookingId: 'bk/old' })
      await changeConfirm.refresh()
      await changeConfirm.submit()
      assert.equal('retestReportId' in submitted, false, '改约不是补测预约')
      assert.equal(submitted.bookingId, 'bk/old')
    } finally {
      appointmentService.createBooking = savedAppointment.create
      appointmentService.getSlot = savedAppointment.getSlot
      identityService.getStudent = savedAppointment.student
      appointmentService.getBooking = savedAppointment.booking
      appointmentService.rescheduleBooking = savedAppointment.reschedule
    }
  } finally {
    restoreGlobal('getApp', oldGetApp)
    restoreGlobal('getCurrentPages', oldGetPages)
    restoreGlobal('wx', oldWx)
  }

  console.log('PASS 补考资格五态翻译、详情页参数、预约上下文写入/清理与确认页链路')
}
