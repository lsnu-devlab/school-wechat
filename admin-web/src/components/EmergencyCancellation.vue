<script setup lang="ts">
import { computed, onDeactivated, ref } from 'vue'
import { CloudServiceError } from '../services/cloud-client'
import { emergencyCancellationService, type EmergencyPreview as Preview, type AdminSession } from '../services/admin'
import { useMutation } from '../composables/resource'

const props=defineProps<{sessions:AdminSession[]}>()
const emit=defineEmits<{done:[]}>()
const visible=ref(false), reason=ref(''), preview=ref<Preview|null>(null)
const chosen=ref<AdminSession[]>([]), requestId=ref(''), result=ref('')
const {busy,actionError,run}=useMutation()
const confirmButton=computed(()=>({content:preview.value?'确认停办':'预览影响',theme:preview.value?'danger' as const:'primary' as const,disabled:busy.value||!reason.value.trim()}))
function open(){
  chosen.value=[...props.sessions]
  preview.value=null
  reason.value=''
  result.value=''
  actionError.value=''
  visible.value=true
}
onDeactivated(()=>{visible.value=false})
async function submit(){
  const input={sessionIds:chosen.value.map(s=>s.id),reason:reason.value.trim()}
  if(!input.reason||!input.sessionIds.length)return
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
  <t-button theme="danger" variant="outline" :disabled="!sessions.length" @click="open">停办选中场次</t-button>
  <span v-if="result" role="status">{{result}}</span>
  <t-dialog :visible="visible" header="停办场次并取消预约" :confirm-btn="confirmButton" :confirm-loading="busy"
    :close-on-overlay-click="false" @close="!busy && (visible=false)" @confirm="submit">
    <p v-for="s in chosen" :key="s.id">{{s.date}} {{s.startTime}} · {{s.title}}</p>
    <t-form label-align="top"><t-form-item label="停办原因（学生可见）" required-mark>
      <t-textarea v-model="reason" :maxlength="200" :disabled="busy || !!preview" placeholder="例如：场地维修"/>
    </t-form-item></t-form>
    <t-alert v-if="preview" theme="warning" :message="`将取消 ${preview.bookingCount} 条待签到预约，通知 ${preview.studentCount} 名学生重新预约。已签到记录保留。`"/>
    <t-alert v-if="actionError" theme="error" :message="actionError"/>
  </t-dialog>
</template>
