<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import ResourceError from '../components/ResourceError.vue'
import { managementService } from '../services/management'
import { access } from '../services/auth'
import { useResource } from '../composables/resource'
import type { RetestCoveragePage, RetestCoverageRow, RetestCoverageChange } from '../../../shared/administration'

defineOptions({ name: 'RetestCoveragePage' })
const empty: RetestCoveragePage = { items: [], total: 0, page: 1, pageSize: 20, filters: { dates: [], projects: [] } }
const date = ref('')
const project = ref('all')
const search = ref('')
const appliedSearch = ref('')
const page = ref(1)
const isCollege = computed(() => access.value?.level === 'college')

const { data, loading, error, refresh } = useResource(
  () => managementService.getRetestCoveragePage({
    page: page.value, pageSize: 20,
    ...(date.value ? { date: date.value } : {}),
    ...(project.value === 'all' ? {} : { project: project.value }),
    ...(appliedSearch.value ? { search: appliedSearch.value } : {}),
  }),
  empty,
)
onMounted(() => { void refresh() })

const rows = computed(() => data.value.items.map(row => ({ ...row, rowKey: row.id })))
const pagination = computed(() => ({ current: data.value.page, pageSize: data.value.pageSize, total: data.value.total, showPageSize: false }))
const columns = [
  { colKey: 'occurredAt', title: '覆盖时间', width: 165 },
  { colKey: 'student', title: '学生', width: 165 },
  { colKey: 'class', title: '学院 / 班级', width: 190 },
  { colKey: 'changed', title: '变更项目（前 → 后）', width: 330 },
  { colKey: 'total', title: '总分（前 → 后）', width: 150 },
  { colKey: 'actor', title: '操作人', width: 110 },
  { colKey: 'reason', title: '原因', width: 190 },
]
function filterChanged() { page.value = 1; void refresh() }
function searchChanged() { appliedSearch.value = search.value.trim(); filterChanged() }
function changePage(value: { current: number }) { page.value = value.current; void refresh() }
function numberText(value: number | null) { return value === null || value === undefined ? '—' : String(value) }
function changeText(change: RetestCoverageChange) {
  const before = `${numberText(change.beforeValue)}${change.beforeScore === null ? '' : '（' + numberText(change.beforeScore) + '分）'}`
  const after = `${numberText(change.afterValue)}${change.afterScore === null ? '' : '（' + numberText(change.afterScore) + '分）'}`
  return `${change.name}：${before} → ${after}`
}
function timeText(row: RetestCoverageRow) {
  const date = new Date(row.occurredAt)
  if (Number.isNaN(date.getTime())) return row.occurredAt
  return date.toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' })
}
</script>
<template>
  <div>
    <div class="page-heading">
      <div>
        <h1>成绩覆盖记录</h1>
        <p class="subtitle">
          {{ isCollege ? '本院学生补测成绩发布后自动覆盖原成绩的修订记录（前后值、操作人、时间、原因）。' : '补测成绩发布后自动覆盖原成绩的修订记录（前后值、操作人、时间、原因），可与成绩修订历史对照。' }}
        </p>
      </div>
    </div>
    <ResourceError :error="error" @retry="refresh" />
    <div class="toolbar">
      <t-input v-model="search" clearable placeholder="搜索姓名或学号" style="width: 200px" @enter="searchChanged" @clear="searchChanged" />
      <t-button variant="outline" @click="searchChanged">查询</t-button>
      <t-select v-model="date" placeholder="全部覆盖日期" style="min-width: 170px" @change="filterChanged">
        <t-option value="" label="全部覆盖日期" />
        <t-option v-for="value in data.filters.dates" :key="value" :value="value" :label="value" />
      </t-select>
      <t-select v-model="project" placeholder="全部变更项目" style="min-width: 170px" @change="filterChanged">
        <t-option value="all" label="全部变更项目" />
        <t-option v-for="row in data.filters.projects" :key="row.code" :value="row.code" :label="row.name" />
      </t-select>
      <t-button variant="outline" :loading="loading" @click="refresh">刷新</t-button>
    </div>
    <div class="table-toolbar">
      <span>共 {{ data.total }} 条覆盖记录</span>
      <span>补测成绩发布时自动写入修订历史（来源：补测覆盖）</span>
    </div>
    <div class="table-wrap">
      <t-table row-key="rowKey" :data="rows" :columns="columns" :loading="loading" hover :pagination="pagination" @page-change="changePage">
        <template #occurredAt="{ row }">
          <div>{{ timeText(row) }}</div>
          <div class="muted">{{ row.batchName }}</div>
        </template>
        <template #student="{ row }">
          <div class="strong">{{ row.student.name }}</div>
          <div class="muted">{{ row.student.studentNo }}</div>
        </template>
        <template #class="{ row }">
          <div>{{ row.student.college }}</div>
          <div class="muted">{{ row.student.className }}</div>
        </template>
        <template #changed="{ row }">
          <div v-if="!row.changed.length" class="muted">无项目变化</div>
          <div v-for="change in row.changed" :key="change.code">{{ changeText(change) }}</div>
          <div class="muted">原成绩日期：{{ row.testDate || '—' }}</div>
        </template>
        <template #total="{ row }">
          <span>{{ numberText(row.totalBefore) }} → {{ numberText(row.totalAfter) }}</span>
          <div class="muted">{{ row.gradeBefore }} → {{ row.gradeAfter }}</div>
        </template>
      </t-table>
    </div>
    <t-empty v-if="!rows.length && !loading" description="当前筛选下暂无成绩覆盖记录" />
    <p class="muted">覆盖规则：补测成绩发布后逐项覆盖同一学生原成绩并重新计分；原成绩、新成绩、操作人、时间与原因保留在修订历史（source=retest）。占用/签到等运营统计仍按真实预约数据。</p>
  </div>
</template>
<style scoped>
.toolbar { display: flex; gap: 12px; flex-wrap: wrap; margin-bottom: 16px; align-items: center; }
.page-heading { margin-bottom: 20px; }
h1 { margin: 0 0 8px; }
.subtitle, .muted { color: var(--td-text-color-secondary); font-size: 13px; }
.muted { margin-top: 2px; }
.table-toolbar { display: flex; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 12px; color: var(--td-text-color-secondary); font-size: 13px; }
</style>
