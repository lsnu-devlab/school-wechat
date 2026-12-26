<script setup lang="ts">
import RefreshButton from '../components/RefreshButton.vue'
defineOptions({ name: 'OverviewPage' })
import { computed, onActivated, watch } from 'vue'
import {
  CalendarIcon,
  UserIcon,
  CheckCircleIcon,
  ChartBarIcon,
  ChevronRightIcon,
} from 'tdesign-icons-vue-next'
import {managementService} from '../services/management'
import type { AdminSession } from '../services/admin'
import { useResource } from '../composables/resource'
import { stateText } from '../../../miniprogram/admin/labels'
import { toDateKey } from '../../../miniprogram/utils/booking-view'
import ResourceError from '../components/ResourceError.vue'
import { campusFilter } from '../composables/campus-filter'
const emit = defineEmits<{ navigate: [value: string] }>()
const { data, loading, error, refresh } = useResource(
  ()=>managementService.getOverview(campusFilter.value || undefined),
  {day:'',booked:0,signed:0,pending:0,pendingBatches:0,sessions:[] as AdminSession[],colleges:[] as {name:string;count:number}[]},
)
const today=computed(()=>data.value.day || toDateKey(Date.now()))
const metrics = computed(() => {
  return [
    {
      label: '今日预约人数',
      value: data.value.booked,
      detail: '按当天有效预约学生去重',
      icon: UserIcon,
    },
    {
      label: '今日累计签到',
      value: data.value.signed,
      detail: '扫码核验成功的人数',
      icon: CalendarIcon,
    },
    {
      label: '今日待签到',
      value: data.value.pending,
      detail: '已预约、尚未签到',
      icon: CheckCircleIcon,
    },
    {
      label: '待发布成绩批次',
      value: data.value.pendingBatches,
      detail: '核对无误后统一发布',
      icon: ChartBarIcon,
    },
  ]
})
const sessions=computed(()=>data.value.sessions)
const colleges=computed(()=>{const total=data.value.colleges.reduce((sum,r)=>sum+r.count,0);return data.value.colleges.map(r=>({...r,percentage:Math.round(r.count/Math.max(1,total)*100)}))})
const columns = [
  { colKey: 'title', title: '场次名称' },
  { colKey: 'date', title: '测试日期', width: 120 },
  { colKey: 'time', title: '测试时段', width: 125 },
  { colKey: 'capacity', title: '预约 / 容量', width: 110 },
  { colKey: 'state', title: '状态', width: 100 },
]
onActivated(refresh)
watch(campusFilter, () => { void refresh() })
</script>
<template>
  <div class="page-heading">
    <div>
      <h1>工作概览</h1>
      <p class="subtitle">{{ today }} · 掌握预约安排与现场测试进度</p>
    </div>
    <RefreshButton variant="outline" :loading="loading" @click="refresh"
      >刷新数据</RefreshButton
    >
  </div>
  <ResourceError :error="error" @retry="refresh" />
  <div class="stats-grid">
    <div v-for="metric in metrics" :key="metric.label" class="stat">
      <div class="stat-icon"><component :is="metric.icon" size="22" /></div>
      <div class="stat-label">{{ metric.label }}</div>
      <div class="stat-number">{{ metric.value }}</div>
      <div class="stat-detail">{{ metric.detail }}</div>
    </div>
  </div>
  <div class="split-grid">
    <section class="panel">
      <div class="panel-heading">
        <h2>近期测试场次</h2>
        <t-button
          variant="text"
          theme="primary"
          @click="emit('navigate', 'sessions')"
          >管理场次 <ChevronRightIcon
        /></t-button>
      </div>
      <div class="table-wrap">
        <t-table
          row-key="id"
          :data="sessions"
          :columns="columns"
          :loading="loading"
          hover
          ><template #time="{ row }"
            >{{ row.startTime }}–{{ row.endTime }}</template
          ><template #capacity="{ row }"
            ><span class="strong">{{ row.booked }}</span> /
            {{ row.capacity }}</template
          ><template #state="{ row }"
            ><t-tag
              variant="light"
              :theme="
                row.state === 'open'
                  ? 'primary'
                  : row.state === 'paused'
                    ? 'warning'
                    : 'default'
              "
              >{{ stateText[row.state as keyof typeof stateText] }}</t-tag
            ></template
          ></t-table
        >
      </div>
    </section>
    <section class="panel">
      <div class="panel-heading"><h2>常用操作</h2></div>
      <div class="quick-actions">
        <button @click="emit('navigate', 'sessions')">
          <CalendarIcon /><span
            >配置测试场次<small>日期、时段与预约容量</small></span
          ><ChevronRightIcon /></button
        ><button @click="emit('navigate', 'import')">
          <ChartBarIcon /><span
            >导入体测成绩<small>表格校验、核对与发布</small></span
          ><ChevronRightIcon /></button
        ><button @click="emit('navigate', 'students')">
          <UserIcon /><span
            >维护学生名单<small>导入名单、批量调整班级</small></span
          ><ChevronRightIcon />
        </button>
      </div>
    </section>
  </div>
  <section class="panel">
    <div class="panel-heading">
      <h2>预约学生学院分布</h2>
      <span class="muted">当前全部预约记录</span>
    </div>
    <div class="college-grid">
      <div v-for="college in colleges" :key="college.name">
        <div class="college-label">
          <span>{{ college.name }}</span><span>{{ college.count }} 人</span>
        </div>
        <t-progress
          :percentage="college.percentage"
          :label="false"
          color="var(--td-brand-color)"
        />
      </div>
      <t-empty v-if="!colleges.length" description="暂无预约记录" />
    </div>
  </section>
</template>
<style scoped>
.quick-actions {
  padding: 10px 24px;
}
.quick-actions button {
  display: flex;
  align-items: center;
  gap: 14px;
  border: 0;
  border-bottom: 1px solid var(--td-component-stroke);
  background: var(--td-bg-color-container);
  width: 100%;
  text-align: left;
  padding: 22px 0;
  color: var(--td-text-color-secondary);
}
.quick-actions button:last-child {
  border: 0;
}
.quick-actions span {
  flex: 1;
  color: var(--td-text-color-secondary);
  font-weight: 500;
}
.quick-actions small {
  display: block;
  font-size: 12px;
  color: var(--td-text-color-secondary);
  font-weight: 400;
  margin-top: 7px;
}
.college-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 40px;
  padding: 28px;
}
.college-label {
  display: flex;
  justify-content: space-between;
  font-size: 13px;
  margin-bottom: 15px;
  color: var(--td-text-color-secondary);
}
@media (max-width: 900px) {
  .college-grid {
    grid-template-columns: 1fr;
  }
}
</style>
