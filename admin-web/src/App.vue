<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  ChartBarIcon,
  LogoutIcon,
  MenuFoldIcon,
  MenuUnfoldIcon,
  FullscreenIcon,
  SettingIcon,
  MoonIcon,
  SunnyIcon,
} from 'tdesign-icons-vue-next'
import { Submenu as TSubmenu, MessagePlugin } from 'tdesign-vue-next'
import {Badge as TBadge} from 'tdesign-vue-next'
import {campusFilter,campusOptions,setCampus} from './composables/campus-filter'
import {refreshInbox,unreadFeedback,unreadNotices} from './services/inbox-indicators'
import RefreshButton from './components/RefreshButton.vue'
import {pendingResourceRequests} from './composables/resource'
import Login from './views/Login.vue'
import { restoreSession, logout as serverLogout, access } from './services/auth'
import SystemOverview from './views/SystemOverview.vue'
import CollegeOverview from './views/CollegeOverview.vue'
import WorkspaceTabs from './layout/WorkspaceTabs.vue'
import AppearanceSettings from './layout/AppearanceSettings.vue'
import { pages, isPageId, canOpenPage } from './workspace/pages'
import type { PageId } from './workspace/pages'
import { useWorkTabs } from './composables/work-tabs'
import { useAppearance } from './composables/appearance'
import { provideLeaveProtection } from './composables/leave-protection'
const registry = provideLeaveProtection()
const {
  preferences,
  dark,
  toggleTheme,
  reset: resetAppearance,
} = useAppearance()
const { opened, tabs, cacheNames, refreshing, open, close, refresh, reset } =
  useWorkTabs()
const settings = ref(false),
  leaveDialog = ref(false),
  affected = ref<PageId[]>([])
const dirtyIds = computed(() =>
  [...registry]
    .filter(([, state]) => state.dirty || state.busy)
    .map(([id]) => id as PageId),
)
const busy = computed(() => affected.value.some((id) => registry.get(id)?.busy))
function changeCampus(value: unknown) { setCampus(value) }
let pending: (() => void) | null = null
function protect(ids: PageId[], action: () => void) {
  if (ids.some((id) => dirtyIds.value.includes(id))) {
    affected.value = ids
    pending = action
    leaveDialog.value = true
  } else action()
}
function stay() {
  leaveDialog.value = false
  pending = null
}
function discard() {
  if (busy.value) return
  const action = pending
  stay()
  action?.()
}
function beforeUnload(event: BeforeUnloadEvent) {
  if (dirtyIds.value.length) {
    event.preventDefault()
    event.returnValue = ''
  }
}
const entered = ref(false),
  page = ref('overview')
