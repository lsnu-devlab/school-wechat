const assert = require('node:assert/strict')
exports.run = async () => {
  const { createAdminMock } = require('./fixtures/admin/mock.ts')
  const {
    csvTemplate: templateHeader,
    parseCsv,
  } = require('../miniprogram/admin/services/csv.ts')
  const csvTemplate = templateHeader +
    '2026001001,陈同学,男,1,172,62,3800,7.8,12,230,12,245\r\n2026001002,李同学,女,2,162,52,3000,8.8,18,185,40,235\r\n'
  let now = new Date('2026-11-23T12:00:00').getTime()
  const service = createAdminMock(() => now)
  const conflict = (error) => error.code === 'CONFLICT'
  const sessions = await service.getSessions()
  sessions[0].capacity = 999
  assert.equal((await service.getSession('session-1')).capacity, 80)
  const first = await service.getSession('session-1'),
    before = await service.getBookings('session-1')
  assert.equal(first.booked, 60)
  assert.equal(first.checkedIn, 40)
  await assert.rejects(
    service.saveSession({ ...first, capacity: 4 }, first.id, first.version),
    conflict,
  )
  await assert.rejects(
    service.saveSession(
      { ...first, startTime: '01:00' },
      first.id,
      first.version,
    ),
    conflict,
  )
  const paused = await service.setSessionState(
    first.id,
    'paused',
    first.version,
  )
  assert.equal(
    (await service.getBookings(first.id)).length,
    before.length,
    '暂停保留名单',
  )
  let booking = before.find((item) => item.status === 'reserved')
  await assert.rejects(
    service.changeBooking(booking.id, 'checkin', booking.version),
    conflict,
  )
  await assert.rejects(
    service.setSessionState(first.id, 'open', first.version),
    conflict,
  )
  await service.setSessionState(first.id, 'open', paused.version)
  await assert.rejects(
    service.changeBooking(booking.id, 'complete', booking.version),
    conflict,
  )
  booking = await service.changeBooking(booking.id, 'checkin', booking.version)
  await assert.rejects(
    service.changeBooking(booking.id, 'checkin', booking.version),
    conflict,
  )
  assert.equal(booking.status, 'checked_in', '扫码仅记录签到')
  assert(booking.checkedInAt)
  await assert.rejects(
    service.changeBooking(booking.id, 'complete', booking.version),
    conflict,
  )
  await assert.rejects(
    service.changeBooking(booking.id, 'checkin', 1),
    conflict,
  )
  await assert.rejects(
    service.findCredential('not-a-code'),
    (error) => error.code === 'NOT_FOUND',
  )
  assert.equal(
    (await service.findCredential(booking.credential)).id,
    booking.id,
  )
  const future = (await service.getBookings('session-2'))[0]
  await assert.rejects(
    service.changeBooking(future.id, 'checkin', future.version),
    conflict,
  )
  now = new Date('2026-11-24T16:00:00').getTime()
  await assert.rejects(
    service.changeBooking(future.id, 'checkin', future.version),
    conflict,
  )
  now = new Date('2026-11-23T12:00:00').getTime()
  const timed = createAdminMock(() => now)
  const target = (await timed.getBookings('session-2'))[0]
  now = new Date('2026-11-24T13:59:59').getTime()
  await assert.rejects(
    timed.changeBooking(target.id, 'checkin', target.version),
    conflict,
  )
  now = new Date('2026-11-24T14:00:00').getTime()
  assert.equal(
    (await timed.changeBooking(target.id, 'checkin', target.version)).status,
    'checked_in',
  )
  now = new Date('2026-11-23T12:00:00').getTime()
  const {
    bookingPresentation,
  } = require('../miniprogram/utils/booking-view.ts')
  const credentialBooking = {
    date: '2026-11-24',
    time: '14:00—16:00',
    status: 'reserved',
  }
  for (const [time, valid] of [
    ['13:59:59', false],
    ['14:00:00', true],
    ['15:59:59', true],
    ['16:00:00', false],
  ])
    assert.equal(
      bookingPresentation(
        credentialBooking,
        new Date('2026-11-24T' + time).getTime(),
      ).usableCode,
      valid,
    )
  const paged = createAdminMock(() => now)
  const firstPage = await paged.getBookingPage({
    sessionId: 'session-1',
    page: 1,
    pageSize: 2,
  })
  const secondPage = await paged.getBookingPage({
    sessionId: 'session-1',
    page: 2,
    pageSize: 2,
  })
  assert.equal(firstPage.total, 60)
  assert.equal(firstPage.items.length, 2)
  assert(
    !secondPage.items.some((item) =>
      firstPage.items.some((previous) => previous.id === item.id),
    ),
  )
  const signed = await paged.getBookingPage({
    sessionId: 'session-1',
    attendance: 'signed',
    page: 1,
    pageSize: 20,
  })
  assert.equal(signed.total, 40)
  const searched = await paged.getBookingPage({
    search: '2026001006',
    page: 1,
    pageSize: 20,
  })
  assert.equal(searched.total, 1)
  const whole = await paged.getBookingPage({
    sessionId: 'session-1',
    itemCode: 'whole',
    page: 1,
    pageSize: 50,
  })
  assert.equal(whole.total, 21)
  assert(
    whole.items.every(
      (item) => item.itemCode === undefined && item.itemName === undefined,
    ),
  )
  const vital = await paged.getBookingPage({
    sessionId: 'session-1',
    itemCode: 'vital',
    page: 1,
    pageSize: 20,
  })
  // #74 合入后预约项目目录为 10 项（含身高/体重），样例按 i % 10 轮转：session-1 中项目为 vital 且非整场的记录为 4 条。
  assert.equal(vital.total, 4)
  assert(
    vital.items.every(
      (item) => item.itemCode === 'vital' && item.itemName === '肺活量',
    ),
  )
  await assert.rejects(
    paged.getBookingPage({ page: 0, pageSize: 20 }),
    conflict,
  )
  await assert.rejects(
    paged.getBookingPage({ page: 1, pageSize: 20, itemCode: 'unknown' }),
    conflict,
  )
  const meta = {
    name: '期末测试',
    academicYear: '2026—2027',
    date: '2026-11-23',
  }
  const preview = await service.previewImport(csvTemplate, meta)
  assert.equal(preview.valid, 2)
  assert.equal(preview.invalid, 0)
  preview.rows[0].record.student.name = '外部修改'
  const batch = await service.confirmImport(preview.token)
  assert.equal(batch.published, false)
  assert.equal(batch.records[0].student.name, '陈同学')
  assert.equal(
    (await service.confirmImport(preview.token)).id,
    batch.id,
    '导入确认幂等',
  )
  const published = await service.setPublished(batch.id, true, batch.version)
  assert.equal(published.published, true)
  await assert.rejects(
    service.setPublished(batch.id, false, batch.version),
    conflict,
  )
  assert.equal(
    (await service.setPublished(batch.id, false, published.version)).published,
    false,
  )
  const invalid = await service.previewImport(
    csvTemplate.replace('172,62', '172,'),
    meta,
  )
  assert.equal(invalid.invalid, 1)
  await assert.rejects(service.confirmImport(invalid.token), conflict)
  const duplicate = await service.previewImport(
    csvTemplate + csvTemplate.split('\r\n')[1] + '\r\n',
    meta,
  )
  assert.equal(duplicate.invalid, 1)
  await assert.rejects(
    service.previewImport(csvTemplate, { ...meta, date: '2026-02-30' }),
    conflict,
  )
  await assert.rejects(
    service.previewImport(csvTemplate, { ...meta, academicYear: '2026—2029' }),
    conflict,
  )
  const historical = await service.previewImport(
    csvTemplate.split('\r\n')[0] +
      '\r\n2026001002,李同学,女,1,162,52,3000,8.8,18,185,40,235',
    { ...meta, academicYear: '2025—2026', date: '2025-11-23' },
  )
  assert.equal(historical.invalid, 0, '历史成绩允许填写测试时年级')
  assert.equal(historical.rows[0].record.report.collegeYear, 1)
  const historyBatch = await service.confirmImport(historical.token)
  assert.equal(historyBatch.records[0].report.collegeYear, 1)
  assert.equal(
    (await service.getStudents()).find(
      (student) => student.studentNo === '2026001002',
    ).collegeYear,
    2,
    '历史导入不修改当前档案',
  )
  const {
    attendanceOptions,
    matchesAttendance,
  } = require('../miniprogram/admin/attendance.ts')
  assert.equal(new Set(attendanceOptions.map((option) => option.label)).size, 3)
  for (const status of ['checked_in', 'entered', 'completed'])
    assert(matchesAttendance(status, 'signed'))
  assert(!matchesAttendance('withdrawn', 'signed'))
  assert(matchesAttendance('withdrawn', 'signed', '2026-12-01T09:30:00+08:00'))
  const { bookingView } = require('../miniprogram/admin/view.ts')
  const { bookingStatusText } = require('../miniprogram/admin/labels.ts')
  const withdrawn = { status: 'withdrawn' }
  for (const [checkedInAt, expected] of [[undefined, '已放弃'], ['2026-12-01T09:30:00+08:00', '已签到']]) {
    const booking = { ...withdrawn, checkedInAt }
    assert.equal(bookingStatusText(booking), expected)
    assert.equal(bookingView(booking, []).statusText, expected)
  }
  assert(!matchesAttendance('reserved', 'signed'))
  assert(matchesAttendance('reserved', 'pending'))
  assert(!matchesAttendance('cancelled', 'signed'))
  assert(!matchesAttendance('absent', 'pending'))
  const invalidYear = await service.previewImport(
    csvTemplate.replace('陈同学,男,1', '陈同学,男,5'),
    meta,
  )
  assert.equal(invalidYear.invalid, 1, '测试年级仍须为1至4')
  const low = await service.previewImport(
    csvTemplate.replace('7.8', '99'),
    meta,
  )
  assert.equal(low.invalid, 0)
  const pending = await service.confirmImport(low.token)
  await assert.rejects(
    service.setPublished(pending.id, true, pending.version),
    conflict,
  )
  const wrong = await service.previewImport(
    csvTemplate.replace('陈同学,男,1', '陈同学,女,1'),
    meta,
  )
  assert.equal(wrong.invalid, 1)
  assert.deepEqual(parseCsv('\uFEFFa,b\r\n"a,b","x""y"'), [
    ['a', 'b'],
    ['a,b', 'x"y'],
  ])
  assert.throws(() => parseCsv('a,b\n"bad'))
  const count = (await service.getStudents()).length
  const header = '学号,姓名,性别,年级,学院,班级\n'
  await assert.rejects(
    service.importStudents(
      header +
        '00001234,新同学,男,1,体育学院,体教2601\n2026001001,陈同学,男,1,体育学院,体教2601',
    ),
    conflict,
  )
  assert.equal((await service.getStudents()).length, count, '名单错误整批回滚')
  assert.equal(
    await service.importStudents(
      header + '00001234,新同学,男,1,体育学院,体教2601',
    ),
    1,
  )
  const added = (await service.getStudents()).find(
    (item) => item.studentNo === '00001234',
  )
  assert(added)
  await service.updateStudents([added.id], {
    college: '运动学院',
    className: '运动2602',
  })
  assert.equal(
    (await service.getStudents()).find((item) => item.id === added.id)
      .className,
    '运动2602',
  )
  console.log(
    'PASS 管理 Service：容量锁定、版本冲突、暂停留单、签到时间、分页筛选、时段边界、CSV校验、原子导入、发布与撤回',
  )
}
