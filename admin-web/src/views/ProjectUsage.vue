<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import ResourceError from '../components/ResourceError.vue'
import { managementService } from '../services/management'
import { campusFilter, setCampus } from '../composables/campus-filter'
import { access } from '../services/auth'
import { useResource } from '../composables/resource'
import { CAMPUSES } from '../../../shared/campus'
import type { ProjectUsageResult } from '../../../shared/statistics'

defineOptions({ name: 'ProjectUsagePanel' })
const empty: ProjectUsageResult = {
  rows: [], total: 0, page: 1, pageSize: 20,
  summary: { quota: 0, occupied: 0, remaining: 0, checkedIn: 0, checkInRate: null },
  filters: { dates: [], projects: [] },
}
const date = ref('')
const project = ref('all')
// 学院账号只能看本院校区；学校管理员可筛选全部/海棠/苏稽。
const collegeCampus = computed(() => access.value?.level === 'college' ? access.value.campus : null)
const campusOptions = computed(() => collegeCampus.value ? [collegeCampus.value] : [...CAMPUSES])
const campus = computed(() => campusFilter.value || 'all')
const page = ref(1)

const { data, loading, error, refresh } = useResource(
  () => managementService.getProjectUsage({
    page: page.value, pageSize: 20,
    ...(date.value ? { date: date.value } : {}),
    ...(project.value === 'all' ? {} : { project: project.value }),
    ...(campus.value === 'all' ? {} : { campus: campus.value }),
  }),
  empty,
)
onMounted(() => { void refresh() })
watch(campus,()=>filterChanged())

const rows = computed(() => data.value.rows.map(row => ({ ...row, rowKey: row.key || `${row.date}|${row.campus}|${row.project}` })))
const pagination = computed(() => ({ current: data.value.page, pageSize: data.value.pageSize, total: data.value.total, showPageSize: false }))
const columns = [
  { colKey: 'date', title: '日期', width: 130 },
  { colKey: 'campus', title: '校区', width: 130 },
  { colKey: 'projectName', title: '项目', width: 120 },
  { colKey: 'quota', title: '名额', width: 90 },
  { colKey: 'occupied', title: '占用', width: 90 },
  { colKey: 'remaining', title: '剩余', width: 90 },
  { colKey: 'checkedIn', title: '已签到', width: 100 },
  { colKey: 'checkInRate', title: '签到率', width: 110 },
]
function filterChanged() { page.value = 1; void refresh() }
function changePage(value: { current: number }) { page.value = value.current; void refresh() }
const fullSummary = computed(() => data.value.summary)
</script>
<template>
  <div>
    <div class="page-heading">
      <div>
        <h1>项目名额与签到</h1>
        <p class="subtitle">按日期、项目与校区核对项目名额、占用、剩余与签到率；数据来自真实项目预约与签到记录。</p>
      </div>
    </div>
    <ResourceError :error="error" @retry="refresh" />
    <div class="toolbar">
      <t-select v-model="date" placeholder="全部日期" style="min-width: 160px" @change="filterChanged">
        <t-option value="" label="全部日期" />
        <t-option v-for="value in data.filters.dates" :key="value" :value="value" :label="value" />
      </t-select>
      <t-select v-model="project" placeholder="全部项目" style="min-width: 160px" @change="filterChanged">
        <t-option value="all" label="全部项目" />
        <t-option v-for="row in data.filters.projects" :key="row.code" :value="row.code" :label="row.name" />
      </t-select>
      <t-select  :value="campus" placeholder="全部校区" style="min-width: 150px" :disabled="campusOptions.length === 1 && !!collegeCampus" @change="setCampus">
        <t-option v-if="!collegeCampus" value="all" label="全部校区" />
        <t-option v-for="value in campusOptions" :key="value" :value="value" :label="value" />
      </t-select>
      <t-button variant="outline" :loading="loading" @click="refresh">刷新</t-button>
    </div>
    <t-descriptions :column="5" style="margin-bottom: 20px">
      <t-descriptions-item label="名额">{{ fullSummary.quota }}</t-descriptions-item>
      <t-descriptions-item label="占用">{{ fullSummary.occupied }}</t-descriptions-item>
      <t-descriptions-item label="剩余">{{ fullSummary.remaining }}</t-descriptions-item>
      <t-descriptions-item label="已签到">{{ fullSummary.checkedIn }}</t-descriptions-item>
      <t-descriptions-item label="签到率">
        <t-tag v-if="fullSummary.checkInRate === null" theme="warning" variant="light">无样本</t-tag>
        <span v-else>{{ fullSummary.checkInRate }}%</span>
      </t-descriptions-item>
    </t-descriptions>
    <div class="table-wrap">
      <t-table row-key="rowKey" :data="rows" :columns="columns" :loading="loading" hover :pagination="pagination" @page-change="changePage">
        <template #remaining="{ row }">
          <t-tag v-if="row.remaining === 0" theme="danger" variant="light">已满</t-tag>
          <span v-else>{{ row.remaining }}</span>
        </template>
        <template #checkInRate="{ row }">
          <t-tag v-if="row.checkInRate === null" theme="warning" variant="light">无样本</t-tag>
          <span v-else>{{ row.checkInRate }}%</span>
        </template>
      </t-table>
    </div>
    <t-empty v-if="!rows.length && !loading" description="当前筛选下暂无项目名额数据" />
    <p class="muted">签到率 = 已签到人数 ÷ 占用名额；占用为 0 时显示“无样本”，不显示 0%。占用口径为取消、超时、补位后的有效占用。</p>
  </div>
</template>
<style scoped>
.toolbar { display: flex; gap: 12px; flex-wrap: wrap; margin-bottom: 20px; align-items: center; }
.page-heading { margin-bottom: 20px; }
h1 { margin: 0 0 8px; }
.subtitle, .muted { color: var(--td-text-color-secondary); font-size: 13px; }
.muted { margin-top: 16px; }
</style>
