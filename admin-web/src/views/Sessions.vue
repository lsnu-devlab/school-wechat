<script setup lang="ts">
import BookingWindows from '../components/BookingWindows.vue'
import type { BookingWindow } from '../../../shared/booking-windows'
import { formatShanghaiDateTime } from '../../../miniprogram/utils/booking-view'
import EmergencyCancellation from '../components/EmergencyCancellation.vue'
import RefreshButton from '../components/RefreshButton.vue'
import { onDeactivated } from 'vue'
onDeactivated(() => {
  drawer.value = false
  change.value = null
})
defineOptions({ name: 'SessionsPage' })
import { computed, nextTick, onActivated, reactive, ref, watch } from 'vue'
import { AddIcon } from 'tdesign-icons-vue-next'
import { managementService } from '../services/management'
import { adminService } from '../services/admin'
import type {
  AdminSession,
  SessionInput,
  SessionState,
} from '../services/admin'
import { stateText } from '../../../miniprogram/admin/labels'
import { toDateKey } from '../../../miniprogram/utils/booking-view'
import { CAMPUSES, campusVenue, isCampus } from '../../../shared/campus'
import { campusFilter, campusOptions, setCampus } from '../composables/campus-filter'
import { BOOKING_PROJECTS } from '../../../shared/booking-projects'
import { useResource, useMutation } from '../composables/resource'
import ResourceError from '../components/ResourceError.vue'
import { emergencyCancellationSessionLimit } from '../../../shared/booking'

defineEmits<{ navigate: [value: string] }>()
const showBookingWindows=ref(false)
const windowManager=ref<InstanceType<typeof BookingWindows>|null>(null)
async function openNewWindow(){showBookingWindows.value=true;await nextTick();windowManager.value?.open()}
const parentWindow=ref<BookingWindow|null>(null)
const current=ref(1)
const {data,loading,error,refresh}=useResource(()=>managementService.getSessionPage({page:current.value,pageSize:20,search:search.value,...(state.value==='all'?{}:{state:state.value}),...(date.value?{date:date.value}:{}),...(sessionKind.value==='all'?{}:{isRetest:sessionKind.value==='retest'}),...(campusFilter.value?{campus:campusFilter.value}:{})}),{items:[] as AdminSession[],total:0})
const {data:rounds,error:roundError,refresh:refreshRounds}=useResource(()=>managementService.getRounds(),[] as import('../services/management').Round[])
const {data:colleges,error:collegeError,refresh:refreshColleges}=useResource(()=>managementService.getColleges(),[] as import('../../../shared/colleges').College[])
const windowVisible=ref(false),windowForm=reactive({id:'',version:1,opens:'',closes:'',reviewUntil:''})
function selectWindow(id:string){const r=rounds.value.find(r=>r.id===id);if(r)Object.assign(windowForm,{id:r.id,version:r.windowVersion,opens:r.opens?new Date(r.opens).toISOString():r.academicYear.slice(0,4)+'-09-01T00:00:00+08:00',closes:r.closes?new Date(r.closes).toISOString():String(Number(r.academicYear.slice(0,4))+1)+'-09-01T00:00:00+08:00',reviewUntil:r.reviewUntil?new Date(r.reviewUntil).toISOString():String(Number(r.academicYear.slice(0,4))+1)+'-09-01T00:00:00+08:00'})}
async function saveWindow(){if(await run(()=>managementService.setExemptWindow({...windowForm}))){windowVisible.value=false;await refreshRounds()}}
const roundVisible=ref(false),roundForm=reactive({name:'',academicYear:'',sequence:1})
async function createRound(){if(await run(()=>managementService.createRound(roundForm))){roundVisible.value=false;await refreshRounds()}}
const { busy, actionError, run } = useMutation()
function onCampus(value: unknown) {
  if (isCampus(value)) form.location = campusVenue(value)
}
const search = ref(''),
  state = ref('all'),
  sessionKind = ref('all'),
  date = ref(''),
  drawer = ref(false),
  editing = ref<AdminSession | null>(null),
  change = ref<{ session: AdminSession; state: SessionState } | null>(null)
