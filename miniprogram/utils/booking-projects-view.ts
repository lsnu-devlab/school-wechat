// 预约项目视图模型：场次列表（摘要/状态）与二级选项目页（分组/勾选/禁用）共用。
// 纯函数，不直接调用服务，便于页面与测试共用。
import type { ActiveBookingBrief, SlotItem, TestSlot } from '../models/fitness'

// 小程序运行时代码不跨出 miniprogramRoot（见 tests/miniprogram-runtime.cjs），
// 这里保留一份与 shared/booking-projects 同口径的项目名兜底，仅用于目标场次缺少原项目时的提示。
const fallbackProjectNames: Record<string, string> = {
  height: '身高', weight: '体重', vital: '肺活量', sprint: '50米跑', reach: '坐位体前屈',
  jump: '立定跳远', pullup: '引体向上', situp: '仰卧起坐', run800: '800米跑', run1000: '1000米跑',
}
const overlaps = (aStart: number, aEnd: number, bStart: number, bEnd: number) => aStart < bEnd && bStart < aEnd

export interface SlotItemChip extends SlotItem {
  selected: boolean
  /** 名额已满或本轮已预约：不可点选（二级页置灰并说明原因）。 */
  disabled: boolean
  alreadyBooked: boolean
  full: boolean
}
export interface SlotItemGroup {
  key: string
  title: string
  venue: string
  selectLabel: string
  allSelected: boolean
  selectableCount: number
  items: SlotItemChip[]
}
export interface SlotProjectView {
  projectMode: boolean
  groups: SlotItemGroup[]
  chosen: string[]
  selectedCount: number
  selectable: boolean
  legacyBlocked: boolean
  existingBookingId: string
  /** 场次列表项目场次按钮文案：预约 / 补位 / 查看预约 / 改到此场次 / 不适用 / 状态。 */
  actionText: string
  /** 二级选项目页提交按钮文案。 */
  confirmText: string
  originalSlot: boolean
  /** 不可预约/不可改约的原因；可正常操作时为空。 */
  blockedReason: string
  missingCodes: string[]
  missingNames: string[]
  fullCodes: string[]
  alreadyBookedCodes: string[]
  /** 本轮还可选（未满且未预约）的项目数。 */
  availableCount: number
  /** 当前可点选的项目数（改约固定项目时为 0）。 */
  selectableCount: number
  /** 与已预约时段重叠的场次时间（如 09:00—10:00），用于提示。 */
  conflictTimes: string[]
}
export interface SlotViewOptions {
  selected?: string[]
  changeCodes?: string[] | null
  originalSlotId?: string
  /** 本轮普通预约已占用的项目编码；改约固定项目时不传入。 */
  bookedCodes?: string[]
  /** 本轮有效预约摘要；用于时间重叠提示与禁用。 */
  activeBookings?: ActiveBookingBrief[]
  /** 改约原预约 id（计算时间重叠时排除自己）；也用于普通模式排除同一预约。 */
  excludeBookingId?: string
  retest?: boolean
  /** 是否处于改约上下文（即使原预约是旧整场、changeCodes 为空，也需阻止改到项目场次）。 */
  changing?: boolean
}

export const chipStateText = (chip: Pick<SlotItemChip, 'alreadyBooked' | 'full' | 'remaining'>): string =>
  chip.alreadyBooked ? '已预约' : chip.full ? '已约满' : `余 ${chip.remaining}`

/** 本轮普通（非补测）项目预约已占用的项目编码；按轮次区分，避免不同轮次互相禁用。 */
export function bookedCodesForRound(activeBookings: ActiveBookingBrief[] | undefined, roundId: string, excludeBookingId = ''): string[] {
  const codes = new Set<string>()
  for (const booking of activeBookings || []) {
    if (booking.retest || booking.roundId !== roundId || booking.id === excludeBookingId) continue
    for (const item of booking.items) codes.add(item.code)
  }
  return [...codes]
}

/** 与目标场次时间重叠的本人有效预约（同一场次不算，单独由 activeBookingId 处理）。 */
export function overlappingBookings(
  activeBookings: ActiveBookingBrief[] | undefined,
  slot: Pick<TestSlot, 'id' | 'roundId' | 'startAt' | 'endAt'>,
  options: { retest?: boolean; excludeBookingId?: string } = {},
): ActiveBookingBrief[] {
  const start = Date.parse(slot.startAt), end = Date.parse(slot.endAt)
  if (!Number.isFinite(start) || !Number.isFinite(end)) return []
  return (activeBookings || []).filter(booking =>
    !!booking.retest === !!options.retest && booking.roundId === slot.roundId &&
    booking.slotId !== slot.id && booking.id !== (options.excludeBookingId || '') &&
    overlaps(start, end, Date.parse(booking.startAt), Date.parse(booking.endAt)))
}

