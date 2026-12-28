import type { BookingRecord, MutationResult, SessionRecord, StudentActor } from '../../shared/booking'
import { checkInDeadline, studentCancellationLimit } from '../../shared/booking'
import { bookingProjectName, findBookingProject, projectAppliesTo } from '../../shared/booking-projects'
import type { AppointmentCommand } from '../../shared/contracts'
import type { BookingStore, BookingTransaction, Issuer, SessionItemUsage } from './ports'
import { BusinessError } from './errors'
import { parseAppointmentCommand } from './validation'

async function session(tx: BookingTransaction, id: string): Promise<SessionRecord> {
  const row = await tx.getSession(id)
  if (!row) throw new BusinessError('NOT_FOUND', '场次不存在')
  return row
}
function windowOpen(target: SessionRecord, now: number) {
  if (target.state !== 'open') throw new BusinessError('SESSION_UNAVAILABLE', '场次暂不可预约')
  if(target.bookingOpenAt!==undefined&&now<target.bookingOpenAt)throw new BusinessError('SESSION_UNAVAILABLE','预约尚未开放')
}
/** 旧整场场次的名额判定（未配置项目名额的场次保持原有行为）。 */
async function available(tx: BookingTransaction, target: SessionRecord, now: number) {
  windowOpen(target, now)
  if (now >= target.bookingDeadline) {
    if (now >= target.endAt || await tx.backfillRemaining(target.id) <= 0)
      throw new BusinessError('BOOKING_DEADLINE_PASSED', '预约已截止或补位名额已满')
    return now
  }
  if (await tx.countOccupied(target.id) >= target.capacity) throw new BusinessError('SESSION_FULL', '场次已约满')
  return undefined
}
function itemFull(codes: string[]): BusinessError {
  const names = codes.map(bookingProjectName)
  return new BusinessError('ITEM_FULL', `以下项目名额已满：${names.join('、')}，请预约下一场`, { itemCodes: codes, itemNames: names })
}
/**
 * 项目场次的名额判定：逐项检查剩余名额。
 * 任一选中项目已满时整单失败（ITEM_FULL 带满额项目名称列表），不产生部分预约；
 * 常规截止后只接受截止后腾出的补位名额。
 */
function projectAvailable(target: SessionRecord, now: number, codes: string[], usage: SessionItemUsage[]): number | undefined {
  windowOpen(target, now)
  const byCode = new Map(usage.map(item => [item.itemCode, item]))
  if (now >= target.bookingDeadline) {
    const noSeat = codes.filter(code => (byCode.get(code)?.backfillRemaining ?? 0) <= 0)
    if (now >= target.endAt || noSeat.length)
      throw new BusinessError('BOOKING_DEADLINE_PASSED', '预约已截止或所选项目补位名额已满，请预约下一场')
    return now
  }
  const full = codes.filter(code => (byCode.get(code)?.remaining ?? 0) <= 0)
  if (full.length) throw itemFull(full)
  return undefined
}
async function assertNoTimeConflict(tx: BookingTransaction, actor: StudentActor, target: SessionRecord, excludeId?: string) {
  const bookingId = await tx.overlappingBooking(actor.studentId,target,excludeId)
  if(bookingId) throw new BusinessError('DUPLICATE_BOOKING','这个时段与已有预约重叠，请查看原预约或选择其他时间',{bookingId})
}

function own(booking: BookingRecord | null, actor: StudentActor): BookingRecord {
  // 不向其他学生暴露该预约是否存在。
  if (!booking || booking.studentId !== actor.studentId) throw new BusinessError('NOT_FOUND', '预约不存在')
  return booking
}
const itemNames = (codes: string[]) => codes.map(bookingProjectName).join('、')

