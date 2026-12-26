// 场次页「按项目预约」的展示模型：把后端的本人项目列表分组，并计算选中态。
// 纯函数，不直接调用服务，便于页面与测试共用。
import type { SlotItem, TestSlot } from '../models/fitness'

export interface SlotItemChip extends SlotItem {
  selected: boolean
}
export interface SlotItemGroup {
  key: string
  title: string
  venue: string
  selectLabel: string
  allSelected: boolean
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
  actionText: string
}

/** 苏稽按室内/室外分组，各自一个场地；海棠不区分场地，本人全部项目合并为一组。 */
export function slotGroups(slot: Pick<TestSlot, 'items' | 'campus'>, selected: string[]): SlotItemGroup[] {
  const items = slot.items || []
  if (!items.length) return []
  const chosen = new Set(selected)
  const make = (key: string, title: string, list: SlotItem[]): SlotItemGroup => {
    const chips = list.map(item => ({ ...item, selected: chosen.has(item.code) }))
    return {
      key, title, venue: list[0]?.venue || '',
      selectLabel: key === 'indoor' ? '全选室内' : key === 'outdoor' ? '全选室外' : '全选',
      allSelected: chips.length > 0 && chips.every(chip => chip.selected),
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
 * 由场次、当前选中与改约上下文生成视图。
 * - 普通模式：每个场次独立保存选择；改选另一个场次时清掉之前的选中。
 * - 改约模式：项目固定为原预约的项目，不能增减；目标场次必须开放全部原项目。
 */
export function buildSlotView(
  slot: TestSlot & { activeBookingId?: string },
  options: { selected: string[]; changeCodes: string[] | null; originalSlotId?: string },
): SlotProjectView {
  const items = slot.items || []
  const projectMode = items.length > 0
  const offered = new Set(items.map(item => item.code))
  const changeCodes = options.changeCodes
  let chosen: string[] = []
  let selectable = slot.status === 'open'
  let legacyBlocked = false
  let existingBookingId = ''
  if (projectMode) {
    if (changeCodes) {
      chosen = changeCodes.filter(code => offered.has(code))
      if (chosen.length !== changeCodes.length) { chosen = []; selectable = false }
      if (options.originalSlotId && slot.id === options.originalSlotId) selectable = false
    } else {
      chosen = options.selected.filter(code => offered.has(code))
      // 本人已在此时段有有效预约：不能再约第二次，入口改为查看预约。
      existingBookingId = slot.activeBookingId || ''
      if (existingBookingId) selectable = false
    }
  } else if (changeCodes && changeCodes.length) {
    // 原预约是项目预约时，未配置项目的旧整场场次不适用改约。
    legacyBlocked = true
    selectable = false
  }
  return {
    projectMode,
    groups: projectMode ? slotGroups(slot, chosen) : [],
    chosen,
    selectedCount: chosen.length,
    selectable,
    legacyBlocked,
    existingBookingId,
    actionText: existingBookingId ? '查看预约' : changeCodes ? '改到此场次' : slot.backfill ? '确认补位' : '去确认',
  }
}