/** 苏稽按室内/室外分组，各自一个场地；海棠不区分场地，本人全部项目合并为一组。 */
export function slotGroups(
  slot: Pick<TestSlot, 'items' | 'campus'>,
  selected: string[],
  options: { bookedCodes?: string[]; disabledAll?: boolean } = {},
): SlotItemGroup[] {
  const items = slot.items || []
  if (!items.length) return []
  const chosen = new Set(selected), booked = new Set(options.bookedCodes || [])
  const make = (key: string, title: string, list: SlotItem[]): SlotItemGroup => {
    const chips: SlotItemChip[] = list.map(item => {
      const full = item.remaining <= 0, alreadyBooked = booked.has(item.code)
      return { ...item, selected: chosen.has(item.code), alreadyBooked, full, disabled: !!options.disabledAll || full || alreadyBooked }
    })
    const selectable = chips.filter(chip => !chip.disabled)
    return {
      key, title, venue: list[0]?.venue || '',
      selectLabel: key === 'indoor' ? '全选室内' : key === 'outdoor' ? '全选室外' : '全选',
      allSelected: selectable.length > 0 && selectable.every(chip => chip.selected),
      selectableCount: selectable.length,
      items: chips,
    }
  }
  if (slot.campus === '苏稽校区') {
    const indoor = items.filter(item => item.category === 'indoor')
    const outdoor = items.filter(item => item.category === 'outdoor')
    const groups: SlotItemGroup[] = []
    if (indoor.length) groups.push(make('indoor', '室内', indoor))
    if (outdoor.length) groups.push(make('outdoor', '室外', outdoor))
    // 理论上不会出现未知类别；有的话仍展示出来，不能吞掉项目。
    const known = new Set([...indoor, ...outdoor].map(item => item.code))
    const rest = items.filter(item => !known.has(item.code))
    if (rest.length) groups.push(make('all', '其他项目', rest))
    return groups
  }
  return [make('all', '全部项目', items)]
}

/**
 * 由场次、选中态与上下文生成视图。
 * - 普通模式：可选项目 = 未满且本轮未预约；已满/已预约的项目 disabled，全选只选可选项目。
 * - 改约模式：项目固定为原预约项目，不能增减；目标场次必须开放全部原项目且有余量。
 * - 时间重叠：与本人其他有效预约时间重叠的场次不可预约/不可改约，并给出重叠时段。
 * - 旧整场场次沿用原行为（项目场次改约不能改到旧整场场次）。
 */
