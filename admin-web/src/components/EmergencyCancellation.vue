<script setup lang="ts">
import { computed, onDeactivated, ref } from 'vue'
import { CloudServiceError } from '../services/cloud-client'
import { emergencyCancellationService, type EmergencyPreview as Preview, type AdminSession } from '../services/admin'
import { useMutation } from '../composables/resource'
import { emergencyCancellationSessionLimit } from '../../../shared/booking'

const props=defineProps<{sessions:AdminSession[];campus?:string}>()
const emit=defineEmits<{done:[]}>()
const visible=ref(false), reason=ref(''), preview=ref<Preview|null>(null)
const chosen=ref<AdminSession[]>([]), requestId=ref(''), result=ref('')
const {busy,actionError,run}=useMutation()
const overLimit=computed(()=>props.sessions.length>emergencyCancellationSessionLimit)
const confirmButton=computed(()=>({content:preview.value?'确认停办':'预览影响',theme:preview.value?'danger' as const:'primary' as const,disabled:busy.value||!reason.value.trim()||!chosen.value.length}))
function open(){
  if(overLimit.value)return
  chosen.value=[...props.sessions]
  preview.value=null
  reason.value=''
  result.value=''
  actionError.value=''
  visible.value=true
}
onDeactivated(()=>{visible.value=false})
function input(){
  return {
    sessionIds:chosen.value.map(s=>s.id),
    ...(props.campus?{campus:props.campus}:{}),
    reason:reason.value.trim(),
  }
}
async function submit(){
  const body=input()
  if(!body.reason||!body.sessionIds.length)return
  if(!preview.value){
    await run(async()=>{
      preview.value=await emergencyCancellationService.preview(body)
      requestId.value=crypto.randomUUID()
    })
    return
  }
  const token=preview.value.token
  const ok=await run(async()=>{
    try{
      const r=await emergencyCancellationService.confirm({...body,token,requestId:requestId.value})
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
  <t-button theme="danger" variant="outline" :disabled="!sessions.length||overLimit" @click="open">停办选中场次</t-button>
  <span v-if="overLimit" role="alert">单次最多停办 {{emergencyCancellationSessionLimit}} 个场次，请减少所选场次。</span>
  <span v-if="result" role="status">{{result}}</span>
  <t-dialog :visible="visible" :header="campus ? `按${campus}范围停办场次` : '停办场次并取消预约'" :confirm-btn="confirmButton" :confirm-loading="busy"
    :close-on-overlay-click="false" @close="!busy && (visible=false)" @confirm="submit">
    <p v-if="campus" class="scope">停办范围：{{campus}} · 已选 {{chosen.length}} 个场次</p>
    <details v-if="campus && chosen.length>5" class="scope-list"><summary>查看已选场次</summary><p v-for="s in chosen" :key="s.id">{{s.date}} {{s.startTime}} · {{s.title}}</p></details>
    <template v-else><p v-for="s in chosen" :key="s.id">{{s.date}} {{s.startTime}} · {{s.title}}</p></template>
    <t-form label-align="top"><t-form-item label="停办原因（学生可见）" required-mark>
      <t-textarea v-model="reason" :maxlength="200" :disabled="busy || !!preview" placeholder="例如：场地维修"/>
    </t-form-item></t-form>
    <t-alert v-if="preview" theme="warning" :message="`将取消 ${preview.bookingCount} 条待签到预约，通知 ${preview.studentCount} 名学生重新预约。已签到记录保留。`"/>
    <t-alert v-if="actionError" theme="error" :message="actionError"/>
  </t-dialog>
</template>
<style scoped>
.scope{font-weight:600;margin:0 0 12px}.scope-list{margin-bottom:12px}.scope-list summary{cursor:pointer;color:var(--td-brand-color);margin-bottom:8px}
</style>