function initial(): SessionInput {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  const date = toDateKey(d.getTime())
  return {
    collegeIds:[],collegeYears:[],bookingOpenAt:null,bookingWindowId:'',
    roundId: rounds.value.length===1?rounds.value[0]!.id:'',
    cancelUntil:date+' 13:00',
    title: '',
    date,
    startTime: '14:00',
    endTime: '16:00',
    campus: '',
    location: '',
    capacity: 30,
    state: 'open',
    bookingDeadline: date + ' 13:00',
    checkInDeadline: date + ' 14:30',
  }
}
const form = reactive(initial())
// 按项目预约：开启后为每个项目分别填写名额，总容量由各项目名额自动求和。
const projectMode = ref(false)
// 补测场次（#76）：补考只在专门补测时段/补测场次开放，须按项目设置名额；其他场次不开放补考选项。
const retestMode = ref(false)
const creatingRetest = ref(false)
function openRetest(){open();creatingRetest.value=true;projectMode.value=true;retestMode.value=true}
const itemCaps = reactive<Record<string, number | undefined>>({})
const projectGroups = computed(() => {
  if (form.campus === '苏稽校区') {
    return [
      { key: 'indoor', title: '室内项目 · 文体中心一楼', items: BOOKING_PROJECTS.filter(row => row.category === 'indoor') },
      { key: 'outdoor', title: '室外项目 · 田径场', items: BOOKING_PROJECTS.filter(row => row.category === 'outdoor') },
    ]
  }
  return [{ key: 'all', title: '全部项目 · 北校区操场', items: BOOKING_PROJECTS }]
})
const itemTotal = computed(() => BOOKING_PROJECTS.reduce((sum, row) => sum + (Number(itemCaps[row.code]) || 0), 0))
const occupiedOf = (code: string) => editing.value?.items?.find(row => row.code === code)?.occupied || 0
const filtered=computed(()=>data.value.items)
const pagination=computed(()=>({current:current.value,pageSize:20,total:data.value.total,showPageSize:false}))
function changePage(value:{current:number}){current.value=value.current;void refresh()}
const selectedSessions=ref<string[]>([])
const selectedRowsCache=ref<Record<string,AdminSession>>({})
watch(data,value=>{for(const row of value.items)selectedRowsCache.value[row.id]=row},{immediate:true})
const selectedSessionRows=computed(()=>selectedSessions.value.map(id=>selectedRowsCache.value[id]||data.value.items.find(row=>row.id===id)).filter((row):row is AdminSession=>!!row))
const selectingAll=ref(false),selectAllError=ref('')
let selectionVersion=0
function filterChanged(){selectionVersion++;current.value=1;selectedSessions.value=[];selectedRowsCache.value={};selectAllError.value='';void refresh()}
function changeCampus(value:unknown){setCampus(value)}
watch(campusFilter,()=>filterChanged())
async function selectAllFiltered(){
  if(!campusFilter.value||selectingAll.value)return
  const version=++selectionVersion
  const pageSize=100
  const query={pageSize,search:search.value,...(state.value==='all'?{}:{state:state.value}),...(date.value?{date:date.value}:{}),...(sessionKind.value==='all'?{}:{isRetest:sessionKind.value==='retest'}),campus:campusFilter.value}
  selectingAll.value=true;selectAllError.value=''
  try{
    const first=await managementService.getSessionPage({...query,page:1})
    if(version!==selectionVersion)return
    if(first.total>emergencyCancellationSessionLimit){
      selectAllError.value=`单次最多停办 ${emergencyCancellationSessionLimit} 个场次。当前筛选有 ${first.total} 个，请缩小筛选范围。`
      return
    }
    const rows=[...first.items]
    for(let page=2;page<=Math.ceil(first.total/pageSize);page++){
      const result=await managementService.getSessionPage({...query,page})
      if(version!==selectionVersion)return
      if(result.total!==first.total)throw new Error('筛选结果已变化，请重新全选')
      rows.push(...result.items)
    }
    if(rows.length!==first.total||new Set(rows.map(row=>row.id)).size!==first.total)throw new Error('筛选结果已变化，请重新全选')
    for(const row of rows)selectedRowsCache.value[row.id]=row
    selectedSessions.value=rows.map(row=>row.id)
  }catch(e){if(version===selectionVersion)selectAllError.value=e instanceof Error?e.message:'加载筛选结果失败'}
  finally{selectingAll.value=false}
}
function emergencyDone(){selectionVersion++;selectedSessions.value=[];selectedRowsCache.value={};void refresh()}
const columns = [
  {colKey:'row-select',type:'multiple' as const,width:48},
  { colKey:'campus',title:'校区',width:110 },
  { colKey:'scope',title:'适用学院 / 年级',width:230 },
  { colKey: 'title', title: '场次名称', width: 220 },
  { colKey: 'date', title: '日期 / 时段', width: 200 },
  { colKey: 'location', title: '测试地点', width: 200 },
  { colKey: 'capacity', title: '预约 / 容量', width: 115 },
  { colKey: 'progress', title: '签到人数', width: 140 },
  { colKey: 'state', title: '开放状态', width: 100 },
  { colKey: 'actions', title: '操作', width: 195, fixed: 'right' as const },
]
function open(session?: AdminSession) {
  creatingRetest.value=false
  parentWindow.value=null
  void refreshColleges()
  editing.value = session || null
  for (const row of BOOKING_PROJECTS) itemCaps[row.code] = undefined
  projectMode.value = !!(session?.items && session.items.length)
  retestMode.value = !!session?.isRetest
  if (session?.items) for (const row of session.items) itemCaps[row.code] = row.capacity
  const { items: _sessionItems, ...sessionRest } = session || ({} as AdminSession)
  Object.assign(
    form,
    session
      ? {
          ...sessionRest,
          collegeIds:[...(session.collegeIds||[])],collegeYears:[...(session.collegeYears||[])],bookingOpenAt:session.bookingOpenAt||null,
          bookingDeadline: session.bookingDeadline.replace('T', ' '),
          cancelUntil: session.cancelUntil?.replace('T',' ') || session.bookingDeadline.replace('T',' '),
          checkInDeadline: session.checkInDeadline.replace('T', ' '),
        }
      : initial(),
  )
  actionError.value = ''
  drawer.value = true
}
function addProjectSlot(window:BookingWindow) {
  open()
  parentWindow.value=window
  projectMode.value=true
  const start=formatShanghaiDateTime(window.startAt),end=formatShanghaiDateTime(window.endAt)
  Object.assign(form,{ bookingWindowId:window.id, roundId:window.roundId, campus:window.campus,
    date:start.slice(0,10),startTime:start.slice(-5),endTime:end.slice(-5),location:isCampus(window.campus)?campusVenue(window.campus):'',
    bookingDeadline:formatShanghaiDateTime(window.bookingDeadline),cancelUntil:formatShanghaiDateTime(window.bookingDeadline) })
}
const childCodes=computed(()=>BOOKING_PROJECTS.filter(row=>Number(itemCaps[row.code])>0))
async function save() {
  const items = projectMode.value
    ? BOOKING_PROJECTS.filter(row => Number(itemCaps[row.code]) > 0).map(row => ({ itemCode: row.code, capacity: Number(itemCaps[row.code]) }))
    : []
  if (form.bookingWindowId && (items.length!==1||retestMode.value)) { actionError.value = '请为子时段设置一个普通项目及其名额'; return }
  if (projectMode.value && !items.length) { actionError.value = '请至少为一个项目填写名额'; return }
  if (projectMode.value && itemTotal.value > 1000) { actionError.value = '各项目名额合计不能超过 1000'; return }
  if (retestMode.value && !projectMode.value) { actionError.value = '补测场次须开启按项目预约并设置项目名额'; return }
  if (
    await run(() =>
      adminService.saveSession(
        {
          ...form,
          items,
          isRetest: retestMode.value,
          capacity: projectMode.value ? itemTotal.value : form.capacity,
          bookingOpenAt:form.bookingOpenAt?.replace(' ','T')||null,
          bookingDeadline: form.bookingDeadline.replace(' ', 'T'),
          cancelUntil: form.cancelUntil?.replace(' ','T'),
          checkInDeadline: form.date + 'T' + form.endTime,
        },
        editing.value?.id,
        editing.value?.version,
      ),
    )
  ) {
    drawer.value = false
    await refresh()
  }
}
function ask(session: AdminSession, next: SessionState) {
  actionError.value = ''
  change.value = { session, state: next }
}
async function confirmState() {
  const target = change.value
  if (!target) return
  if (
    await run(() =>
      adminService.setSessionState(
        target.session.id,
        target.state,
        target.session.version,
      ),
    )
  ) {
    change.value = null
    await refresh()
  }
}
function closeDrawer() {
  if (!busy.value) drawer.value = false
}
onActivated(()=>{void refresh();void refreshRounds();void refreshColleges()})
</script>
<template><t-button variant="outline" style="margin-bottom:16px" @click="windowVisible=true;refreshRounds()">免测申请与审核时限</t-button>
  <div class="page-heading sessions-heading">
    <div>
      <h1>场次配置</h1>
      <p class="subtitle">安排测试时间、地点和容量，统一维护开放状态</p>
    </div>
    <div class="heading-actions">
      <t-button variant="outline" :disabled="!campusFilter||selectingAll" :loading="selectingAll" @click="selectAllFiltered">全选当前筛选结果</t-button>
      <EmergencyCancellation :sessions="selectedSessionRows" :campus="campusFilter" @done="emergencyDone"/>
      <t-button variant="outline" @click="showBookingWindows=!showBookingWindows">{{ showBookingWindows ? '收起一级场次' : '管理一级场次' }}</t-button>
      <t-button variant="outline" @click="roundVisible=true;actionError=''">新建轮次</t-button>
      <t-button variant="outline" @click="openRetest()">新建补考场次</t-button>
      <t-button theme="primary" @click="openNewWindow()">
        <template #icon><AddIcon /></template>新建普通预约场次
      </t-button>
    </div>
  </div>
  <BookingWindows ref="windowManager" v-if="showBookingWindows" :rounds="rounds" @add-child="addProjectSlot" />
  <ResourceError :error="collegeError" @retry="refreshColleges"/><ResourceError :error="roundError" @retry="refreshRounds" /><ResourceError :error="error" @retry="refresh" /><t-alert v-if="selectAllError" theme="error" :message="selectAllError"/>
  <section class="panel">
    <div class="toolbar">
      <t-input
        v-model="search"
        placeholder="搜索场次名称、地点"
        clearable
        @change="filterChanged"
      /><t-select :value="campusFilter" placeholder="全部校区" @change="changeCampus"
        ><t-option v-for="option in campusOptions" :key="option.value" :value="option.value" :label="option.label" /></t-select
      ><t-date-picker
        v-model="date"
        placeholder="选择测试日期"
        clearable
        @change="filterChanged"
      /><t-select v-model="sessionKind" @change="filterChanged"><t-option value="all" label="全部场次类型" /><t-option value="normal" label="普通场次" /><t-option value="retest" label="补考场次" /></t-select><t-select v-model="state" @change="filterChanged"
        ><t-option value="all" label="全部状态" /><t-option
          v-for="(label, value) in stateText"
          :key="value"
          :value="value"
          :label="label" /></t-select
      ><RefreshButton
        class="push-right"
        variant="outline"
        :loading="loading"
        @click="refresh"
        >刷新</RefreshButton
      >
    </div>
    <div class="table-wrap">
      <t-table
        v-model:selected-row-keys="selectedSessions"
        row-key="id"
        :data="filtered"
        :columns="columns"
        :loading="loading"
        hover
        :pagination="pagination"
        @page-change="changePage"
        ><template #scope="{row}">{{(row.collegeIds||[]).length?row.collegeIds.map((id:string)=>colleges.find(c=>c.id===id)?.name||'学院信息待刷新').join('、'):'全部学院'}}<br/>{{(row.collegeYears||[]).length?row.collegeYears.map((year:number)=>'大'+['一','二','三','四'][year-1]).join('、'):'全部年级'}}</template><template #title="{ row }"
          ><div class="strong">{{ row.title }}<t-tag v-if="row.isRetest" theme="warning" variant="light" style="margin-left:8px">补测</t-tag></div>
          <span class="muted">{{ row.isRetest ? '仅补测时段开放补考预约' : '预约时段内扫码入场' }}</span></template
        ><template #date="{ row }"
          ><div>{{ row.date }}</div>
          <span class="muted"
            >{{ row.startTime }}–{{ row.endTime }}</span
          ></template
        ><template #capacity="{ row }"
          ><span class="primary">{{ row.booked }}</span> /
          {{ row.capacity }}<div v-if="row.items && row.items.length" class="muted">{{ row.items.length }} 个项目</div><div v-else class="muted">整场</div></template
        ><template #progress="{ row }"
          ><div class="muted">已签到 {{ row.checkedIn }}</div></template
        ><template #state="{ row }"
          ><t-tag
            :theme="
              row.state === 'open'
                ? 'primary'
                : row.state === 'paused'
                  ? 'warning'
                  : 'default'
            "
            variant="light"
            >{{ stateText[row.state as SessionState] }}</t-tag
          ></template
        ><template #actions="{ row }"
          ><div class="actions">
            <t-button variant="text" theme="primary" @click="open(row)"
              >编辑</t-button
            ><t-button
              v-if="row.state === 'open'"
              variant="text"
              @click="ask(row, 'paused')"
              >暂停</t-button
            ><t-button
              v-else
              variant="text"
              theme="primary"
              @click="ask(row, 'open')"
              >开放</t-button
            ><t-button
              v-if="row.state !== 'closed'"
              variant="text"
              theme="danger"
              @click="ask(row, 'closed')"
              >关闭</t-button
            >
          </div></template
        ></t-table
      >
    </div>
  </section>
  <t-drawer
    :close-btn="true"
    :visible="drawer"
    :header="editing ? '编辑测试场次' : '新建测试场次'"
    size="600px"
    :footer="false"
    :close-on-overlay-click="false"
    @close="closeDrawer"
    ><t-alert
      v-if="editing?.booked"
      theme="info"
      message="已有学生预约，日期、时段和地点保持锁定；暂停或关闭场次会保留预约。"
      style="margin-bottom: 24px"
    /><t-alert
      v-if="actionError && drawer"
      theme="error"
      :message="actionError"
      style="margin-bottom: 20px"
    />
    <t-alert v-if="parentWindow" theme="info"
      :message="parentWindow.title + ' · ' + formatShanghaiDateTime(parentWindow.startAt) + '–' + formatShanghaiDateTime(parentWindow.endAt).slice(-5)" />
    <t-form label-align="top" @submit="save"
      ><t-form-item label="测试轮次" required-mark><t-select v-model="form.roundId" :disabled="!!editing || !!form.bookingWindowId" placeholder="请选择测试轮次"><t-option v-for="r in rounds" :key="r.id" :value="r.id" :label="r.name+' · '+r.academicYear+'（第'+r.sequence+'次）'"/></t-select></t-form-item><t-form-item label="场次名称" required-mark
        ><t-input
          v-model="form.title"
          :maxlength="50"
          placeholder="如：秋季体测 · 第二批"
      /></t-form-item>
      <t-form-item label="适用学院"><t-select v-model="form.collegeIds" multiple filterable clearable :disabled="!!editing?.booked" placeholder="全部学院（可多选指定学院）"><t-option v-for="college in colleges" :key="college.id" :value="college.id" :label="college.name"/></t-select></t-form-item>
      <t-form-item label="适用年级"><t-select v-model="form.collegeYears" multiple clearable :disabled="!!editing?.booked" placeholder="全部年级（可多选指定年级）"><t-option v-for="(label,index) in ['大一','大二','大三','大四']" :key="index" :value="index+1" :label="label"/></t-select></t-form-item>
      <p class="muted">学院与年级均符合的学生才可预约；留空表示该项不限。</p>
      <div class="form-grid">
        <t-form-item label="测试日期" required-mark
          ><t-date-picker
            v-model="form.date"
            :disable-date="{ before: toDateKey(Date.now()) }"
            :disabled="!!editing?.booked" /></t-form-item
        ><t-form-item v-if="!projectMode" label="预约容量" required-mark
          ><t-input-number
            v-model="form.capacity"
            :min="1"
            :max="1000"
            :decimal-places="0" /></t-form-item
        ><t-form-item v-else label="总容量（自动求和）"
          ><div class="capacity-total">{{ itemTotal }} 人</div></t-form-item
        ><t-form-item label="开始时间" required-mark
          ><t-time-picker
            v-model="form.startTime"
            format="HH:mm"
            :disabled="!!editing?.booked" /></t-form-item
        ><t-form-item label="结束时间" required-mark
          ><t-time-picker
            v-model="form.endTime"
            format="HH:mm"
            :disabled="!!editing?.booked"
        /></t-form-item>
      </div>
      <t-form-item label="所属校区" required-mark
        ><t-select v-model="form.campus" placeholder="请选择校区" :disabled="!!editing?.booked || !!form.bookingWindowId" @change="onCampus"
          ><t-option v-for="campus in CAMPUSES" :key="campus" :value="campus" :label="campus" /></t-select
        ></t-form-item
      ><t-form-item label="测试地点" required-mark
        ><t-input
          v-model="form.location"
          :maxlength="80"
          :disabled="!!editing?.booked" /></t-form-item
      ><t-form-item label="按项目预约"><div class="project-switch"><t-switch v-model="projectMode" :disabled="!!form.bookingWindowId" /><span class="muted">学生按项目查看测试时间。本时段只填写实际开放项目的名额。若同一项目开放多个时段，请分别配置场次。</span></div></t-form-item>
          <t-form-item v-if="!form.bookingWindowId" label="补测场次"><div class="project-switch"><t-switch v-model="retestMode" :disabled="creatingRetest" /><span class="muted">补考只在专门补测时段/补测场次开放，须按项目设置名额；其他时段和普通场次不出现补考选项。</span></div></t-form-item>
      <template v-if="projectMode">
        <div class="project-capacity">
          <div v-for="group in projectGroups" :key="group.key" class="project-group">
            <div class="project-group-title">{{ group.title }}</div>
            <div v-for="row in group.items" :key="row.code" class="project-item">
              <span class="project-item-name">{{ row.name }}<span v-if="row.sex !== 'all'" class="project-item-sex">{{ row.sex === 'male' ? '（男）' : '（女）' }}</span></span>
              <span v-if="editing && occupiedOf(row.code)" class="muted project-item-used">已占用 {{ occupiedOf(row.code) }} 人</span>
              <t-input-number v-model="itemCaps[row.code]" :disabled="!!form.bookingWindowId && childCodes.length>0 && !itemCaps[row.code]" :min="1" :max="1000" :decimal-places="0" placeholder="不开放" class="project-item-input" />
            </div>
          </div>
        </div>
        <p class="muted">未填写名额的项目本场次不开放；每个项目名额 1—1000，合计不超过 1000。名额不能低于该项目的已占用人数。</p>
      </template>
      <t-form-item label="预约开放时间"><t-date-picker v-model="form.bookingOpenAt" enable-time-picker clearable format="YYYY-MM-DD HH:mm" placeholder="立即开放"/></t-form-item><t-form-item label="预约截止" required-mark
        ><t-date-picker
          v-model="form.bookingDeadline"
          enable-time-picker
          format="YYYY-MM-DD HH:mm" /></t-form-item
      ><t-form-item label="取消与改约截止"><t-date-picker v-model="form.cancelUntil" enable-time-picker format="YYYY-MM-DD HH:mm"/></t-form-item><t-form-item label="开放状态"
        ><t-select v-model="form.state"
          ><t-option
            v-for="(label, value) in stateText"
            :key="value"
            :value="value"
            :label="label" /></t-select
      ></t-form-item>
      <div class="form-actions">
        <t-button variant="outline" :disabled="busy" @click="closeDrawer"
          >取消</t-button
        ><t-button theme="primary" type="submit" :loading="busy"
          >保存场次</t-button
        >
      </div></t-form
    ></t-drawer
  >
  <t-dialog
    :visible="!!change"
    :header="change ? '确认' + stateText[change.state] + '场次' : ''"
    :confirm-loading="busy"
    :close-on-overlay-click="false"
    @close="!busy && (change = null)"
    @confirm="confirmState"
    ><t-alert
      v-if="actionError && change"
      theme="error"
      :message="actionError"
    />{{
      change?.session.title
    }}。操作后保留已有预约，请及时告知现场工作人员。</t-dialog
  >
