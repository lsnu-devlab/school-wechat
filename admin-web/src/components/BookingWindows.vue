<script setup lang="ts">
import { onMounted, reactive, ref, watch } from 'vue'
import { CAMPUSES } from '../../../shared/campus'
import type { BookingWindow } from '../../../shared/booking-windows'
import { formatShanghaiDateTime } from '../../../miniprogram/utils/booking-view'
import { bookingWindowAdmin } from '../services/booking-windows'
import type { Round } from '../services/management'
import { useMutation, useResource } from '../composables/resource'
import {campusFilter} from '../composables/campus-filter'
import ResourceError from './ResourceError.vue'

const props = defineProps<{ rounds: Round[] }>()
const emit = defineEmits<{ addChild: [value: BookingWindow] }>()
const page = ref(1)
const { data, loading, error, refresh } = useResource(() => bookingWindowAdmin.page(page.value,campusFilter.value), {items: [] as BookingWindow[], total: 0})
const { busy, actionError, run } = useMutation()
const visible = ref(false)
const editing = ref<BookingWindow | null>(null)
const form = reactive({ title: '', roundId: '', campus: '', startAt: '', endAt: '', bookingDeadline: '', capacity: 30, state: 'open' as 'open' | 'closed' })
const columns = [
  {colKey:'title',title:'一级场次'}, {colKey:'time',title:'日期 / 时段'},
  {colKey:'campus',title:'校区'}, {colKey:'capacity',title:'已约 / 总名额'},
  {colKey:'state',title:'状态'}, {colKey:'actions',title:'操作',width:220},
]
function open(row?: BookingWindow) {
  actionError.value = ''
  editing.value = row || null
  Object.assign(form, row ? {
    ...row, startAt: formatShanghaiDateTime(row.startAt), endAt: formatShanghaiDateTime(row.endAt),
    bookingDeadline: formatShanghaiDateTime(row.bookingDeadline),
  } : {
    title: '', roundId: props.rounds.length===1?props.rounds[0]!.id:'', campus: '',
    startAt: '', endAt: '', bookingDeadline: '', capacity: 30, state: 'open',
  })
  visible.value = true
}
async function save() {
  const {title,roundId,campus,startAt,endAt,bookingDeadline,capacity,state}=form
  if (!title || !roundId || !campus || !startAt || !endAt || !bookingDeadline) {
    actionError.value = '请填写场次、日期、时间和预约截止'
    return
  }
  if (await run(() => bookingWindowAdmin.save({
    title,roundId,campus,startAt,endAt,bookingDeadline,capacity,state,
    ...(editing.value?{id:editing.value.id,version:editing.value.version}:{}),
  }))) {
    visible.value = false
    await refresh()
  }
}
watch(campusFilter,()=>{page.value=1;void refresh()})
defineExpose({open})
onMounted(refresh)
</script>

<template>
  <section class="panel">
    <div class="toolbar">
      <h2>一级场次</h2>
      <t-button theme="primary" @click="open()">新建一级场次</t-button>
    </div>
    <ResourceError :error="error" @retry="refresh" />
    <t-table row-key="id" :columns="columns" :data="data.items" :loading="loading" empty="暂无一级场次">
      <template #time="{ row }">{{ formatShanghaiDateTime(row.startAt) }}–{{ formatShanghaiDateTime(row.endAt).slice(-5) }}</template>
      <template #capacity="{ row }">{{ row.capacity - row.remaining }} / {{ row.capacity }}</template>
      <template #state="{ row }">{{ row.state === 'open' ? '开放' : '关闭' }}</template>
      <template #actions="{ row }">
        <t-button size="small" variant="text" @click="open(row)">编辑</t-button>
        <t-button size="small" variant="text" theme="primary" @click="emit('addChild', row)">添加项目时段</t-button>
      </template>
    </t-table>
    <t-pagination v-if="data.total > 20" :current="page" :total="data.total" :page-size="20" :page-size-options="[]"
      @current-change="page=$event;refresh()" />
    <t-dialog v-model:visible="visible" :header="editing ? '编辑一级场次' : '新建一级场次'"
      :confirm-btn="{ content:'保存', loading:busy }" @confirm="save">
      <ResourceError :error="actionError" />
      <t-form label-align="top">
        <t-form-item label="场次名称"><t-input v-model="form.title" :maxlength="50" /></t-form-item>
        <t-form-item label="轮次"><t-select v-model="form.roundId"><t-option v-for="r in rounds" :key="r.id" :label="r.name" :value="r.id" /></t-select></t-form-item>
        <t-form-item label="校区"><t-select v-model="form.campus"><t-option v-for="c in CAMPUSES" :key="c" :label="c" :value="c" /></t-select></t-form-item>
        <t-form-item label="开始时间"><t-date-picker v-model="form.startAt" enable-time-picker format="YYYY-MM-DD HH:mm" /></t-form-item>
        <t-form-item label="结束时间"><t-date-picker v-model="form.endAt" enable-time-picker format="YYYY-MM-DD HH:mm" /></t-form-item>
        <t-form-item label="一级预约截止"><t-date-picker v-model="form.bookingDeadline" enable-time-picker format="YYYY-MM-DD HH:mm" /></t-form-item>
        <t-form-item label="总名额"><t-input-number v-model="form.capacity" :min="1" :max="1000" :decimal-places="0" /></t-form-item>
        <t-form-item label="状态"><t-select v-model="form.state"><t-option label="开放" value="open" /><t-option label="关闭一级预约" value="closed" /></t-select></t-form-item>
      </t-form>
    </t-dialog>
  </section>
</template>

<style scoped>
.toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
.toolbar h2 { margin: 0; font-size: 18px; }
</style>
