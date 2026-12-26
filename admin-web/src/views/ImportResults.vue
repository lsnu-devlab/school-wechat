<script setup lang="ts">
import { onActivated, onDeactivated } from 'vue'
onDeactivated(() => {
  detail.value = false
})
defineOptions({ name: 'ImportPage' })
import { computed, reactive, ref, watch } from 'vue'
import {
  UploadIcon,
  DownloadIcon,
  CheckCircleIcon,
} from 'tdesign-icons-vue-next'
import { adminService } from '../services/admin'
import type { ImportPreview, ResultRecord } from '../services/admin'
import { useMutation, useResource } from '../composables/resource'
import { managementService } from '../services/management'
import { downloadCsv, fileFromEvent } from '../utils/files'
import { csvHeaders } from '../../../miniprogram/admin/services/csv'
import { toDateKey } from '../../../miniprogram/utils/booking-view'
import ScoreDetail from '../components/ScoreDetail.vue'
import { useLeaveProtection } from '../composables/leave-protection'
const emit = defineEmits<{ navigate: [value: string] }>()
const { busy, actionError, run } = useMutation(),
  fileInput = ref<HTMLInputElement | null>(null)
const {data:rounds,error:roundError,refresh:refreshRounds}=useResource(()=>managementService.getRounds(),[] as import('../services/management').Round[])
onActivated(()=>{void refreshRounds()})
const meta = reactive({
    roundId: '',
    name: '',
    academicYear: '',
    date: toDateKey(Date.now()),
    // 成绩类型：import 普通成绩；retest 补测成绩（发布时覆盖同学生同轮次原成绩并写修订历史）。
    kind: 'import' as 'import' | 'retest',
  }),
  csv = ref(''),
  filename = ref(''),
  preview = ref<ImportPreview | null>(null),
  imported = ref(''),
  record = ref<ResultRecord | null>(null),
  detail = ref(false)
