<script setup lang="ts">
import RefreshButton from '../components/RefreshButton.vue'
defineOptions({ name: 'BookingsPage' })
import { computed, onActivated, onDeactivated, onBeforeUnmount, ref, watch } from 'vue'
import { DownloadIcon } from 'tdesign-icons-vue-next'
import { callCloud } from '../services/cloud-client'
import { formatShanghaiDateTime } from '../../../miniprogram/utils/booking-view'
import { adminService } from '../services/admin'
import { campusFilter } from '../composables/campus-filter'
import { schoolAccess } from '../services/auth'
import {managementService} from '../services/management'
import type { AdminSession, AdminBooking } from '../services/admin'
import type { BookingPage, BookingPageQuery } from '../../../miniprogram/admin/models'
import { bookingStatusText } from '../../../miniprogram/admin/labels'
import { BOOKING_PROJECTS } from '../../../shared/booking-projects'
import {
  attendanceOptions,
} from '../../../miniprogram/admin/attendance'
import { useResource, useMutation } from '../composables/resource'
import { downloadCsv } from '../utils/files'
import ResourceError from '../components/ResourceError.vue'
defineEmits<{ navigate: [value: string] }>()
const admissionView=ref(false),admissionPage=ref(1)
type Admission={id:string;name:string;studentNo:string;college:string;className:string;title:string;campus:string;startAt:string;endAt:string;status:string}
const admissions=useResource(()=>callCloud<{items:Admission[];total:number}>('admin','getWindowAdmissions',[{page:admissionPage.value,pageSize:20,search:search.value.trim(),...(campusFilter.value?{campus:campusFilter.value}:{})}]),{items:[] as Admission[],total:0})
function switchAdmission(){admissionView.value=!admissionView.value;admissionPage.value=1;if(admissionView.value)void admissions.refresh();else void refresh()}
const search = ref(''),
  sessionId = ref('all'),
  itemCode = ref('all'),
  status = ref<'all' | 'pending' | 'signed'>('all'),
  current = ref(1)
