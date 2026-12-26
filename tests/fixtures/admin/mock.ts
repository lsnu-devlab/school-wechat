import { matchesAttendance } from '../../../miniprogram/admin/attendance'
import { createStudentSeeds } from './seed'
import type {
  AdminService,
  AdminSession,
  AdminStudent,
  AdminBooking,
  SessionInput,
  SessionState,
  BookingAction,
  ResultBatch,
  ImportPreview,
  ImportMeta,
  ResultRecord,
} from '../../../miniprogram/admin/models'
import type { BookingStatus, TestItem } from '../../../miniprogram/models/fitness'
import { ServiceError } from '../../../miniprogram/services/service-error'
import { evaluateReport } from '../../../miniprogram/domain/scoring'
import { toDateKey } from '../../../miniprogram/utils/booking-view'
import { parseCsv, csvHeaders } from '../../../miniprogram/admin/services/csv'
import { bookingProjects, isBookingProjectCode, wholeSessionProject } from '../../../shared/booking-projects'

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value))
function fail(message: string): never {
  throw new ServiceError('CONFLICT', message)
}
const timestamp = (value: string) => new Date(value).getTime()
function validDate(date: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(timestamp(date + 'T00:00:00')) &&
    toDateKey(timestamp(date + 'T00:00:00')) === date
  )
}
const validTime = (time: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(time)
const occupied = (status: BookingStatus) =>
  !['cancelled', 'absent'].includes(status)
const transitions: Record<
  BookingAction,
  { from: BookingStatus[]; to: BookingStatus }
> = {
  checkin: { from: ['reserved'], to: 'checked_in' },
  cancel: { from: ['reserved'], to: 'cancelled' },
}
export function createAdminMock(now: () => number = Date.now): AdminService {
  let sequence = 100
  const today = toDateKey(now()),
    day = (offset: number) => {
      const date = new Date(today + 'T12:00:00')
      date.setDate(date.getDate() + offset)
      return toDateKey(date.getTime())
    }
  const students = createStudentSeeds()
  const sessions: AdminSession[] = [0, 1, 2, 3].map((offset) => ({
    id: 'session-' + (offset + 1),
    version: 1,
    title:
      '秋季体测 · ' +
      (offset === 0 ? '现场测试' : offset === 3 ? '补测' : '常规测试'),
    date: day(offset),
    startTime: offset === 0 ? '00:00' : '14:00',
    endTime: offset === 0 ? '23:59' : '16:00',
    location: offset % 2 === 0 ? '海棠校区-北操场' : '海棠校区-南操场',
    capacity: 80,
    state: offset === 2 ? 'paused' : 'open',
    bookingDeadline: day(offset) + 'T' + (offset === 0 ? '00:00' : '13:00'),
    checkInDeadline: day(offset) + 'T' + (offset === 0 ? '23:59' : '16:00'),
    booked: 0,
    checkedIn: 0,
    entered: 0,
    completed: 0,
  }))
  const bookings: AdminBooking[] = students.slice(0, 150).map((student, i) => {
    const sessionId =
      i === 5 || (i >= 61 && i < 100)
        ? 'session-2'
        : i < 61
          ? 'session-1'
          : i < 130
            ? 'session-3'
            : 'session-4'
    const signed = sessionId === 'session-1' && i > 0 && (i < 5 || i % 3 !== 0)
    const project = i % 3 === 0 ? undefined : bookingProjects[i % bookingProjects.length]
    return {
      id: 'registration-' + (i + 1),
      sessionId,
      student,
      credential:
        'TY' + today.replace(/-/g, '') + String(i + 1).padStart(4, '0'),
      status: signed ? 'checked_in' : 'reserved',
      version: 1,
      checkedInAt: signed ? today + 'T09:00:00' : undefined,
      ...(project ? { itemCode: project.code, itemName: project.name } : {}),
    }
  })
  function sampleRecord(student: AdminStudent): ResultRecord {
    const female = student.sex === 'female'
    const raw: [string, string, number, string][] = [
      ['height', '身高', female ? 162 : 172, 'cm'],
      ['weight', '体重', female ? 52 : 62, 'kg'],
      ['vital', '肺活量', female ? 3000 : 3800, 'mL'],
      ['sprint', '50 米跑', female ? 8.8 : 7.8, '秒'],
      ['reach', '坐位体前屈', 18, 'cm'],
      ['jump', '立定跳远', female ? 185 : 230, 'cm'],
      [
        female ? 'situp' : 'pullup',
        female ? '1 分钟仰卧起坐' : '引体向上',
        female ? 40 : 12,
        '次',
      ],
      [
        female ? 'run800' : 'run1000',
        female ? '800 米跑' : '1000 米跑',
        female ? 235 : 245,
        '秒',
      ],
    ]
    const report = {
      id: 'record-' + student.id,
      academicYear: '2026—2027',
      batch: '秋季体测 · 第一批',
      date: today,
      totalScore: null as number | null,
      grade: '待评定',
      updatedAt: today,
      sex: student.sex,
      collegeYear: student.collegeYear,
      items: raw.map(([id, name, value, unit]): TestItem => ({
        id,
        name,
        value,
        unit,
        score: null,
        status: 'measured',
        statusText: '已测量',
      })),
    }
    const assessed = evaluateReport(report)
    report.totalScore = assessed.totalScore
    report.grade = assessed.grade
    return { student: clone(student), report }
  }
  const batches: ResultBatch[] = [
    {
      id: 'batch-1',
      name: '秋季体测 · 第一批',
      academicYear: '2026—2027',
      date: today,
      published: false,
      version: 1,
      records: students.slice(0, 90).map(sampleRecord),
    },
  ]
  batches.push({
    id: 'batch-2', name: '秋季体测 · 第二批', academicYear: '2026—2027',
    date: day(-7), published: true, version: 1,
    records: students.slice(120, 210).map(student => {
      const record = sampleRecord(student)
      record.report.id = 'record-batch-2-' + student.id
      record.report.batch = '秋季体测 · 第二批'
      record.report.date = day(-7)
      record.report.updatedAt = day(-5)
      return record
    }),
  })
  const previews = new Map<
    string,
    { preview: ImportPreview; meta: ImportMeta; batchId?: string }
  >()
  const getSession = (id: string) => {
    const value = sessions.find((item) => item.id === id)
    if (!value) throw new ServiceError('NOT_FOUND', '场次不存在')
    return value
  }
  const getBooking = (id: string) => {
    const value = bookings.find((item) => item.id === id)
    if (!value) throw new ServiceError('NOT_FOUND', '预约不存在')
    return value
  }
  const getBatch = (id: string) => {
    const value = batches.find((item) => item.id === id)
    if (!value) throw new ServiceError('NOT_FOUND', '成绩批次不存在')
    return value
  }
  function present(session: AdminSession): AdminSession {
    const list = bookings.filter((item) => item.sessionId === session.id)
    return {
      ...clone(session),
      booked: list.filter((item) => occupied(item.status)).length,
      checkedIn: list.filter((item) =>
        ['checked_in', 'entered', 'completed', 'withdrawn'].includes(
          item.status,
        ),
      ).length,
      entered: list.filter((item) => item.status === 'entered').length,
      completed: list.filter((item) => item.status === 'completed').length,
    }
  }
  function validate(input: SessionInput) {
    if (
      !input.title.trim() ||
      input.title.trim().length > 50 ||
      !input.location.trim() ||
      input.location.trim().length > 80
    )
      fail('请填写场次名称和测试地点，名称限50字、地点限80字')
    if (
      !validDate(input.date) ||
      !validTime(input.startTime) ||
      !validTime(input.endTime) ||
      input.startTime >= input.endTime
    )
      fail('请检查日期和起止时间')
    if (
      !Number.isInteger(input.capacity) ||
      input.capacity < 1 ||
      input.capacity > 1000
    )
      fail('容量应为1至1000的整数')
    if (!['open', 'paused', 'closed'].includes(input.state))
      fail('场次状态有误')
    const start = timestamp(input.date + 'T' + input.startTime),
      end = timestamp(input.date + 'T' + input.endTime)
    const deadlinePattern = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/
    if (
      ![input.bookingDeadline, input.checkInDeadline].every(
        (value) => deadlinePattern.test(value) && validDate(value.slice(0, 10)),
      )
    )
      fail('请检查截止日期时间')
    if (
      timestamp(input.bookingDeadline) > start ||
      timestamp(input.checkInDeadline) < start ||
      timestamp(input.checkInDeadline) > end
    )
      fail('预约截止不能晚于开始时间，签到截止须在场次起止之间')
  }
  function validateTransition(
    booking: AdminBooking,
    action: BookingAction,
    version: number,
  ) {
    const session = getSession(booking.sessionId),
      transition = transitions[action]
    if (booking.version !== version) fail('预约状态已更新，请刷新后核实')
    if (!transition || !transition.from.includes(booking.status))
      fail('当前预约状态不支持此操作')
    if (action === 'checkin') {
      if (session.state !== 'open') fail('该场次暂停或关闭，暂不能签到入场')
      if (
        session.date !== toDateKey(now()) ||
        now() >= timestamp(session.date + 'T' + session.endTime)
      )
        fail('当前不在测试日期或场次已结束')
      if (
        action === 'checkin' &&
        now() < timestamp(session.date + 'T' + session.startTime)
      )
        fail('场次尚未开始')
    }
    if (
      action === 'cancel' &&
      now() >= timestamp(session.date + 'T' + session.startTime)
    )
      fail('场次已开始，不能取消预约')
    return transition
  }
  return {
    async getSessions() {
      return sessions
        .map(present)
        .sort((a, b) =>
          (a.date + a.startTime).localeCompare(b.date + b.startTime),
        )
    },
    async getSession(id) {
      return present(getSession(id))
    },
    async saveSession(input, id, version) {
      validate(input)
      const clean = {
        ...clone(input),
        title: input.title.trim(),
        location: input.location.trim(),
      }
      if (id) {
        const session = getSession(id)
        if (session.version !== version) fail('场次已更新，请重新加载后修改')
        const list = bookings.filter((item) => item.sessionId === id)
        if (
          list.length &&
          ['date', 'startTime', 'endTime', 'location'].some(
            (key) =>
              clean[key as keyof SessionInput] !==
              session[key as keyof SessionInput],
          )
        )
          fail('已有预约，日期、时段和地点不可变更，请新建场次')
        if (clean.capacity < present(session).booked)
          fail('容量不能少于已占用名额')
        Object.assign(session, clean, { version: session.version + 1 })
        return present(session)
      }
      if (timestamp(clean.date + 'T' + clean.endTime) <= now())
        fail('不能新建已经结束的场次')
      const { items: inputItems, ...rest } = clean
      const session: AdminSession = {
        ...rest,
        ...(inputItems && inputItems.length ? { items: inputItems.map(row => ({ code: row.itemCode, name: row.itemCode, category: 'indoor' as const, venue: '', capacity: row.capacity, occupied: 0, remaining: row.capacity })) } : {}),
        id: 'session-' + ++sequence,
        version: 1,
        booked: 0,
        checkedIn: 0,
        entered: 0,
        completed: 0,
      }
      sessions.push(session)
      return present(session)
    },
    async setSessionState(id, state: SessionState, version) {
      const session = getSession(id)
      if (session.version !== version) fail('场次已更新，请刷新后重试')
      if (!['open', 'paused', 'closed'].includes(state)) fail('场次状态有误')
      session.state = state
      session.version++
      return present(session)
    },
    async getBookings(sessionId) {
      return clone(
        bookings.filter((item) => !sessionId || item.sessionId === sessionId),
      )
    },
    async getBookingPage(query) {
      if (
        !Number.isInteger(query.page) ||
        query.page < 1 ||
        !Number.isInteger(query.pageSize) ||
        query.pageSize < 1 ||
        query.pageSize > 50
      )
        fail('分页参数有误')
      const keyword = (query.search || '').trim()
      const itemCode = query.itemCode || 'all'
      if (
        itemCode !== 'all' &&
        itemCode !== wholeSessionProject &&
        !isBookingProjectCode(itemCode)
      )
        fail('项目筛选条件有误')
      const list = bookings.filter(
        (item) =>
          (!query.sessionId || item.sessionId === query.sessionId) &&
          (!keyword ||
            [item.student.name, item.student.studentNo, item.credential].some(
              (value) => value.includes(keyword),
            )) &&
          matchesAttendance(item.status, query.attendance || 'all', item.checkedInAt) &&
          (itemCode === 'all' ||
            (itemCode === wholeSessionProject
              ? !item.itemCode
              : item.itemCode === itemCode)),
      )
      const page = Math.min(
        query.page,
        Math.max(1, Math.ceil(list.length / query.pageSize)),
      )
      return {
        items: clone(
          list.slice((page - 1) * query.pageSize, page * query.pageSize),
        ),
        total: list.length,
        page,
        pageSize: query.pageSize,
      }
    },
    async findCredential(credential) {
      // 仅接受本服务签发的完整凭证，不从任意 URL 截取学号或编号。
      const value = bookings.find(
        (item) => item.credential === credential.trim(),
      )
      if (!value)
        throw new ServiceError('NOT_FOUND', '未找到该预约码，请核对凭证')
      return clone(value)
    },
    async changeBooking(id, action, version) {
      const booking = getBooking(id),
        transition = validateTransition(booking, action, version)
      if (action === 'checkin')
        booking.checkedInAt = new Date(now()).toISOString()
      booking.status = transition.to
      booking.version++
      return clone(booking)
    },
    async getStudents() {
      return clone(students)
    },
    async updateStudents(ids, patch) {
      if (
        !ids.length ||
        !patch.college.trim() ||
        !patch.className.trim() ||
        patch.college.length > 60 ||
        patch.className.length > 60
      )
        fail('请选择学生并填写学院、班级（各限60字）')
      if (ids.some((id) => !students.some((student) => student.id === id)))
        fail('部分学生已不存在，请刷新名单')
      for (const student of students.filter((item) => ids.includes(item.id))) {
        Object.assign(student, {
          college: patch.college.trim(),
          className: patch.className.trim(),
        })
        bookings
          .filter((item) => item.student.id === student.id)
          .forEach((item) => {
            item.student = clone(student)
          })
      }
      return clone(students)
    },
    async importStudents(csv) {
      if (csv.length > 1024 * 1024) fail('单次文件请控制在1 MB以内')
      const table = parseCsv(csv),
        header = ['学号', '姓名', '性别', '年级', '学院', '班级']
      if (
        table.length < 2 ||
        table.length > 501 ||
        table[0].join(',') !== header.join(',')
      )
        fail('请使用学生模板，单次导入1至500人')
      const seen = new Set(students.map((student) => student.studentNo))
      const incoming = table.slice(1).map((row, index): AdminStudent => {
        if (
          row.length !== 6 ||
          row.some((value) => !value || value.length > 60) ||
          !/^\d{4,24}$/.test(row[0]) ||
          !['男', '女'].includes(row[2]) ||
          !['1', '2', '3', '4'].includes(row[3])
        )
          fail('第' + (index + 2) + '行格式有误，请检查必填项、性别和大学年级')
        if (seen.has(row[0]))
          fail('第' + (index + 2) + '行学号重复或已在学生名单中')
        seen.add(row[0])
        return {
          id: 'student-' + row[0],
          studentNo: row[0],
          name: row[1],
          sex: row[2] === '男' ? 'male' : 'female',
          collegeYear: Number(row[3]) as AdminStudent['collegeYear'],
          college: row[4],
          className: row[5],
        }
      })
      students.push(...incoming)
      return incoming.length
    },
    async getResultBatches() {
      return clone(batches)
    },
    async setPublished(id, published, version) {
      const batch = getBatch(id)
      if (batch.version !== version) fail('成绩批次已更新，请刷新后重试')
      if (
        published &&
        (!batch.records.length ||
          batch.records.some((item) => !evaluateReport(item.report).complete))
      )
        fail('存在待核分或不完整成绩，请先核实后发布')
      batch.published = published
      batch.version++
      return clone(batch)
    },
    async previewImport(csv, meta) {
      if (csv.length > 1024 * 1024) fail('单次文件请控制在1 MB以内')
      if (
        !meta.name.trim() ||
        meta.name.length > 50 ||
        !/^\d{4}[—-]\d{4}$/.test(meta.academicYear) ||
        Number(meta.academicYear.slice(5)) !==
          Number(meta.academicYear.slice(0, 4)) + 1 ||
        !validDate(meta.date) ||
        meta.date > toDateKey(now())
      )
        fail('请填写批次名称、连续学年及不晚于今天的测试日期')
      const table = parseCsv(csv)
      if (table.length < 2 || table.length > 501)
        fail('文件应包含表头和1至500条成绩')
      if (table[0].join(',') !== csvHeaders.join(','))
        fail('表头与模板不一致，请按模板顺序填写')
      const seen = new Set<string>()
      const rows = table.slice(1).map((cells, index) => {
        const errors: string[] = [],
          studentNo = cells[0] || '',
          name = cells[1] || ''
        const student = students.find((item) => item.studentNo === studentNo)
        if (cells.length !== csvHeaders.length) errors.push('列数与模板不一致')
        if (!student) errors.push('学号未在学生名单中')
        else if (
          student.name !== name ||
          (student.sex === 'male' ? '男' : '女') !== cells[2]
        )
          errors.push('姓名或性别与学生档案不一致')
        if (!['1', '2', '3', '4'].includes(cells[3]))
          errors.push('测试时年级须为1至4')
        if (seen.has(studentNo)) errors.push('文件内学号重复')
        seen.add(studentNo)
        const values = cells
          .slice(4)
          .map((value) =>
            value.trim() === '' || !/^-?\d+(\.\d+)?$/.test(value)
              ? NaN
              : Number(value),
          )
        if (
          values.length !== 8 ||
          values.some(
            (value, i) =>
              !Number.isFinite(value) ||
              (i === 4
                ? false
                : i === 6
                  ? value < 0 || !Number.isInteger(value)
                  : value <= 0),
          ) ||
          !Number.isInteger(values[7])
        )
          errors.push('测量值格式有误，力量填整数次数，耐力跑填整数秒')
        let record: ResultRecord | null = null
        if (student && !errors.length) {
          record = sampleRecord(student)
          record.report.items.forEach((item, i) => {
            item.value = values[i]
          })
          Object.assign(record.report, {
            id: 'import-row-' + index,
            date: meta.date,
            batch: meta.name.trim(),
            academicYear: meta.academicYear.replace('-', '—'),
            collegeYear: Number(cells[3]) as AdminStudent['collegeYear'],
            updatedAt: toDateKey(now()),
          })
          const assessment = evaluateReport(record.report)
          record.report.totalScore = assessment.totalScore
          record.report.grade = assessment.grade
        }
        return { line: index + 2, studentNo, name, errors, record }
      })
      const preview: ImportPreview = {
        token: 'preview-' + ++sequence,
        rows,
        valid: rows.filter((row) => !row.errors.length).length,
        invalid: rows.filter((row) => row.errors.length).length,
      }
      // 有界缓存，避免反复预校验堆积；实际接口的预览任务和幂等由服务端承担。
      if (previews.size >= 20) previews.delete(previews.keys().next().value!)
      previews.set(preview.token, {
        preview: clone(preview),
        meta: clone(meta),
      })
      return clone(preview)
    },
    async confirmImport(token) {
      const task = previews.get(token)
      if (!task) fail('导入校验已失效，请重新选择文件')
      if (task.batchId) return clone(getBatch(task.batchId))
      if (task.preview.invalid || !task.preview.valid)
        fail('请修正全部错误后重新校验')
      const batch: ResultBatch = {
        id: 'batch-' + ++sequence,
        version: 1,
        name: task.meta.name.trim(),
        academicYear: task.meta.academicYear.replace('-', '—'),
        date: task.meta.date,
        published: false,
        records: task.preview.rows.map((row) => clone(row.record!)),
      }
      batch.records.forEach((record, i) => {
        record.report.id = batch.id + '-' + i
      })
      batches.unshift(batch)
      task.batchId = batch.id
      return clone(batch)
    },
  }
}
