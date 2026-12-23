<script setup lang="ts">
import { computed, onDeactivated, ref } from 'vue'
import { CloudServiceError } from '../services/cloud-client'
import { emergencyCancellationService, type EmergencyPreview as Preview, type AdminSession } from '../services/admin'
import { useMutation } from '../composables/resource'
import { CAMPUSES } from '../../../shared/campus'

type Mode = 'selected' | 'campus'
const props=defineProps<{sessions:AdminSession[]}>()
const emit=defineEmits<{done:[]}>()
const mode=ref<Mode>('selected'),visible=ref(false), reason=ref(''), campus=ref(''), day=ref(''), preview=ref<Preview|null>(null)
const chosen=ref<AdminSession[]>([]), requestId=ref(''), result=ref('')
const {busy,actionError,run}=useMutation()
const ready=computed(()=>mode.value==='campus'?!!campus.value&&!!day.value:chosen.value.length>0)
const confirmButton=computed(()=>({content:preview.value?'确认停办':'预览影响',theme:preview.value?'danger' as const:'primary' as const,disabled:busy.value||!reason.value.trim()||!ready.value}))
function open(next:Mode){
  mode.value=next
  chosen.value=[...props.sessions]
  preview.value=null
  reason.value=''
  campus.value=''
  day.value=''
  result.value=''
  actionError.value=''
  visible.value=true
}
onDeactivated(()=>{visible.value=false})
function selection(){
  return mode.value==='campus'
    ? {campus:campus.value,date:day.value}
    : {sessionIds:chosen.value.map(s=>s.id)}
}
async function submit(){
  const input={...selection(),reason:reason.value.trim()}
  if(!input.reason||!ready.value)return
  if(!preview.value){
    await run(async()=>{
      preview.value=await emergencyCancellationService.preview(input)
      requestId.value=crypto.randomUUID()
    })
    return
  }
  const token=preview.value.token
  const ok=await run(async()=>{
    try{
      const r=await emergencyCancellationService.confirm({...input,token,requestId:requestId.value})
      result.value=`已停办 ${r.sessionCount} 个场次，取消 ${r.bookingCount} 条预约。`
    }catch(e){
      if(e instanceof CloudServiceError && e.code==='VERSION_CONFLICT')preview.value=null
      throw e
    }
  })
  if(ok){visible.value=false;emit('done')}
}
</script>
<template>
  <t-button theme="danger" variant="outline" :disabled="!sessions.length" @click="open('selected')">停办选中场次</t-button>
  <t-button theme="danger" variant="text" @click="open('campus')">按校区停办</t-button>
  <span v-if="result" role="status">{{result}}</span>
  <t-dialog :visible="visible" :header="mode==='campus'?'按校区范围停办场次':'停办场次并取消预约'" :confirm-btn="confirmButton" :confirm-loading="busy"
    :close-on-overlay-click="false" @close="!busy && (visible=false)" @confirm="submit">
    <template v-if="mode==='campus'">
      <t-form label-align="top">
        <t-form-item label="停办校区" required-mark>
          <t-select v-model="campus" placeholder="请选择校区" :disabled="busy || !!preview">
            <t-option v-for="item in CAMPUSES" :key="item" :value="item" :label="item" />
          </t-select>
        </t-form-item>
        <t-form-item label="停办日期" required-mark>
          <t-date-picker v-model="day" placeholder="选择停办日期" :disabled="busy || !!preview" clearable />
        </t-form-item>
      </t-form>
      <p class="muted">将停办所选校区该日期的开放或暂停场次，并取消其中的待签到预约；其他校区、其他日期及已签到记录不受影响。</p>
    </template>
    <template v-else>
      <p v-for="s in chosen" :key="s.id">{{s.date}} {{s.startTime}} · {{s.title}}</p>
    </template>
    <t-form label-align="top"><t-form-item label="停办原因（学生可见）" required-mark>
      <t-textarea v-model="reason" :maxlength="200" :disabled="busy || !!preview" placeholder="例如：场地维修"/>
    </t-form-item></t-form>
    <t-alert v-if="preview" theme="warning" :message="`将取消 ${preview.bookingCount} 条待签到预约，通知 ${preview.studentCount} 名学生重新预约。已签到记录保留。`"/>
    <t-alert v-if="actionError" theme="error" :message="actionError"/>
  </t-dialog>
</template>
<style scoped>
.muted{color:var(--td-text-color-secondary);font-size:13px;line-height:1.6;margin:0 0 12px}
</style>
