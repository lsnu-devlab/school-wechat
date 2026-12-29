export const routes = {
  archives:'/pages/archives/archives',
  feedback:'/pages/feedback/feedback',
  messages: '/pages/messages/messages',
  home: '/pages/index/index',
  sessions: '/pages/sessions/sessions',
  projectSessions: '/pages/project-sessions/project-sessions',
  confirm: '/pages/booking-confirm/booking-confirm',
  bookings: '/pages/bookings/bookings',
  booking: '/pages/booking-detail/booking-detail',
  results: '/pages/results/results',
  result: '/pages/result-detail/result-detail',
  profile: '/pages/profile/profile',
  identity: '/pages/identity/identity',
  guide: '/pages/guide/guide',
  analysis: '/analysis/pages/analysis/analysis',
  advice: '/analysis/pages/advice/advice',
  exempt: '/pages/exempt-application/exempt-application',
}
const tabs: string[] = [routes.home, routes.sessions, routes.results, routes.profile]
// 每个 Tab 页拥有独立组件实例，显示时只同步该页的导航状态。
export function syncTabBar(page: { getTabBar?: () => WechatMiniprogram.Component.TrivialInstance }): void {
  const pages = getCurrentPages()
  const current = pages[pages.length - 1]
  const bar = page.getTabBar?.()
  if (current && bar) bar.setData({ value: '/' + current.route })
}
export function navigate(url: string): void {
  if (tabs.indexOf(url) >= 0) wx.switchTab({ url })
  else wx.navigateTo({ url })
}

