// issue #75：现场签到页展示所选项目与场地、登记异常（不改签到状态）并回读异常列表。
const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('../cloudfunctions/node_modules/typescript')
require.extensions['.ts'] = (m, f) => m._compile(ts.transpileModule(fs.readFileSync(f, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: f }).outputText, f)

const { adminService } = require('../miniprogram/admin/services/admin.service.ts')
const { checkinExceptionService } = require('../miniprogram/admin/services/checkin-exception.service.ts')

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

const student = { id: 'st1', studentNo: '20260001', name: '现场学生', sex: 'male', college: '体育学院', className: '体教2601' }
const items = [
  { code: 'vital', name: '肺活量', venue: '文体中心一楼' },
  { code: 'sprint', name: '50米跑', venue: '田径场' },
]
const baseBooking = {
  id: 'b1', sessionId: 's1', student, credential: '1234567890', status: 'reserved', statusText: '待签到', version: 3,
  checkedInAt: '', checkedInText: '暂无签到记录', items,
  session: { id: 's1', title: '项目场次', date: '2026-12-26', startTime: '09:00', endTime: '10:00', location: '文体中心一楼 / 田径场', state: 'open' },
  canCheckin: true,
}
const exception = {
  id: 'e1', bookingId: 'b1', sessionId: 's1', reason: '学生迟到 10 分钟', createdAt: '2026-12-24T00:00:00.000Z',
  student: { name: '现场学生', studentNo: '20260001', college: '体育学院', className: '体教2601' },
  handledBy: 'exc-staff', session: { title: '项目场次', date: '2026-12-26' },
}

test('签到页：查询结果展示所选项目及各自场地，异常登记保留签到状态并刷新列表', async () => {
  const oldWx = global.wx
  const toasts = []
  global.wx = { ...oldWx, showToast: input => toasts.push(input.title) }
  const saved = {
    find: adminService.findCredential, session: adminService.getSession, change: adminService.changeBooking,
    page: checkinExceptionService.page, add: checkinExceptionService.add,
  }
  let pageCalls = 0, addCalls = []
  let currentStatus = 'reserved'
  try {
    adminService.findCredential = async () => ({ ...baseBooking, status: currentStatus, canCheckin: currentStatus === 'reserved' })
    adminService.getSession = async () => baseBooking.session
    adminService.changeBooking = async () => { currentStatus = 'checked_in'; return { ...baseBooking, status: 'checked_in', checkedInAt: '2026-12-26T01:05:00.000Z' } }
    checkinExceptionService.page = async query => {
      pageCalls++
      assert.equal(query.sessionId, 's1')
      return { items: pageCalls === 1 ? [] : [exception], total: pageCalls === 1 ? 0 : 1, page: 1, pageSize: 20 }
    }
    checkinExceptionService.add = async (bookingId, reason) => { addCalls.push([bookingId, reason]); return { id: 'e1', bookingId, sessionId: 's1', reason, createdAt: exception.createdAt } }

    const scanner = page('../miniprogram/admin/pages/checkin/checkin.ts')
    scanner.onLoad({ sessionId: 's1' })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(pageCalls, 1, '进入页面即加载本场次异常记录')
    scanner.setData({ credential: '1234567890' })
    await scanner.lookup(false)
    assert.equal(scanner.data.booking.items.length, 2, '核验结果带出所选全部项目')
    assert.deepEqual(scanner.data.booking.items.map(i => i.venue), ['文体中心一楼', '田径场'])

    // 原因不足 2 字：不提交、显示错误。
    scanner.openException()
    assert.equal(scanner.data.exceptionOpen, true)
    scanner.inputException({ detail: { value: 'x' } })
    await scanner.saveException()
    assert.equal(addCalls.length, 0)
    assert.match(scanner.data.exceptionError, /异常原因/)
    assert.equal(scanner.data.booking.status, 'reserved')

    // 正常登记：写记录、提示、重新读取列表，签到状态不变。
    scanner.inputException({ detail: { value: ' 学生迟到 10 分钟 ' } })
    await scanner.saveException()
    assert.deepEqual(addCalls, [['b1', '学生迟到 10 分钟']])
    assert.equal(scanner.data.exceptionOpen, false)
    assert.equal(scanner.data.exceptionReason, '')
    assert.equal(scanner.data.booking.status, 'reserved', '登记异常不改变签到状态')
    assert.equal(scanner.data.booking.version, 3, '登记异常不修改预约版本号')
    assert.equal(toasts.at(-1), '异常已记录')
    assert.equal(pageCalls, 2)
    assert.equal(scanner.data.exceptions.length, 1)
    assert.equal(scanner.data.exceptions[0].reason, '学生迟到 10 分钟')
    assert.equal(scanner.data.exceptions[0].handledBy, 'exc-staff')
    assert.ok(scanner.data.exceptions[0].createdText, '列表展示格式化后的登记时间')
    assert.equal(scanner.data.exceptionTotal, 1)

    scanner.openException()
    scanner.inputException({ detail: { value: '上一位学生的草稿' } })
    scanner.next()
    adminService.findCredential = async () => ({ ...baseBooking, id: 'b2' })
    scanner.setData({ credential: '另一位学生' })
    await scanner.lookup(false)
    assert.equal(scanner.data.booking.id, 'b2')
    assert.equal(scanner.data.exceptionOpen, false)
    assert.equal(scanner.data.exceptionReason, '')

    // 正常签到后仍可查询异常；登记按钮文案与模板存在。
    const template = fs.readFileSync(path.resolve(__dirname, '../miniprogram/admin/pages/checkin/checkin.wxml'), 'utf8')
    assert.match(template, /booking\.items/)
    assert.match(template, /item\.venue/)
    assert.match(template, /登记异常/)
    assert.match(template, /异常记录/)
    scanner.onUnload()
  } finally {
    adminService.findCredential = saved.find
    adminService.getSession = saved.session
    adminService.changeBooking = saved.change
    checkinExceptionService.page = saved.page
    checkinExceptionService.add = saved.add
    global.wx = oldWx
  }
})