const submittedMeta = ref(JSON.stringify(meta))
useLeaveProtection(
  'import',
  () =>
    !!csv.value ||
    !!preview.value ||
    JSON.stringify(meta) !== submittedMeta.value,
  () => busy.value,
)
const rows = computed(
  () =>
    preview.value?.rows.map((row) => ({
      ...row,
      totalScore: row.record?.report.totalScore,
      grade: row.record?.report.grade,
    })) || [],
)
const columns = [
  { colKey: 'line', title: '行号', width: 75 },
  { colKey: 'studentNo', title: '学号', width: 150 },
  { colKey: 'name', title: '姓名', width: 110 },
  { colKey: 'totalScore', title: '总分', width: 90 },
  { colKey: 'result', title: '校验结果', width: 340 },
  { colKey: 'actions', title: '核对', width: 110 },
]
watch(
  () => [meta.name, meta.academicYear, meta.date, meta.roundId, meta.kind],
  () => {
    preview.value = null
    imported.value = ''
  },
  { flush: 'sync' },
)
function selectRound(value: unknown) {
  const round=rounds.value.find(item=>item.id===value)
  meta.academicYear=round?.academicYear || ''
}
async function choose(event: Event) {
  if (busy.value) return
  preview.value = null
  imported.value = ''
  csv.value = ''
  filename.value = ''
  await run(async () => {
    const file = await fileFromEvent(event)
    if (file) {
      csv.value = file.csv
      filename.value = file.name
      preview.value = await adminService.previewImport(file.csv, { ...meta })
    }
  })
}
async function validate() {
  preview.value = null
  await run(async () => {
    preview.value = await adminService.previewImport(csv.value, { ...meta })
  })
}
function download() {
  downloadCsv('体测成绩导入模板', [csvHeaders])
}
function showRecord(value: ResultRecord | null) {
  if (value) {
    record.value = value
    detail.value = true
  }
}
async function confirm() {
  const task = preview.value
  if (!task || task.invalid) return
  await run(async () => {
    const batch = await adminService.confirmImport(task.token)
    imported.value = batch.name
    preview.value = null
    csv.value = ''
    filename.value = ''
    submittedMeta.value = JSON.stringify(meta)
  })
}
</script>
<template>
  <div class="page-heading">
    <div>
      <h1>成绩导入</h1>
      <p class="subtitle">
        选择成绩表格，逐行校验并核对，确认导入后到成绩管理发布
      </p>
    </div>
    <t-button variant="outline" @click="download"
      ><template #icon><DownloadIcon /></template>下载导入模板</t-button
    >
  </div>
  <t-alert
    v-if="actionError"
    class="error-box"
    theme="error"
    :message="actionError"
  /><t-alert
    v-if="imported"
    class="error-box"
    theme="success"
    :message="imported + ' 已导入，尚未发布。'"
    ><template #operation
      ><t-button
        theme="primary"
        variant="text"
        @click="emit('navigate', 'results')"
        >前往成绩管理</t-button
      ></template
    ></t-alert
  >
  <div class="import-layout">
    <section class="panel">
      <div class="panel-body">
        <div class="step-label"><span>1</span>填写测试批次</div>
        <t-alert v-if="roundError" theme="error" :message="roundError" />
        <t-form label-align="top"
          ><t-form-item label="测试轮次" required-mark>
            <t-select v-model="meta.roundId" :disabled="busy" placeholder="请选择测试轮次" @change="selectRound">
              <t-option v-for="r in rounds" :key="r.id" :value="r.id" :label="r.name+' · '+r.academicYear+'（第'+r.sequence+'次）'" />
            </t-select>
          </t-form-item><t-form-item label="批次名称" required-mark
            ><t-input v-model="meta.name" :maxlength="50" :disabled="busy"
          /></t-form-item>
          <div class="form-grid">
            <t-form-item label="所属学年" required-mark
              ><t-input
                v-model="meta.academicYear"
                placeholder="选择轮次后自动填写"
                readonly /></t-form-item
            ><t-form-item label="测试日期" required-mark
              ><t-date-picker v-model="meta.date" :disabled="busy"
            /></t-form-item></div
        ><t-form-item label="补测成绩"><div class="kind-switch"><t-switch v-model="meta.kind" :custom-value="['retest', 'import']" :disabled="busy" /><span class="muted">{{ meta.kind === 'retest' ? '补测成绩：仅填写实测项目，其他项目留空。发布时逐项覆盖同一学生同轮次的原成绩并自动写覆盖记录；仅作补测成绩，不单独作为新成绩出现。' : '普通成绩：导入后新增一个成绩批次。' }}</span></div></t-form-item
        ></t-form>
        <div class="step-label" style="margin-top: 14px">
          <span>2</span>上传并校验成绩
        </div>
        <div class="upload-area">
          <UploadIcon size="34" style="color: var(--td-text-color-secondary)" />
          <div>上传 .xlsx 或 .csv 成绩表格</div>
          <span class="muted"
            >每次最多 500 条、1 MB；Excel 读取第一个工作表</span
          ><t-button theme="primary" :loading="busy" :disabled="!meta.roundId" @click="fileInput?.click()"
            >选择成绩文件</t-button
          ><span v-if="filename" class="filename">{{ filename }}</span
          ><input
            ref="fileInput"
            type="file"
            accept=".xlsx,.csv"
            @change="choose"
          />
        </div>
        <div v-if="csv && !preview" class="form-actions">
          <t-button :loading="busy" @click="validate"
            >重新校验当前文件</t-button
          >
        </div>
      </div>
    </section>
    <section class="panel rules-panel">
      <t-collapse :default-value="[]"
        ><t-collapse-panel value="rules" header="填表规范">
          <div class="instructions">
            <p>使用模板表头，学号按文本填写，保留前导零。</p>
            <p>
              性别填写“男”或“女”，测试当时的大学年级填写
              1—4；姓名和性别须与学生档案一致，历史年级按测试记录保留。
            </p>
            <p>
              身高、坐位体前屈、立定跳远用 cm；体重用 kg；肺活量用
              mL；跑步用秒。
            </p>
            <p>
              “力量”：男生填引体向上次数，女生填 1
              分钟仰卧起坐次数。“耐力跑”：男生填 1000 米，女生填 800
              米的整数秒。
            </p>
            <p>
              {{ meta.kind === 'retest'
                ? '仅填实测项目。未测项目留空以保留原成绩，请勿补零。'
                : '不留空、不补零。缺测、免测数据请另行核实。' }}
              测量值低于最低计分档时保留待核分。
            </p>
            <div class="import-note">
              <CheckCircleIcon /><span
                >校验全部通过才能导入，导入后仍需核对并发布。</span
              >
            </div>
          </div></t-collapse-panel
        ></t-collapse
      >
    </section>
  </div>
  <section v-if="preview" class="panel">
    <div class="panel-heading">
      <h2>校验结果</h2>
      <div class="actions">
        <t-tag theme="success" variant="light"
          >通过 {{ preview.valid }} 条</t-tag
        ><t-tag :theme="preview.invalid ? 'danger' : 'default'" variant="light"
          >错误 {{ preview.invalid }} 条</t-tag
        >
      </div>
    </div>
    <div class="table-wrap">
      <t-table
        row-key="line"
        :data="rows"
        :columns="columns"
        max-height="460"
        size="medium"
        ><template #totalScore="{ row }">{{ row.totalScore ?? '—' }}</template
        ><template #result="{ row }"
          ><span
            v-if="row.errors.length"
            style="color: var(--td-error-color)"
            >{{ row.errors.join('；') }}</span
          ><span
            v-else
            :class="row.totalScore === null ? 'muted' : 'primary'"
            >{{
              row.totalScore === null
                ? '格式通过 · 成绩待核分'
                : '校验通过 · ' + row.grade
            }}</span
          ></template
        ><template #actions="{ row }"
          ><t-button
            v-if="row.record"
            variant="text"
            theme="primary"
            @click="showRecord(row.record)"
            >单项成绩</t-button
          ></template
        ></t-table
      >
    </div>
    <div class="table-toolbar">
      <span>{{
        preview.invalid
          ? '请修正错误行后重新选择文件，整批导入不跳过错误行。'
          : '请核对学号、组别和各项目测量值。'
      }}</span><t-button
        theme="primary"
        :disabled="!!preview.invalid || !preview.valid"
        :loading="busy"
        @click="confirm"
        >确认导入 {{ preview.valid }} 条成绩</t-button
      >
    </div>
  </section>
  <ScoreDetail v-model:visible="detail" :record="record" />
</template>
<style scoped>
.import-layout {
  display: flex;
  flex-direction: column;
}
.rules-panel {
  order: -1;
}
.instructions {
  padding: 12px 24px 24px;
  font-size: 13px;
  color: var(--td-text-color-secondary);
  line-height: 1.9;
}
.instructions p {
  padding-bottom: 12px;
  border-bottom: 1px solid var(--td-component-stroke);
}
.import-note {
  display: flex;
  gap: 10px;
  color: var(--td-text-color-secondary);
  align-items: center;
  background: var(--td-brand-color-light);
  padding: 15px;
  border-radius: 8px;
  margin-top: 20px;
}
.kind-switch { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.kind-switch .muted { color: var(--td-text-color-secondary); font-size: 13px; }</style>
