const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createAppointmentCore } = require('../dist/.build/cloudfunctions/core/appointment')
const { createMemoryStore } = require('./support/memory.cjs')
const { randomUUID, randomBytes, createHash } = require('node:crypto')
const actor = { accountId: 'account-a', studentId: 'student-a' }
const other = { accountId: 'account-b', studentId: 'student-b' }
const create = (slotId = 's1', requestId = 'create-1') => ({
  action: 'createBooking', input: { slotId, requestId },
})
const change = (action, bookingId, requestId, extra = {}) => ({
  action, input: { bookingId, requestId, ...extra },
})
function fixture() {
  let time = 100
  const session = (id, extra = {}) => ({
    id, roundId: 'r1', startAt: 1000, endAt: 2000, bookingDeadline: 800,
    cancelUntil: 700, capacity: 1, state: 'open', ...extra,
  })
  const store = createMemoryStore([
    session('s1'), session('s2'), session('full'), session('paused', {state: 'paused'}),
    session('r2slot', {roundId: 'r2', startAt: 2000, endAt: 3000}),
  ], () => time)
  const issuer = {
    id: randomUUID,
    credential() {
      const value = randomBytes(32).toString('hex')
      return { value, hash: createHash('sha256').update(value).digest('hex') }
    },
  }
  return { store, issuer, core: createAppointmentCore(store, issuer), setTime: n => { time = n } }
}
const occupied = (f, id) => f.store.snapshot().bookings.filter(
  x => x.sessionId === id && x.status !== 'cancelled').length
const rejects = (promise, code) => assert.rejects(promise, error => error.code === code)

