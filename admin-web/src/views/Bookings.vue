<script setup lang="ts">
import RefreshButton from '../components/RefreshButton.vue'
defineOptions({ name: 'BookingsPage' })
import { computed, onActivated, onDeactivated, onBeforeUnmount, ref, watch } from 'vue'
import { DownloadIcon } from 'tdesign-icons-vue-next'
import { adminService } from '../services/admin'
import { access } from '../services/auth'
import {managementService} from '../services/management'
import type { AdminSession, AdminBooking } from '../services/admin'
import type { BookingPage, BookingPageQuery } from '../../../miniprogram/admin/models'
import { statusText } from '../../../miniprogram/admin/labels'
import {
  attendanceOptions,
} from '../../../miniprogram/admin/attendance'
import {
  bookingProjects,
  wholeSessionProject,
} from '../../../shared/booking-projects'
import { useResource, useMutation } from '../composables/resource'
import { campusFilter } from '../composables/campus-filter'
import { downloadCsv } from '../utils/files'
import ResourceError from '../components/ResourceError.vue'
defineEmits<{ navigate: [value: string] }>()
const collegeView = computed(() => access.value?.level === 'college')
const schoolCampus = computed(() => access.value?.level === 'school' ? campusFilter.value : '')
const search = ref(''),
  sessionId = ref('all'),
  itemCode = ref<'all' | typeof wholeSessionProject | string>('all'),
  status = ref<'all' | 'pending' | 'signed'>('all'),
  current = ref(1)