export function buildSlotView(
  slot: TestSlot & { activeBookingId?: string },
  options: SlotViewOptions = {},
): SlotProjectView {
  const items = slot.items || []
  const projectMode = items.length > 0
  const offered = new Set(items.map(item => item.code))
  const selected = options.selected || []
  const changeCodes = options.changeCodes || null
  const originalSlot = !!(options.originalSlotId && slot.id === options.originalSlotId)
  let chosen: string[] = []
  let legacyBlocked = false
  let existingBookingId = ''
  let blockedReason = ''
  const missingCodes: string[] = [], fullCodes: string[] = [], alreadyBookedCodes: string[] = []
  let conflictTimes: string[] = [], availableCount = 0, selectableCount = 0

  if (projectMode) {
    const conflicts = overlappingBookings(options.activeBookings, slot, { retest: options.retest, excludeBookingId: options.excludeBookingId })
    const nameOf = (code: string) => items.find(item => item.code === code)?.name || fallbackProjectNames[code] || code
    conflictTimes = conflicts.map(booking => booking.time)
    if (options.changing && !changeCodes) {
      // 旧整场原预约不能改到按项目预约的场次（需先取消再重新按项目预约）。
      return {
        projectMode, groups: slotGroups(slot, selected), chosen: [], selectedCount: 0, selectable: false, legacyBlocked: true,
        existingBookingId: '', actionText: '不适用', confirmText: '去确认', originalSlot, blockedReason: '整场预约不支持改到项目场次，请取消后重新预约',
        missingCodes, missingNames: [], fullCodes: [], alreadyBookedCodes: [], availableCount: 0, selectableCount: 0, conflictTimes,
      }
    }
    if (changeCodes) {
      chosen = changeCodes.filter(code => offered.has(code))
      for (const code of changeCodes) if (!offered.has(code)) missingCodes.push(code)
      for (const code of chosen) if ((items.find(item => item.code === code)?.remaining ?? 0) <= 0) fullCodes.push(code)
      const groups = slotGroups(slot, chosen)
      selectableCount = groups.reduce((sum, group) => sum + group.selectableCount, 0)
      availableCount = chosen.length
      if (originalSlot) blockedReason = '当前预约所在场次'
      else if (missingCodes.length) blockedReason = `目标场次未开放：${missingCodes.map(nameOf).join('、')}`
      else if (fullCodes.length) blockedReason = `目标场次名额不足：${fullCodes.map(nameOf).join('、')}`
      else if (conflictTimes.length) blockedReason = `该时段与已预约的 ${conflictTimes.join('、')} 时间重叠`
      else if (slot.status !== 'open') blockedReason = slot.statusText
      const selectable = slot.status === 'open' && !originalSlot && !missingCodes.length && !fullCodes.length && !conflictTimes.length
      return {
        projectMode, groups, chosen, selectedCount: chosen.length, selectable, legacyBlocked: false,
        existingBookingId: '', actionText: selectable ? '改到此场次' : '不适用', confirmText: '确认改约',
        originalSlot, blockedReason, missingCodes, missingNames: missingCodes.map(nameOf),
        fullCodes, alreadyBookedCodes: [], availableCount, selectableCount, conflictTimes,
      }
    }
    existingBookingId = slot.activeBookingId || ''
    const booked = new Set(options.bookedCodes || [])
    alreadyBookedCodes.push(...items.filter(item => booked.has(item.code)).map(item => item.code))
    availableCount = items.filter(item => item.remaining > 0 && !booked.has(item.code)).length
    const enabled = (code: string) => {
      const item = items.find(row => row.code === code)
      return !!item && item.remaining > 0 && !booked.has(code)
    }
    chosen = selected.filter(code => offered.has(code) && enabled(code))
    const groups = slotGroups(slot, chosen, { bookedCodes: options.bookedCodes || [], disabledAll: slot.status !== 'open' })
    selectableCount = groups.reduce((sum, group) => sum + group.selectableCount, 0)
    if (existingBookingId) blockedReason = ''
    else if (conflictTimes.length) blockedReason = `该时段与已预约的 ${conflictTimes.join('、')} 时间重叠`
    else if (slot.status !== 'open') blockedReason = slot.statusText
    else if (availableCount === 0) blockedReason = '本轮可约项目均已预约或已约满'
    const selectable = slot.status === 'open' && !existingBookingId && !conflictTimes.length && availableCount > 0
    return {
      projectMode, groups, chosen, selectedCount: chosen.length, selectable, legacyBlocked: false,
      existingBookingId, actionText: existingBookingId ? '查看预约' : selectable ? (slot.backfill ? '补位' : '预约') : (slot.status !== 'open' ? slot.statusText : '暂无可约'),
      confirmText: existingBookingId ? '查看预约' : slot.backfill ? '确认补位' : '去确认',
      originalSlot, blockedReason, missingCodes, missingNames: [], fullCodes,
      alreadyBookedCodes, availableCount, selectableCount, conflictTimes,
    }
  }

  // 旧整场场次：保留原有整场预约流程；项目场次改约不适用旧整场。
  legacyBlocked = !!(changeCodes && changeCodes.length)
  const selectable = slot.status === 'open' && !legacyBlocked && !originalSlot
  if (legacyBlocked) blockedReason = '目标场次未按项目预约，不支持改约'
  return {
    projectMode: false, groups: [], chosen: [], selectedCount: 0, selectable, legacyBlocked,
    existingBookingId: slot.activeBookingId || '', actionText: slot.status === 'open' ? (legacyBlocked ? '不适用' : '选此时段') : slot.statusText,
    confirmText: '去确认', originalSlot, blockedReason, missingCodes: [], missingNames: [], fullCodes: [],
    alreadyBookedCodes: [], availableCount: slot.remaining, selectableCount: 0, conflictTimes: [],
  }
}