<t-dialog :visible="windowVisible" header="免测时间窗口" placement="center" width="720px" :confirm-loading="busy" :close-on-overlay-click="false" @confirm="saveWindow" @close="!busy&&(windowVisible=false)"><ResourceError :error="actionError"/><t-form label-align="top"><t-form-item label="测试轮次"><t-select v-model="windowForm.id" @change="selectWindow"><t-option v-for="r in rounds" :key="r.id" :value="r.id" :label="r.name+' · '+r.academicYear"/></t-select></t-form-item><t-form-item label="申请开始（北京时间）"><t-date-picker v-model="windowForm.opens" enable-time-picker value-type="YYYY-MM-DDTHH:mm:ssZ"/></t-form-item><t-form-item label="申请截止（北京时间）"><t-date-picker v-model="windowForm.closes" enable-time-picker value-type="YYYY-MM-DDTHH:mm:ssZ"/></t-form-item><t-form-item label="审核截止（北京时间）"><t-date-picker v-model="windowForm.reviewUntil" enable-time-picker value-type="YYYY-MM-DDTHH:mm:ssZ"/></t-form-item></t-form><p class="muted">未单独配置的旧轮次按所属学年开放。截止时刻起停止申请或审核；延期后可继续处理待审申请。</p></t-dialog><t-dialog :visible="roundVisible" header="新建测试轮次" :confirm-loading="busy" :close-on-overlay-click="false" @close="!busy && (roundVisible=false)" @confirm="createRound"><t-alert v-if="roundVisible && actionError" theme="error" :message="actionError"/><t-form label-align="top"><t-form-item label="轮次名称"><t-input v-model="roundForm.name" placeholder="填写轮次名称"/></t-form-item><t-form-item label="学年"><t-input v-model="roundForm.academicYear" placeholder="2026—2027"/></t-form-item><t-form-item label="本学年第几次"><t-radio-group v-model="roundForm.sequence" variant="default-filled"><t-radio-button :value="1">第 1 次</t-radio-button><t-radio-button :value="2">第 2 次</t-radio-button></t-radio-group><div class="round-hint">大一大二只看第 1 次；大三第 1、2 次都可申请；大四不安排体测。</div></t-form-item></t-form></t-dialog></template>

<style scoped>
.sessions-heading {
  flex-wrap: wrap;
}
.heading-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  margin-left: auto;
}
.round-hint { margin-top: 6px; font-size: 12px; color: var(--td-text-color-placeholder); }
.capacity-total { font-size: 15px; font-weight: 600; color: #24463e; }
.project-switch { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.project-capacity { border: 1px solid #e3e9e7; border-radius: 8px; padding: 12px 16px; margin-bottom: 16px; background: #fafcfb; }
.project-group + .project-group { margin-top: 12px; }
.project-group-title { font-size: 13px; font-weight: 600; color: #24463e; margin-bottom: 8px; }
.project-item { display: flex; align-items: center; gap: 12px; padding: 6px 0; }
.project-item-name { flex: 1; font-size: 14px; }
.project-item-sex { color: #6b7e76; font-size: 12px; }
.project-item-used { font-size: 12px; }
.project-item-input { width: 130px; flex-shrink: 0; }
</style>
