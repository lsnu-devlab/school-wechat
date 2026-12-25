<script setup lang="ts">
import {computed, ref, watch} from 'vue'
import Statistics from './Statistics.vue'
import StudentScores from './StudentScores.vue'
import ResourceError from '../components/ResourceError.vue'
import {managementService} from '../services/management'
import {access} from '../services/auth'
import {useResource} from '../composables/resource'
import type {ProjectUsageResult} from '../../../shared/statistics'
defineOptions({name:'StatisticsPage'})
defineProps<{college?:boolean}>()
defineEmits<{navigate:[value:string]}>()
const tab=ref('summary')

// 项目名额与签到统计依赖真实项目预约/签到数据（#74/#48）。后端未接入前只在本地开发服务开启预览，
// 正式构建不显示该页签、也不请求接口；样例数据只存在于 tests/fixtures。
const localPreview=import.meta.env.DEV&&/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(String(import.meta.env.VITE_CLOUD_FUNCTION_BASE_URL||''))
const canPreview=computed(()=>localPreview&&(access.value?.level==='school'||(access.value?.level==='college'&&access.value.permissions.includes('reports.view'))))
const emptyUsage:ProjectUsageResult={available:false,rows:[],total:0,page:1,pageSize:20,summary:{quota:0,occupied:0,checkedIn:0,checkInRate:null},filters:{dates:[],projects:[]}}
const usageDate=ref('')
const usageProject=ref('all')
const usagePage=ref(1)
const {data:usage,loading,error,refresh}=useResource(()=>managementService.getProjectUsage({
  page:usagePage.value,pageSize:20,
  ...(usageDate.value?{date:usageDate.value}:{}),
  ...(usageProject.value==='all'?{}:{project:usageProject.value}),
}),emptyUsage)
watch(tab,value=>{if(value==='quota'&&canPreview.value)void refresh()})
watch(canPreview,allowed=>{if(!allowed&&tab.value==='quota')tab.value='summary'})
const usageSummary=computed(()=>usage.value.summary)
const usageTable=computed(()=>usage.value.rows.map(row=>({...row,rowKey:row.date+'|'+row.college+'|'+row.project})))
const pagination=computed(()=>({current:usage.value.page,pageSize:usage.value.pageSize,total:usage.value.total,showPageSize:false}))
const usageDates=computed(()=>usage.value.filters.dates)
const usageProjects=computed(()=>usage.value.filters.projects)
function filterChanged(){usagePage.value=1;void refresh()}
function changePage(value:{current:number}){usagePage.value=value.current;void refresh()}
const usageColumns=[
  {colKey:'date',title:'日期',width:130},
  {colKey:'college',title:'学院',width:220},
  {colKey:'project',title:'项目',width:130},
  {colKey:'quota',title:'名额',width:90},
  {colKey:'occupied',title:'占用',width:90},
  {colKey:'remaining',title:'剩余',width:90},
  {colKey:'checkedIn',title:'已签到',width:100},
  {colKey:'checkInRate',title:'签到率',width:110},
]
</script>
<template>
 <t-tabs v-model="tab" style="margin-bottom:24px">
  <t-tab-panel value="summary" :label="college?'本院统计报表':'总体报表'"/>
  <t-tab-panel v-if="!college" value="single" label="单项分析"/>
  <t-tab-panel v-if="!college" value="history" label="历年对比"/>
  <t-tab-panel value="details" :label="college?'完整体质数据与导出':'学生明细'"/>
  <t-tab-panel v-if="canPreview" value="quota" label="项目名额与签到"/>
 </t-tabs>
 <section v-if="canPreview && tab==='quota'" class="panel">
  <div class="page-heading"><div><h1>项目名额与签到</h1><p class="subtitle">按日期和项目核对名额、占用与签到率</p></div></div>
  <ResourceError :error="error" @retry="refresh"/>
  <div class="toolbar">
   <t-select v-model="usageDate" placeholder="全部日期" style="min-width:160px" @change="filterChanged"><t-option value="" label="全部日期"/><t-option v-for="value in usageDates" :key="value" :value="value" :label="value"/></t-select>
   <t-select v-model="usageProject" placeholder="全部项目" style="min-width:180px" @change="filterChanged"><t-option value="all" label="全部项目"/><t-option v-for="value in usageProjects" :key="value" :value="value" :label="value"/></t-select>
  </div>
  <t-alert v-if="usageSummary.checkInRate===null&&!loading" theme="warning" message="当前筛选下没有占用名额，签到率显示为“无样本”，不按 0% 计算。" style="margin-bottom:16px"/>
  <t-descriptions :column="4" style="margin-bottom:20px">
   <t-descriptions-item label="名额">{{usageSummary.quota}}</t-descriptions-item>
   <t-descriptions-item label="占用">{{usageSummary.occupied}}</t-descriptions-item>
   <t-descriptions-item label="已签到">{{usageSummary.checkedIn}}</t-descriptions-item>
   <t-descriptions-item label="签到率">{{usageSummary.checkInRate===null?'无样本':usageSummary.checkInRate+'%'}}</t-descriptions-item>
  </t-descriptions>
  <t-table row-key="rowKey" :data="usageTable" :columns="usageColumns" :loading="loading" :pagination="pagination" @page-change="changePage">
   <template #checkInRate="{row}"><t-tag v-if="row.checkInRate===null" theme="warning" variant="light">无样本</t-tag><span v-else>{{row.checkInRate}}%</span></template>
  </t-table>
  <t-empty v-if="!usageTable.length&&!loading" description="当前筛选下暂无数据"/>
  <p class="muted">签到率 = 已签到人数 ÷ 占用名额；占用为 0 时显示“无样本”。</p>
 </section>
 <KeepAlive v-else>
  <StudentScores v-if="tab==='details'"/>
  <Statistics v-else :key="tab" :mode="tab"/>
 </KeepAlive>
</template>
<style scoped>
.panel{padding:24px}.toolbar{display:flex;gap:12px;flex-wrap:wrap;margin-bottom:20px}.page-heading{margin-bottom:20px}h1{margin:0 0 8px}.subtitle,.muted{color:var(--td-text-color-secondary);font-size:13px}.muted{margin-top:16px}
</style>