test('创建占一个名额，成功响应与审计同事务保存，重放不重复写入', async () => {
  const f = fixture()
  const first = await f.core.execute(actor, create())
  assert.equal(first.booking.status, 'reserved')
  assert.equal(first.booking.version, 1)
  assert.match(first.credential, /^[a-f0-9]{64}$/)
  assert.equal(first.booking.credentialHash, createHash('sha256').update(first.credential).digest('hex'))
  f.setTime(900)
  assert.deepEqual(await f.core.execute(actor, create()), first)
  assert.equal(occupied(f, 's1'), 1)
  assert.equal(f.store.snapshot().events.length, 1)
  assert.equal(Object.keys(f.store.snapshot().requests).length, 1)
})
test('不同学生并发争抢最后名额，仅一人成功', async () => {
  const f = fixture()
  const results = await Promise.allSettled([
    f.core.execute(actor, create()), f.core.execute(other, create()),
  ])
  assert.equal(results.filter(x => x.status === 'fulfilled').length, 1)
  assert.equal(results.find(x => x.status === 'rejected').reason.code, 'SESSION_FULL')
  assert.equal(occupied(f, 's1'), 1)
})
test('同学生并发预约不同场次只能成功一次，同轮次唯一', async () => {
  const f = fixture()
  const results = await Promise.allSettled([
    f.core.execute(actor, create()), f.core.execute(actor, create('s2', 'create-2')),
  ])
  assert.equal(results.filter(x => x.status === 'fulfilled').length, 1)
  assert.equal(results.find(x => x.status === 'rejected').reason.code, 'DUPLICATE_BOOKING')
  assert.equal(f.store.snapshot().bookings.length, 1)
})
test('同账号同幂等键不同内容被拒绝；相同内容并发只创建一次', async () => {
  const f = fixture()
  const [a, b] = await Promise.all([f.core.execute(actor, create()), f.core.execute(actor, create())])
  assert.deepEqual(a, b)
  await rejects(f.core.execute(actor, create('s2')), 'IDEMPOTENCY_CONFLICT')
  assert.equal(f.store.snapshot().bookings.length, 1)
})
test('取消回收一次名额，重复请求重放，新请求不重复取消', async () => {
  const f = fixture()
  const first = await f.core.execute(actor, create())
  const command = change('cancelBooking', first.booking.id, 'cancel-1')
  const cancelled = await f.core.execute(actor, command)
  assert.equal(cancelled.booking.status, 'cancelled')
  assert.equal(cancelled.credential, null)
  assert.equal(occupied(f, 's1'), 0)
  assert.deepEqual(await f.core.execute(actor, command), cancelled)
  await rejects(f.core.execute(actor, change('cancelBooking', first.booking.id, 'cancel-2')),
    'BOOKING_STATE_CONFLICT')
  await f.core.execute(other, create())
  assert.equal(occupied(f, 's1'), 1)
})
test('目标约满时改约失败，原单、凭证、版本、名额及事件保持不变', async () => {
  const f = fixture()
  const first = await f.core.execute(actor, create())
  await f.core.execute(other, create('full'))
  const before = f.store.snapshot()
  await rejects(f.core.execute(actor, change('rescheduleBooking', first.booking.id, 'move', {slotId: 'full'})),
    'SESSION_FULL')
  assert.deepEqual(f.store.snapshot(), before)
})
test('改约保留预约 ID、轮换凭证，原场次回收，目标占用；重放不再轮换', async () => {
  const f = fixture()
  const first = await f.core.execute(actor, create())
  const command = change('rescheduleBooking', first.booking.id, 'move', {slotId: 's2', expectedVersion: 1})
  const moved = await f.core.execute(actor, command)
  assert.equal(moved.booking.id, first.booking.id)
  assert.equal(moved.booking.sessionId, 's2')
  assert.equal(moved.booking.version, 2)
  assert.notEqual(moved.credential, first.credential)
  assert.notEqual(moved.booking.credentialHash, first.booking.credentialHash)
  assert.equal(occupied(f, 's1'), 0)
  assert.equal(occupied(f, 's2'), 1)
  assert.deepEqual(await f.core.execute(actor, command), moved)
})
test('改约跨轮次、同场次、暂停场次被拒绝', async () => {
  const f = fixture()
  const first = await f.core.execute(actor, create())
  for (const slotId of ['r2slot', 's1', 'paused']) {
    await rejects(f.core.execute(actor, change('rescheduleBooking', first.booking.id, 'move-' + slotId, {slotId})),
      'SESSION_UNAVAILABLE')
  }
  assert.equal(occupied(f, 's1'), 1)
})
test('创建使用 bookingDeadline，取消使用 cancelUntil，边界时刻不允许变更', async () => {
  const f = fixture()
  f.setTime(750)
  const first = await f.core.execute(actor, create())
  await rejects(f.core.execute(actor, change('cancelBooking', first.booking.id, 'late')),
    'CANCEL_DEADLINE_PASSED')
  f.setTime(800)
  await rejects(f.core.execute(other, create('s2')), 'BOOKING_DEADLINE_PASSED')
  const g = fixture()
  const second = await g.core.execute(actor, create())
  g.setTime(700)
  await rejects(g.core.execute(actor, change('cancelBooking', second.booking.id, 'at-deadline')),
    'CANCEL_DEADLINE_PASSED')
})
test('放弃仅在开始后允许，且不释放名额、不自动变成未到场', async () => {
  const f = fixture()
  const first = await f.core.execute(actor, create())
  await rejects(f.core.execute(actor, change('abandonBooking', first.booking.id, 'early')),
    'BOOKING_STATE_CONFLICT')
  f.setTime(1000)
  const withdrawn = await f.core.execute(actor, change('abandonBooking', first.booking.id, 'started'))
  assert.equal(withdrawn.booking.status, 'withdrawn')
  assert.equal(occupied(f, 's1'), 1)
  assert.equal(f.store.snapshot().bookings.length, 1)
})
test('预约归属与期望版本校验失败不产生任何写入', async () => {
  const f = fixture()
  const first = await f.core.execute(actor, create())
  const before = f.store.snapshot()
  await rejects(f.core.execute(other, change('cancelBooking', first.booking.id, 'stolen')), 'NOT_FOUND')
  await rejects(f.core.execute(actor, change('cancelBooking', first.booking.id, 'stale', {expectedVersion: 2})),
    'VERSION_CONFLICT')
  assert.deepEqual(f.store.snapshot(), before)
})
test('审计或幂等写入失败时，预约变更整体回滚，可用原请求重试', async () => {
  for (const failed of ['appendEvent', 'putRequest']) {
    const f = fixture()
    const first = await f.core.execute(actor, create())
    const before = f.store.snapshot()
    const brokenStore = {
      transaction: work => f.store.transaction(tx => work({
        ...tx, [failed]: async () => { throw new Error('storage unavailable') },
      })),
    }
    const broken = createAppointmentCore(brokenStore, f.issuer)
    const command = change('rescheduleBooking', first.booking.id, 'move', {slotId: 's2'})
    await assert.rejects(broken.execute(actor, command), /storage unavailable/)
    assert.deepEqual(f.store.snapshot(), before)
    const result = await f.core.execute(actor, command)
    assert.equal(result.booking.sessionId, 's2')
  }
})
test('取消与改约并发串行化后仍保留正确名额，不出现半完成改约', async () => {
  const f = fixture()
  const first = await f.core.execute(actor, create())
  await Promise.allSettled([
    f.core.execute(actor, change('rescheduleBooking', first.booking.id, 'move', {slotId: 's2', expectedVersion: 1})),
    f.core.execute(actor, change('cancelBooking', first.booking.id, 'cancel', {expectedVersion: 1})),
  ])
  const state = f.store.snapshot()
  assert.equal(state.bookings.length, 1)
  assert.equal(state.bookings[0].version, 2)
  assert.equal(state.events.length, 2)
  assert.equal(occupied(f, 's1') + occupied(f, 's2'), state.bookings[0].status === 'cancelled' ? 0 : 1)
})
const { createAppointmentHandler, main } = require('../dist/.build/cloudfunctions/appointment')
test('边界拒绝伪造身份、未知动作、空参数及错误版本，不写入数据', async () => {
  const f = fixture()
  const handler = createAppointmentHandler(f.core, async () => actor)
  const invalid = [null, {}, {action: 'dropAll', input: {}},
    {...create(), accountId: 'forged'},
    {action: 'createBooking', input: {slotId: 's1', requestId: ' ', studentId: 'forged'}},
    {action: 'createBooking', input: {slotId: '', requestId: 'ok'}},
    {action: 'createBooking', input: {slotId: 's1', requestId: 'x'.repeat(129)}},
    change('cancelBooking', 'b1', 'ok', {expectedVersion: 0}),
    change('cancelBooking', 'b1', 'ok', {expectedVersion: 1.2})]
  for (const event of invalid) {
    const response = await handler(event, {})
    assert.equal(response.success, false)
    assert.equal(response.error.code, 'INVALID_ARGUMENT')
  }
  assert.equal(f.store.snapshot().bookings.length, 0)
})
test('可信上下文解析身份；无认证和未绑定学生均拒绝；成功返回统一信封', async () => {
  const f = fixture()
  const unauthenticated = createAppointmentHandler(f.core, async () => null)
  assert.equal((await unauthenticated(create(), {})).error.code, 'UNAUTHENTICATED')
  const unbound = createAppointmentHandler(f.core, async () => ({accountId: 'a'}))
  assert.equal((await unbound(create(), {})).error.code, 'STUDENT_NOT_BOUND')
  const handler = createAppointmentHandler(f.core, async context => {
    assert.deepEqual(context, {trusted: true})
    return actor
  })
  const response = await handler(create(), {trusted: true})
  assert.equal(response.success, true)
  assert.equal(response.data.booking.studentId, 'student-a')
})
test('未知异常对外脱敏，未配置云函数默认拒绝，不以客户端身份启动', async () => {
  const f = fixture()
  const handler = createAppointmentHandler(f.core, async () => { throw new Error('postgres password secret') })
  const result = await handler(create(), {})
  assert.equal(result.error.code, 'INTERNAL_ERROR')
  assert.doesNotMatch(JSON.stringify(result), /password|postgres|secret/)
  assert.equal((await main({...create(), studentId: 'forged'}, {})).error.code, 'BACKEND_NOT_CONFIGURED')
})
test('不同轮次允许独立预约；缺失场次拒绝且不缓存失败', async () => {
  const f = fixture()
  await rejects(f.core.execute(actor, create('missing')), 'NOT_FOUND')
  assert.equal(Object.keys(f.store.snapshot().requests).length, 0)
  await f.core.execute(actor, create())
  await f.core.execute(actor, create('r2slot', 'other-round'))
  assert.equal(f.store.snapshot().bookings.length, 2)
})
const { execFileSync } = require('node:child_process')
const path = require('node:path')
test('独立函数产物可加载应用层及共享错误模块，默认保持未配置', async () => {
  execFileSync(process.execPath, ['scripts/package.cjs'], {cwd: path.resolve(__dirname, '..')})
  const entry = require('../dist/appointment')
  assert.equal(typeof entry.createAppointmentHandler, 'function')
  const f = fixture()
  const handler = entry.createAppointmentHandler(f.core, async () => actor)
  assert.equal((await handler(create(), {})).success, true)
  assert.equal((await entry.main({}, {})).error.code, 'BACKEND_NOT_CONFIGURED')
})
test('已签到、未到场等状态拒绝学生变更，既有占用不被释放', async () => {
  for (const status of ['checked_in', 'absent', 'withdrawn']) {
    const f = fixture()
    const first = await f.core.execute(actor, create())
    await f.store.transaction(async tx => tx.updateBooking({...first.booking, status}, 1))
    const before = f.store.snapshot()
    await rejects(f.core.execute(actor, change('cancelBooking', first.booking.id, 'cancel')),
      'BOOKING_STATE_CONFLICT')
    assert.deepEqual(f.store.snapshot(), before)
    assert.equal(occupied(f, 's1'), 1)
  }
})
test('改约目标截止不影响原单，取消不要求场次保持开放', async () => {
  const f = fixture()
  const first = await f.core.execute(actor, create())
  // 测试场次配置变更：用独立 fixture 中可配置的初始场次覆盖。
  const store = createMemoryStore([
    {id: 's1', roundId: 'r1', startAt: 1000, endAt: 2000, bookingDeadline: 800,
      cancelUntil: 700, capacity: 1, state: 'paused'},
    {id: 's2', roundId: 'r1', startAt: 1000, endAt: 2000, bookingDeadline: 50,
      cancelUntil: 700, capacity: 1, state: 'open'},
  ], () => 100)
  await store.transaction(tx => tx.insertBooking(first.booking))
  const core = createAppointmentCore(store, f.issuer)
  await rejects(core.execute(actor, change('rescheduleBooking', first.booking.id, 'move', {slotId: 's2'})),
    'BOOKING_DEADLINE_PASSED')
  assert.equal(store.snapshot().bookings[0].sessionId, 's1')
  assert.equal((await core.execute(actor, change('cancelBooking', first.booking.id, 'cancel'))).booking.status,
    'cancelled')
})
test('规范化请求不受字段顺序影响，版本或绑定改变不能复用原幂等结果', async () => {
  const f = fixture()
  const first = await f.core.execute(actor, create())
  assert.deepEqual(await f.core.execute(actor, {
    input: {requestId: 'create-1', slotId: 's1'}, action: 'createBooking',
  }), first)
  await rejects(f.core.execute({...actor, studentId: 'student-other'}, create()), 'IDEMPOTENCY_CONFLICT')
  await f.core.execute(actor, change('cancelBooking', first.booking.id, 'cancel', {expectedVersion: 1}))
  await rejects(f.core.execute(actor, change('cancelBooking', first.booking.id, 'cancel', {expectedVersion: 2})),
    'IDEMPOTENCY_CONFLICT')
})

test('预约在开始后恰满 15 分钟时失效，并释放原场次名额', async () => {
  let now = 0
  const startAt = 60_000, endAt = startAt + 60 * 60_000
  const session = {id:'s1',roundId:'r1',startAt,endAt,bookingDeadline:startAt,cancelUntil:startAt,capacity:1,state:'open'}
  const store = createMemoryStore([session,{...session,id:'s2',startAt:endAt,endAt:endAt+60*60_000,bookingDeadline:endAt}], () => now)
  const core = createAppointmentCore(store, fixture().issuer)
  const first = await core.execute(actor, create())
  now = startAt + 15 * 60_000 - 1
  await rejects(core.execute(actor, create('s2', 'too-early')), 'DUPLICATE_BOOKING')
  now += 1
  await core.execute(actor, create('s2', 'rebook'))
  assert.equal(store.snapshot().bookings[0].status, 'cancelled')
  assert.equal(store.snapshot().bookings[0].cancelReason, 'timeout')
  assert.equal(await store.transaction(tx => tx.backfillRemaining('s1')), 1)
  assert.equal(store.snapshot().events.filter(event => event.action === 'timeout' && event.bookingId === first.booking.id).length, 1)
})