export function createAppointmentCore(store: BookingStore, issuer: Issuer) {
  return {
    async execute(actor: StudentActor, value: AppointmentCommand): Promise<MutationResult> {
      if (!actor.accountId) throw new BusinessError('UNAUTHENTICATED', '请先登录')
      if (!actor.studentId) throw new BusinessError('STUDENT_NOT_BOUND', '请先关联学生身份')
      const command = parseAppointmentCommand(value)
      const { action, input } = command
      const key = JSON.stringify([actor.accountId, action, input.requestId])
      const fingerprint = JSON.stringify([
        actor.studentId, action,
        'bookingId' in input ? input.bookingId : null,
        'slotId' in input ? input.slotId : null,
        'expectedVersion' in input ? input.expectedVersion : null,
        'itemCodes' in input ? input.itemCodes : null,
        'retestReportId' in input ? input.retestReportId : null,
      ])
      return store.transaction(async tx => {
        await tx.lockRequest(actor.accountId, action, input.requestId)
        const previous = await tx.getRequest(key)
        if (previous) {
          if (previous.fingerprint !== fingerprint) throw new BusinessError('IDEMPOTENCY_CONFLICT', '请求标识已用于其他内容')
          return previous.result
        }
        await tx.lockStudent(actor.studentId)
        let booking: BookingRecord
        let credential: string | null = null
        let fromSessionId: string | null = null
        let eventAction: 'create' | 'cancel' | 'reschedule' | 'withdraw'
        let now: number
        if (command.action === 'createBooking') {
          const targetId = command.input.slotId
          const initial = await session(tx, targetId)
          const retestReportId = command.input.retestReportId
          // 补考只在专门的补测场次开放；补测场次也必须从成绩页补考入口带原成绩来预约（其他时段不开放补考选项）。
          if (initial.isRetest && !retestReportId) throw new BusinessError('INVALID_ARGUMENT', '补考仅限补测场次，请从成绩页的补考入口预约')
          if (!initial.isRetest && retestReportId) throw new BusinessError('INVALID_ARGUMENT', '该场次不是补测场次，不能按补考预约')
          const preActive = await tx.findActiveBookings(actor.studentId, initial.roundId)
          await tx.lockSessions([...new Set([targetId, ...preActive.map(b => b.sessionId)])].sort())
          for (const b of preActive) if (b.status === 'reserved') await tx.expireBooking(b.id)
          const target = await session(tx, targetId)
          await tx.assertEligible(actor.studentId, target.id)
          now = await tx.now()
          if (await tx.hasApprovedExemption(actor.studentId, target.roundId)) throw new BusinessError('EXEMPT_STATE_CONFLICT', '本轮已通过免测，无需预约')
          const active = await tx.findActiveBookings(actor.studentId, target.roundId)
          const usage = await tx.getSessionItemUsage(target.id)
          const projectMode = usage.length > 0
          let backfillAt: number | undefined
          if (target.isRetest) {
            // 补测预约：挂原成绩轮次，不限次数、不按成绩卡资格；可与原预约共存（同一时段仍唯一），沿用项目名额规则。
            const report = retestReportId ? await tx.getRetestReport(actor.studentId, retestReportId) : null
            if (!report || !report.roundId) throw new BusinessError('INVALID_ARGUMENT', '原成绩不存在或尚未发布，请返回成绩页刷新后重试')
            if (report.source === 'exempt') throw new BusinessError('EXEMPT_STATE_CONFLICT', '免测成绩不参加补考')
            if (target.roundId !== report.roundId) throw new BusinessError('SESSION_UNAVAILABLE', '该场次不属于原成绩所在轮次，请选择本轮补测场次')
            if (!projectMode) throw new BusinessError('SESSION_UNAVAILABLE', '补测场次按项目预约，请稍后重试')
            const codes = command.input.itemCodes
            if (!codes || !codes.length) throw new BusinessError('INVALID_ARGUMENT', '请选择预约项目')
            const sameSlot=active.find(b=>b.sessionId===target.id)
            if(sameSlot)throw new BusinessError('DUPLICATE_BOOKING','该时段已有有效预约，请查看原预约',{bookingId:sameSlot.id})
            const sex = await tx.studentSex(actor.studentId)
            if (sex !== 'male' && sex !== 'female') throw new BusinessError('INVALID_ARGUMENT', '学生档案缺少性别信息，请联系管理员')
            const offered = new Set(usage.map(item => item.itemCode))
            for (const code of codes) {
              if (!findBookingProject(code)) throw new BusinessError('INVALID_ARGUMENT', '未知的预约项目')
              if (!projectAppliesTo(code, sex)) throw new BusinessError('INVALID_ARGUMENT', '所选项目不面向你的性别开放')
              if (!offered.has(code)) throw new BusinessError('INVALID_ARGUMENT', '该场次未开放所选项目')
            }
            const bookedCodes = new Map<string,string>()
            for(const b of active) {
              if(!b.retestReportId || (await session(tx,b.sessionId)).endAt<=now)continue
              for(const code of await tx.getBookingItemCodes(b.id))bookedCodes.set(code,b.id)
            }
            const conflicts = codes.filter(code=>bookedCodes.has(code))
            if(conflicts.length)throw new BusinessError('DUPLICATE_BOOKING',`本轮已预约补测：${itemNames(conflicts)}。请查看或取消原预约。`,{bookingId:bookedCodes.get(conflicts[0])})
            backfillAt = projectAvailable(target, now, codes, usage)
          } else if (!projectMode) {
            // 旧整场场次：沿用「每轮一条有效预约」。补测预约（#76）与普通预约可共存，不计入这里的重复判断。
            if (command.input.itemCodes !== undefined) throw new BusinessError('INVALID_ARGUMENT', '该场次不按项目预约，请重新选择')
            const normalActive = active.filter(b => !b.retestReportId)
            if (normalActive.length) throw new BusinessError('DUPLICATE_BOOKING','本轮已有预约，请先改约或取消。',{bookingId:normalActive[0].id})
            backfillAt = await available(tx, target, now)
          } else {
            const codes = command.input.itemCodes
            if (!codes || !codes.length) throw new BusinessError('INVALID_ARGUMENT', '请选择预约项目')
            // 补测预约与普通预约可共存：普通预约的同轮同项目/旧整场互斥只看普通预约。
            const normalActive = active.filter(b => !b.retestReportId)
            const bookedCodes = new Map<string,string>()
            let legacyBookingId = ''
            for (const b of normalActive) {
              const owned = await tx.getBookingItemCodes(b.id)
              if (!owned.length) legacyBookingId ||= b.id
              for (const code of owned) bookedCodes.set(code,b.id)
            }
            if(legacyBookingId)throw new BusinessError('DUPLICATE_BOOKING','本轮已有整场预约，请先改约或取消。',{bookingId:legacyBookingId})
            const sameSlot=normalActive.find(b=>b.sessionId===target.id)
            if(sameSlot)throw new BusinessError('DUPLICATE_BOOKING','该时段已有有效预约，请查看原预约。',{bookingId:sameSlot.id})
            const sex = await tx.studentSex(actor.studentId)
            if (sex !== 'male' && sex !== 'female') throw new BusinessError('INVALID_ARGUMENT', '学生档案缺少性别信息，请联系管理员')
            const offered = new Set(usage.map(item => item.itemCode))
            for (const code of codes) {
              if (!findBookingProject(code)) throw new BusinessError('INVALID_ARGUMENT', '未知的预约项目')
              if (!projectAppliesTo(code, sex)) throw new BusinessError('INVALID_ARGUMENT', '所选项目不面向你的性别开放')
              if (!offered.has(code)) throw new BusinessError('INVALID_ARGUMENT', '该场次未开放所选项目')
            }
            const conflicts = codes.filter(code => bookedCodes.has(code))
            if(conflicts.length)throw new BusinessError('DUPLICATE_BOOKING',`本轮已预约：${itemNames(conflicts)}。请先改约或取消。`,{bookingId:bookedCodes.get(conflicts[0])})
            backfillAt = projectAvailable(target, now, codes, usage)
          }
          await assertNoTimeConflict(tx,actor,target)
          const issued = issuer.credential()
          credential = issued.value
          booking = {
            id: issuer.id(), studentId: actor.studentId, roundId: target.roundId,
            sessionId: target.id, status: 'reserved', credentialHash: issued.hash,
            version: 1, createdAt: now, updatedAt: now,
            ...(backfillAt !== undefined ? { backfillAt } : {}),
            ...(target.isRetest && retestReportId ? { retestReportId } : {}),
            ...(issued.encrypted ? { credentialCiphertext: issued.encrypted } : {}),
          }
          await tx.insertBooking(booking)
          if (projectMode) await tx.insertBookingItems(booking.id, command.input.itemCodes as string[])
          eventAction = 'create'
        } else {
          const initial = own(await tx.getBooking(command.input.bookingId), actor)
          const targetId = command.action === 'rescheduleBooking' ? command.input.slotId : initial.sessionId
          await tx.lockSessions([...new Set([initial.sessionId, targetId])].sort())
          booking = own(await tx.getBooking(initial.id, true), actor)
          if (booking.sessionId !== initial.sessionId) throw new BusinessError('VERSION_CONFLICT', '预约已变更，请刷新')
          const expected = command.input.expectedVersion
          if (expected !== undefined && booking.version !== expected) throw new BusinessError('VERSION_CONFLICT', '预约已变更，请刷新')
          if (booking.status !== 'reserved') throw new BusinessError('BOOKING_STATE_CONFLICT', '当前预约状态不支持此操作')
          const original = await session(tx, booking.sessionId)
          now = await tx.now()
          if (now >= checkInDeadline(original.startAt, original.endAt, booking.backfillAt))
            throw new BusinessError('BOOKING_STATE_CONFLICT', '预约已超时取消，请重新预约')
          const priorVersion = booking.version
          fromSessionId = original.id
          if (command.action === 'abandonBooking') {
            if (now < original.startAt) throw new BusinessError('BOOKING_STATE_CONFLICT', '场次开始后才可放弃')
            booking = { ...booking, status: 'withdrawn' }
            eventAction = 'withdraw'
          } else {
            if (now >= original.cancelUntil) throw new BusinessError('CANCEL_DEADLINE_PASSED', '取消或改约时间已截止')
            if (command.action === 'cancelBooking') {
              if (await tx.countStudentCancellations(actor.studentId, booking.roundId) >= studentCancellationLimit)
                throw new BusinessError('CANCEL_LIMIT_REACHED', '本轮自主取消预约次数已用完')
              booking = { ...booking, status: 'cancelled', cancelReason: 'student' }
              eventAction = 'cancel'
            } else {
              const target = await session(tx, targetId)
              await tx.assertEligible(actor.studentId, target.id)
              // 补测预约不支持改约（补测只从成绩页补考入口按原成绩预约）；普通预约也不能改到补测场次。
              if (booking.retestReportId) throw new BusinessError('BOOKING_STATE_CONFLICT', '补测预约不支持改约，请取消后重新预约')
              if (target.bookingWindowId!==original.bookingWindowId)
                throw new BusinessError('SESSION_UNAVAILABLE','请在原一级场次内改约')
              if (target.isRetest) throw new BusinessError('SESSION_UNAVAILABLE', '补测场次仅从成绩页补考入口预约')
              if (target.id === original.id || target.roundId !== booking.roundId) throw new BusinessError('SESSION_UNAVAILABLE', '请选择本轮其他场次')
              if (await tx.hasApprovedExemption(actor.studentId, target.roundId)) throw new BusinessError('EXEMPT_STATE_CONFLICT', '本轮已通过免测，无需预约')
              const itemCodes = await tx.getBookingItemCodes(booking.id)
              const usage = await tx.getSessionItemUsage(target.id)
              const projectMode = usage.length > 0
              let backfillAt: number | undefined
              if (itemCodes.length) {
                // 改约保持原项目集合不变，目标场次必须开放这些项目且都有名额；失败保留原预约。
                if (!projectMode) throw new BusinessError('SESSION_UNAVAILABLE', '请选择支持项目预约的场次')
                const offered = new Set(usage.map(item => item.itemCode))
                const missing = itemCodes.filter(code => !offered.has(code))
                if (missing.length) throw new BusinessError('SESSION_UNAVAILABLE', `目标场次未开放：${itemNames(missing)}，请选择其他场次`)
                const others = (await tx.findActiveBookings(actor.studentId, target.roundId)).filter(b => b.id !== booking.id)
                const sameSlot=others.find(b=>b.sessionId===target.id)
                if(sameSlot)throw new BusinessError('DUPLICATE_BOOKING','该时段已有其他预约，请选择其他场次。',{bookingId:sameSlot.id})
                backfillAt = projectAvailable(target, now, itemCodes, usage)
              } else {
                if (projectMode) throw new BusinessError('SESSION_UNAVAILABLE', '请选择整场预约的场次')
                backfillAt = await available(tx, target, now)
              }
              await assertNoTimeConflict(tx,actor,target,booking.id)
              const issued = issuer.credential()
              credential = issued.value
              booking = { ...booking, sessionId: target.id, credentialHash: issued.hash, backfillAt }
              if (issued.encrypted) booking.credentialCiphertext = issued.encrypted
              eventAction = 'reschedule'
            }
          }
          booking = { ...booking, version: priorVersion + 1, updatedAt: now }
          await tx.updateBooking(booking, priorVersion)
        }
        await tx.appendEvent({
          id: issuer.id(), bookingId: booking.id, actorId: actor.accountId,
          action: eventAction, fromSessionId, toSessionId: booking.sessionId, occurredAt: now,
        })
        const result = { booking, credential }
        await tx.putRequest(key, { fingerprint, result })
        return result
      })
    },
  }
}