const itemOptions = [
  { value: 'all', label: '全部项目' },
  { value: 'whole', label: '整场' },
  ...BOOKING_PROJECTS.map(row => ({ value: row.code, label: row.name })),
]
const bookingQuery = (page: number, pageSize=20): BookingPageQuery => ({
  ...(schoolAccess.value&&campusFilter.value?{campus:campusFilter.value}:{}),
  page,pageSize,search:search.value.trim(),attendance:status.value,
  ...(sessionId.value==='all'?{}:{sessionId:sessionId.value}),
  ...(itemCode.value==='all'?{}:{itemCode:itemCode.value}),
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
async function loadOptions(page=1){if(optionLoading.value)return;optionPage.value=page;optionLoading.value=true;optionError.value='';try{const r=await managementService.getSessionPage({page,pageSize:20,search:optionSearch.value,...(campusFilter.value?{campus:campusFilter.value}:{})});optionRows.value=r.items;optionTotal.value=r.total}catch(e){optionError.value=e instanceof Error?e.message:'加载失败'}finally{optionLoading.value=false}}
function openOptions(){optionVisible.value=true;void loadOptions(1)}
function chooseSession(row:AdminSession|null){sessionId.value=row?.id||'all';selectedSessionLabel.value=row?row.date+' '+row.startTime+' '+row.title:'全部场次';optionVisible.value=false;filterChanged()}
watch(campusFilter,()=>{
  if(admissionView.value){admissionPage.value=1;void admissions.refresh();return}
  cancelSearch()
  chooseSession(null)
})
const columns = computed(() => [
  { colKey: 'student', title: '学生', width: 170 },
  { colKey: 'class', title: '学院 / 班级', width: 225 },
  { colKey: 'session', title: '预约场次', width: 240 },
  { colKey: 'items', title: '项目', width: 220 },
  // 学院账号不返回预约码，也不展示预约码列。
  ...(schoolAccess.value ? [{ colKey: 'credential', title: '预约码', width: 190 }] : []),
  { colKey: 'status', title: '签到状态', width: 110 },
])
function itemText(row: AdminBooking) {
  if (row.items && row.items.length) return row.items.map(item => `${item.name}（${item.venue}）`).join('、')
  // 兼容旧单项目占位数据（#80 合并）：没有 booking_items 但有 itemCode 时展示项目名。
  return row.itemCode ? (row.itemName || row.itemCode) : '整场'
}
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
      ...(schoolAccess.value ? ['预约码'] : []),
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
      itemText(item),
      ...(schoolAccess.value ? [item.id.replace(/-/g,'').slice(0,10).toUpperCase()] : []),
      bookingStatusText(item),
    ]}),
  ])
 })
}
onActivated(() => { if (admissionView.value) void admissions.refresh(); else void refresh() })
</script>
<template>
  <div class="page-heading">
    <div>
      <h1>预约查询</h1>
      <p class="subtitle">{{ schoolAccess ? '按场次、项目和签到状态核对名单，扫码签到请使用手机工作台' : '查看本院及本校区预约名单（不显示预约码），可按项目和签到状态筛选' }}</p>
    </div>
    <t-button v-if="!admissionView" variant="outline" :disabled="!list.length || busy" :loading="busy" @click="exportRows"
      ><template #icon><DownloadIcon /></template>导出当前名单</t-button
    >
  </div>
  <ResourceError :error="error" @retry="refresh" />
  <t-alert v-if="actionError" theme="error" :message="actionError" />
  <t-button v-if="schoolAccess" variant="outline" @click="switchAdmission">{{ admissionView ? '查看项目预约' : '查看一级入场名单' }}</t-button>
  <section v-if="admissionView" class="panel">
    <div class="toolbar"><t-input v-model="search" placeholder="搜索姓名、学号或预约短码" @enter="admissionPage=1;admissions.refresh()" /><t-button @click="admissionPage=1;admissions.refresh()">查询</t-button></div>
    <ResourceError :error="admissions.error.value" @retry="admissions.refresh" />
    <t-table row-key="id" :data="admissions.data.value.items" :loading="admissions.loading.value" :columns="[{colKey:'name',title:'姓名'},{colKey:'studentNo',title:'学号'},{colKey:'college',title:'学院'},{colKey:'title',title:'一级场次'},{colKey:'campus',title:'校区'},{colKey:'time',title:'日期 / 时段'},{colKey:'number',title:'预约短码'},{colKey:'status',title:'状态'}]">
      <template #time="{row}">{{formatShanghaiDateTime(row.startAt)}}–{{formatShanghaiDateTime(row.endAt).slice(-5)}}</template>
      <template #number="{row}">{{row.id.replace(/-/g,'').slice(0,10).toUpperCase()}}</template>
    </t-table>
    <t-pagination v-model:current="admissionPage" :page-size="20" :total="admissions.data.value.total" :show-page-size="false" @change="admissions.refresh" />
  </section>
  <section v-else class="panel">
    <div class="toolbar">
      <t-input
        v-model="search"
        clearable
        :placeholder="schoolAccess ? '搜索姓名、学号或预约码' : '搜索姓名或学号'"
        @change="searchChanged"
      /><t-button v-if="schoolAccess" variant="outline" @click="openOptions">{{selectedSessionLabel}}</t-button
      ><t-select v-model="status" @change="filterChanged"
        ><t-option
          v-for="option in attendanceOptions"
          :key="option.value"
          :value="option.value"
          :label="option.label" /></t-select
      ><t-select v-model="itemCode" style="min-width:150px" @change="filterChanged"
        ><t-option v-for="option in itemOptions" :key="option.value" :value="option.value" :label="option.label" /></t-select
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
        ><template #session="{ row }"
          ><div>{{ row.session?.title }}</div>
          <div class="muted">
            {{ row.session?.date }} · {{ row.session?.startTime }}–{{
              row.session?.endTime
            }}
          </div></template
        ><template #items="{ row }"
          ><div v-if="row.items && row.items.length" class="item-cell">
            <div v-for="item in row.items" :key="item.code">{{ item.name }} <span class="muted">{{ item.venue }}</span></div>
          </div>
          <span v-else-if="row.itemCode">{{ row.itemName || row.itemCode }}</span>
          <span v-else class="muted">整场</span></template
        ><template #credential="{ row }">{{ row.id.replace(/-/g,'').slice(0,10).toUpperCase() }}</template>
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
            >{{ bookingStatusText(row) }}</t-tag
          ></template
        ></t-table
      >
    </div>
  </section>
<t-dialog :visible="optionVisible" header="选择场次" :footer="false" @close="optionVisible=false"><t-input v-model="optionSearch" placeholder="搜索场次名称或地点" @enter="loadOptions(1)"/><t-button :loading="optionLoading" @click="loadOptions(1)">查询</t-button><ResourceError :error="optionError" @retry="loadOptions(optionPage)"/><div><t-button variant="text" @click="chooseSession(null)">全部场次</t-button></div><div v-for="row in optionRows" :key="row.id"><t-button variant="text" @click="chooseSession(row)">{{row.date}} {{row.startTime}} {{row.title}}</t-button></div><t-pagination :current="optionPage" :total="optionTotal" :page-size="20" :show-page-size="false" @current-change="loadOptions"/></t-dialog>
</template>
