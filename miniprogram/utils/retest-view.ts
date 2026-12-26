import type { FitnessReport, RetestEligibility, RetestStatus } from '../models/fitness'
import { routes } from './navigation'

/**
 * 补考入口在页面上的最终样子。
 *
 * 这个文件是「翻译层」：只把后端下发的 status 翻译成文案、样式和跳转地址。
 * 它不判断谁有没有资格——规则在后端（issue #52），后端给什么就显示什么。
 * 后端字段以后改名/加字段，只改这个文件，不碰页面。
 */
export interface RetestEntry {
  /** 是否显示整张卡片。closed 和没有 retest 字段时不显示 */
  visible: boolean
  status: RetestStatus | ''
  /** 按钮或灰色状态文字 */
  label: string
  /** 后端写好的原因说明，原文展示 */
  reason: string
  /** 「已用 1/2 次」这种次数说明 */
  attemptsText: string
  /** 可点击时的跳转地址；不可点击时为空 */
  url: string
  /** primary = 高亮按钮，default = 灰色说明 */
  tone: 'primary' | 'default'
  /** eligible 时为真：sessions 是 tab 页不能带 query，跳转前要先写 globalData */
  retest: boolean
}

const labels: Record<RetestStatus, string> = {
  eligible: '补考预约',
  pending: '查看补测预约',
  ineligible: '暂无补测资格',
  no_session: '暂无补测场次',
  closed: '',
}

function hidden(): RetestEntry {
  return { visible: false, status: '', label: '', reason: '', attemptsText: '', url: '', tone: 'default', retest: false }
}

export function getRetestEntry(report: FitnessReport | null | undefined): RetestEntry {
  const retest: RetestEligibility | undefined = report?.retest
  if (!retest || retest.status === 'closed') return hidden()
  // 未知状态兜底：后端未来新增、当前版本还不认识的状态按隐藏处理，不显示空白卡片也不可点击。
  if (!Object.prototype.hasOwnProperty.call(labels, retest.status)) return hidden()

  const status = retest.status
  let url = ''
  if (status === 'eligible') {
    url = routes.sessions
  } else if (status === 'pending') {
    url = retest.pendingBookingId
      ? routes.booking + '?id=' + encodeURIComponent(retest.pendingBookingId)
      : routes.bookings
  }

  const actionable = status === 'eligible' || status === 'pending'
  // 次数不是资格规则本身：后端未确认/未下发时不显示，避免前端编造“最多几次”。
  const attemptsText = typeof retest.attemptsUsed === 'number' && typeof retest.attemptsLimit === 'number' && retest.attemptsLimit > 0
    ? '已用 ' + retest.attemptsUsed + ' / ' + retest.attemptsLimit + ' 次'
    : ''

  return {
    visible: true,
    status,
    label: labels[status],
    reason: retest.reasonText || '',
    attemptsText,
    url,
    tone: actionable ? 'primary' : 'default',
    retest: status === 'eligible',
  }
}