const projectOptions = [
  { value: 'all', label: '全部项目' },
  ...bookingProjects.map((item) => ({ value: item.id, label: item.name })),
  { value: wholeSessionProject, label: '整场' },
]
const bookingQuery = (page: number, pageSize=20): BookingPageQuery => ({
  page,pageSize,search:search.value.trim(),attendance:status.value,
  ...(itemCode.value==='all'?{}:{itemCode:itemCode.value}),
  ...(sessionId.value==='all'?{}:{sessionId:sessionId.value}),
  ...(schoolCampus.value?{campus:schoolCampus.value}:{}),
})
const { data, loading, error, refresh } = useResource(
  async()=>{const result=await adminService.getBookingPage(bookingQuery(current.value));return [result.sessions||[],result] as [AdminSession[],BookingPage]},
  [[], {items:[],total:0,page:1,pageSize:20}] as [AdminSession[], BookingPage],
)
const {busy,actionError,run}=useMutation()
const list = computed(() =>
  data.value[1]
    .items
    .map((item) => ({
      ...item,
      session: data.value[0].find((session) => session.id === item.sessionId),
    })),
)
const pagination=computed(()=>({current:current.value,pageSize:20,total:data.value[1].total,showPageSize:false}))
function changePage(value:{current:number}){current.value=value.current;void refresh()}
function filterChanged(){current.value=1;void refresh()}
let searchTimer:ReturnType<typeof setTimeout>|undefined
function cancelSearch(){if(searchTimer)clearTimeout(searchTimer);searchTimer=undefined}
function searchChanged(){cancelSearch();searchTimer=setTimeout(()=>{searchTimer=undefined;filterChanged()},350)}
onDeactivated(cancelSearch)
onBeforeUnmount(cancelSearch)
const optionVisible=ref(false),optionRows=ref<AdminSession[]>([]),optionPage=ref(1),optionTotal=ref(0),optionSearch=ref(''),optionLoading=ref(false),optionError=ref(''),selectedSessionLabel=ref('全部场次')
let optionRequest = 0
async function loadOptions(page=1) {
  const request = ++optionRequest
  optionPage.value=page;optionLoading.value=true;optionError.value=''
  try {
    const campus=schoolCampus.value
    const result=await managementService.getSessionPage({page,pageSize:20,search:optionSearch.value,...(campus?{campus}:{})})
    if(request!==optionRequest)return
    optionRows.value=result.items;optionTotal.value=result.total
  } catch (error) {
    if(request===optionRequest)optionError.value=error instanceof Error?error.message:'加载失败'
  } finally {
    if(request===optionRequest)optionLoading.value=false
  }
}
function openOptions(){if(collegeView.value)return;optionVisible.value=true;void loadOptions(1)}
watch(schoolCampus,()=>{
  optionRequest++;optionVisible.value=false;optionLoading.value=false;optionRows.value=[];optionTotal.value=0
  sessionId.value='all';selectedSessionLabel.value='全部场次';filterChanged()
})
function chooseSession(row:AdminSession|null){sessionId.value=row?.id||'all';selectedSessionLabel.value=row?row.date+' '+row.startTime+' '+row.title:'全部场次';optionVisible.value=false;filterChanged()}
const columns = computed(() => [
  { colKey: 'student', title: '学生', width: 170 },
  { colKey: 'class', title: '学院 / 班级', width: 225 },
  { colKey: 'project', title: '项目', width: 120 },
  { colKey: 'session', title: '预约场次', width: 240 },
  ...(collegeView.value ? [] : [{ colKey: 'credential', title: '预约码', width: 190 }]),
  { colKey: 'status', title: '签到状态', width: 110 },
])
async function exportRows() {
 await run(async()=>{
  const query=bookingQuery(1,100),bookings:AdminBooking[]=[],seen=new Set<string>()
  const sessionsById=new Map(data.value[0].map(s=>[s.id,s]))
  let total:number|null=null,page=1
  while(total===null||bookings.length<total){
    const result=await adminService.getBookingPage({...query,page})
    if((total!==null&&result.total!==total)||(result.items.length===0&&bookings.length<result.total))throw new Error('预约名单已变化，请刷新后重新导出')
    for(const s of result.sessions||[])sessionsById.set(s.id,s)
    total=result.total
    for(const row of result.items){if(seen.has(row.id))throw new Error('预约名单已变化，请刷新后重新导出');seen.add(row.id);bookings.push(row)}
    page++
  }
  downloadCsv('预约名单', [
    [
      '学号',
      '姓名',
      '学院',
      '班级',
      '测试日期',
      '时段',
      '地点',
      '项目',
      ...(collegeView.value ? [] : ['预约码']),
      '状态',
    ],
    ...bookings.map((item) => {
      const session=sessionsById.get(item.sessionId)
      return [
      item.student.studentNo,
      item.student.name,
      item.student.college,
      item.student.className,
      session?.date,
      session?.startTime + '–' + session?.endTime,
      session?.location,
      item.itemName || item.itemCode || '整场',
      ...(collegeView.value ? [] : [item.credential]),
      statusText[item.status],
    ]}),
  ])
 })
}
onActivated(refresh)
</script>
<template>
  <div class="page-heading">
    <div>
      <h1>预约查询</h1>
      <p class="subtitle">按场次、项目和签到状态核对名单，扫码签到请使用手机工作台</p>
    </div>
    <t-button variant="outline" :disabled="!list.length || busy" :loading="busy" @click="exportRows"
      ><template #icon><DownloadIcon /></template>导出当前名单</t-button
    >
  </div>
  <ResourceError :error="error" @retry="refresh" />
  <t-alert v-if="actionError" theme="error" :message="actionError" />
  <section class="panel">
    <div class="toolbar">
      <t-input
        v-model="search"
        clearable
        :placeholder="collegeView ? '搜索姓名或学号' : '搜索姓名、学号或预约码'"
        @change="searchChanged"
      /><t-button v-if="!collegeView" variant="outline" @click="openOptions">{{selectedSessionLabel}}</t-button
      ><t-select v-model="itemCode" @change="filterChanged"
        ><t-option
          v-for="option in projectOptions"
          :key="option.value"
          :value="option.value"
          :label="option.label" /></t-select
      ><t-select v-model="status" @change="filterChanged"
        ><t-option
          v-for="option in attendanceOptions"
          :key="option.value"
          :value="option.value"
          :label="option.label" /></t-select
      ><RefreshButton
        class="push-right"
        :loading="loading"
        variant="outline"
        @click="refresh"
        >刷新</RefreshButton
      >
    </div>
    <div class="table-toolbar">
      <span>共 {{ data[1].total }} 条预约记录</span
      ><span>签到仅表示已到场，不代表仍在场或已完成体测</span>
    </div>
    <div class="table-wrap">
      <t-table
        row-key="id"
        :data="list"
        :columns="columns"
        :loading="loading"
        hover
        :pagination="pagination"
        @page-change="changePage"
        ><template #student="{ row }"
          ><div class="strong">{{ row.student.name }}</div>
          <div class="muted">{{ row.student.studentNo }}</div></template
        ><template #class="{ row }"
          ><div>{{ row.student.college }}</div>
          <div class="muted">{{ row.student.className }}</div></template
        ><template #project="{ row }"
          ><span :class="{ muted: !row.itemCode }">{{
            row.itemName || row.itemCode || '整场'
          }}</span></template
        ><template #session="{ row }"
          ><div>{{ row.session?.title }}</div>
          <div class="muted">
            {{ row.session?.date }} · {{ row.session?.startTime }}–{{
              row.session?.endTime
            }}
          </div></template
        ><template #status="{ row }"
          ><t-tag
            variant="light"
            :theme="
              row.status === 'completed'
                ? 'success'
                : row.status === 'reserved'
                  ? 'warning'
                  : ['cancelled', 'absent', 'withdrawn'].includes(row.status)
                    ? 'default'
                    : 'primary'
            "
            >{{ statusText[row.status as keyof typeof statusText] }}</t-tag
          ></template
        ></t-table
      >
    </div>
  </section>
<t-dialog :visible="optionVisible" header="选择场次" :footer="false" @close="optionVisible=false"><t-input v-model="optionSearch" placeholder="搜索场次名称或地点" @enter="loadOptions(1)"/><t-button :loading="optionLoading" @click="loadOptions(1)">查询</t-button><ResourceError :error="optionError" @retry="loadOptions(optionPage)"/><div><t-button variant="text" @click="chooseSession(null)">全部场次</t-button></div><div v-for="row in optionRows" :key="row.id"><t-button variant="text" @click="chooseSession(row)">{{row.date}} {{row.startTime}} {{row.title}}</t-button></div><t-pagination :current="optionPage" :total="optionTotal" :page-size="20" :show-page-size="false" @current-change="loadOptions"/></t-dialog>
</template>