let entryVersion = 0
const initial = location.hash.slice(1)
let destination: PageId = isPageId(initial) ? initial : 'overview'
const current = computed(
  () => pages.find((item) => item.id === page.value) || pages[0],
)
const visiblePages=computed(()=>pages.filter(item=>canOpenPage(item.id,access.value)))
const menuGroups = [
  {id:'system',title:'系统管理',ids:['accounts','ai-settings','automation','access-logs']},
  {id:'testing',title:'体测业务',ids:['sessions','bookings','exemptions']},
  {id:'results',title:'成绩与统计',ids:['results','import','statistics','college-reports','college-statistics','retest-coverage','health-archives']},
  {id:'messages',title:'通知与反馈',ids:['notifications','health-alerts','feedback']},
  {id:'organization',title:'组织管理',ids:['students','colleges']},
]
const visibleMenuGroups=computed(()=>menuGroups.map(group=>({...group,items:group.ids.flatMap(id=>visiblePages.value.filter(item=>item.id===id))})).filter(group=>group.items.length))
watch(access,()=>{void refreshInbox()},{immediate:true})
let inboxTimer:ReturnType<typeof setInterval>|undefined
onMounted(()=>{window.addEventListener('focus',refreshInbox);inboxTimer=setInterval(()=>{if(entered.value&&document.visibilityState==='visible')void refreshInbox()},60000)})
onUnmounted(()=>{window.removeEventListener('focus',refreshInbox);if(inboxTimer)clearInterval(inboxTimer)})
const expandedGroups=ref<Array<string|number>>([])
watch(page, id=>{const group=menuGroups.find(group=>group.ids.includes(id));expandedGroups.value=group&&group.ids.length>1?[group.id]:[]},{immediate:true})
const visibleTabs=computed(()=>tabs.value.filter(item=>canOpenPage(item.id,access.value)))
const currentComponent=computed(()=>current.value.id==='overview'&&access.value?.level==='system'?SystemOverview:current.value.id==='overview'&&access.value?.level==='college'?CollegeOverview:current.value.component)
const positions = new Map<PageId, number>()
function activate(id: PageId, replace = false) {
  if(!canOpenPage(id,access.value))id='overview'
  positions.set(current.value.id, window.scrollY)
  open(id)
  page.value = id
  history[replace ? 'replaceState' : 'pushState'](null, '', '#' + id)
  void nextTick(() => {
    if (page.value === id) window.scrollTo(0, positions.get(id) || 0)
  })
}
function navigate(value: unknown) {
  if (isPageId(value) && value !== page.value) activate(value)
}
function syncHash() {
  const value = location.hash.slice(1)
  if (!entered.value) {
    if (isPageId(value)) destination = value
    page.value = 'login'
    history.replaceState(null, '', '#login')
    return
  }
  if (value === 'login') {
    protect([...opened.value], completeLogout)
    history.replaceState(null, '', '#' + page.value)
    return
  }
  activate(isPageId(value) ? value : 'overview', true)
}
function enter() {
  entryVersion++
  entered.value = true
  opened.value=opened.value.filter(id=>canOpenPage(id,access.value))
  activate(destination, true)
}
function closeTabs(ids: PageId[]) {
  const targets = ids.filter((id) => id !== 'overview')
  protect(targets, () => {
    const next = close(targets, current.value.id)
    targets.forEach((id) => positions.delete(id))
    activate(next, true)
  })
}
function refreshPage() {
  const id = current.value.id
  protect([id], () => {
    positions.delete(id)
    void refresh(id)
  })
}
function completeLogout() {
  entryVersion++
  void serverLogout().catch(() => {})
  entered.value = false
  settings.value = false
  destination = 'overview'
  reset()
  positions.clear()
  page.value = 'login'
  history.replaceState(null, '', '#login')
}
function logout() {
  protect([...opened.value], completeLogout)
}
async function fullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    else await document.documentElement.requestFullscreen()
  } catch {
    void MessagePlugin.warning('当前浏览器暂不支持全屏，请使用浏览器全屏功能')
  }
}
onMounted(async () => {
  const version = entryVersion, restored = await restoreSession()
  if (entryVersion === version) entered.value = restored
  opened.value=opened.value.filter(id=>canOpenPage(id,access.value))
  syncHash()
  window.addEventListener('hashchange', syncHash)
  window.addEventListener('beforeunload', beforeUnload)
})
onUnmounted(() => {
  window.removeEventListener('hashchange', syncHash)
  window.removeEventListener('beforeunload', beforeUnload)
})
</script>
<template>
  <Login v-if="!entered" @enter="enter" />
  <div
    v-else
    class="app-shell"
    :class="{
      'sidebar-collapsed': preferences.collapsed,
      'content-contained': !preferences.wide,
    }"
  >
    <aside class="sidebar">
      <div class="brand">
        <span class="brand-symbol"><ChartBarIcon size="25" /></span>
        <div>校园体测<small>管理后台</small></div>
      </div>
      <div class="sidebar-caption">{{access?.level==='system'?'系统维护':'体测业务管理'}}</div>
      <t-menu
        width="100%"
        :collapsed="preferences.collapsed"
        :value="current.id"
        @change="navigate"
        :expanded="expandedGroups"
        expand-mutex
        @expand="expandedGroups=$event"
        >
        <t-menu-item value="overview"><template #icon><component :is="pages.find(item=>item.id==='overview')!.icon" /></template>工作概览</t-menu-item>
        <template v-for="group in visibleMenuGroups" :key="group.id">
          <t-menu-item v-if="group.items.length===1" :value="group.items[0]!.id"><template #icon><component :is="group.items[0]!.icon" /></template><TBadge v-if="group.items[0]!.id==='notifications'" :count="unreadFeedback+unreadNotices" dot :offset="[-10,0]">{{group.items[0]!.title}}</TBadge><template v-else>{{group.items[0]!.title}}</template></t-menu-item>
          <TSubmenu v-else :value="group.id"><template #icon><component :is="group.items[0]!.icon" /></template><template #title><TBadge v-if="group.id==='messages'" :count="unreadFeedback+unreadNotices" dot :offset="[-10,0]">{{group.title}}</TBadge><template v-else>{{group.title}}</template></template><t-menu-item v-for="item in group.items" :key="item.id" :value="item.id"><TBadge v-if="item.id==='notifications'||item.id==='feedback'" :count="item.id==='feedback'?unreadFeedback:unreadNotices" dot :offset="[-10,0]">{{item.title}}</TBadge><template v-else>{{item.title}}</template></t-menu-item></TSubmenu>
        </template>
        </t-menu
      >
      <div class="sidebar-note">
        <span class="status-dot"></span>学生体质健康测试系统
      </div>
    </aside>
    <div class="main-shell">
      <header class="topbar">
        <div class="header-navigation">
          <t-button
            variant="text"
            theme="default"
            shape="square"
            aria-label="折叠侧栏"
            @click="preferences.collapsed = !preferences.collapsed"
            ><component
              :is="
                preferences.collapsed ? MenuUnfoldIcon : MenuFoldIcon
              " /></t-button
          ><t-breadcrumb
            ><t-breadcrumb-item>管理工作台</t-breadcrumb-item
            ><t-breadcrumb-item>{{
              current.title
            }}</t-breadcrumb-item></t-breadcrumb
          >
        </div>
        <div class="header-tools">
          <t-select v-if="access?.level==='school'" :value="campusFilter" style="width:150px" aria-label="校区范围" @change="changeCampus">
            <t-option v-for="option in campusOptions" :key="option.value" :value="option.value" :label="option.label" />
          </t-select>
          <t-tag v-else-if="access?.level==='college'&&access.campus" theme="primary" variant="light">{{access.campus}}</t-tag>
          <t-tooltip content="刷新当前页"
            ><RefreshButton icon-only variant="text" theme="default" shape="square" aria-label="刷新当前页" :loading="pendingResourceRequests>0 || refreshing===current.id" @click="refreshPage" />
          </t-tooltip>
          <t-tooltip content="全屏"
            ><t-button
              variant="text"
              theme="default"
              shape="square"
              aria-label="切换全屏"
              @click="fullscreen"
              ><FullscreenIcon /></t-button
          ></t-tooltip>
          <t-tooltip content="切换主题"
            ><t-button
              variant="text"
              theme="default"
              shape="square"
              aria-label="切换主题"
              @click="toggleTheme"
              ><component :is="dark ? SunnyIcon : MoonIcon" /></t-button
          ></t-tooltip>
          <t-tooltip content="界面设置"
            ><t-button
              variant="text"
              theme="default"
              shape="square"
              aria-label="界面设置"
              @click="settings = true"
              ><SettingIcon /></t-button
          ></t-tooltip>
          <span class="staff-name">{{access?.level==='system'?'系统管理员':access?.level==='college'?access.college+' · 学院管理员':'学校管理员'}}</span
          ><t-button variant="text" theme="default" @click="logout"
            ><template #icon><LogoutIcon /></template>退出登录</t-button
          >
        </div>
      </header>
      <WorkspaceTabs
        :tabs="visibleTabs"
        :active="current.id"
        :dirty-ids="dirtyIds"
        @select="navigate"
        @close="closeTabs"
        @refresh="refreshPage"
        @close-others="closeTabs(opened.filter((id) => id !== current.id))"
        @close-all="closeTabs([...opened])"
      />
      <main>
        <KeepAlive :include="[...cacheNames,'CollegeOverviewPage','SystemOverviewPage']"
          ><component
            v-if="refreshing !== current.id"
            :is="currentComponent"
            :key="current.id"
            @navigate="navigate"
        /></KeepAlive>
      </main>
      <footer v-if="preferences.showFooter">
        校园体育 · 科学体测 · 健康校园
      </footer>
    </div>
  </div>
  <AppearanceSettings
    v-model:visible="settings"
    v-model:theme="preferences.theme"
    v-model:accent="preferences.accent"
    v-model:show-footer="preferences.showFooter"
    v-model:wide="preferences.wide"
    @reset="resetAppearance"
  />
  <t-dialog
    :visible="leaveDialog"
    header="丢弃未提交内容？"
    :confirm-btn="{ content: '离开并丢弃', disabled: busy }"
    cancel-btn="继续编辑"
    :close-on-overlay-click="false"
    @confirm="discard"
    @close="stay"
    >{{
      busy
        ? '正在处理文件，请等待处理完成。'
        : '相关页签有尚未提交的批次信息或成绩文件，本次操作会丢弃这些内容。'
    }}</t-dialog
  >
</template>
