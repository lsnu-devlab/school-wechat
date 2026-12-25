<script setup lang="ts">
import {computed, ref} from 'vue'
import Statistics from './Statistics.vue'
import StudentScores from './StudentScores.vue'
import ProjectUsage from './ProjectUsage.vue'
import {access} from '../services/auth'
defineOptions({name:'StatisticsPage'})
defineProps<{college?:boolean}>()
defineEmits<{navigate:[value:string]}>()
const tab=ref('summary')

// 项目名额与签到统计（#75）：学校管理员与具备 reports.view 的学院账号可见；数据来自真实项目预约与签到。
const canUsage=computed(()=>access.value?.level==='school'||(access.value?.level==='college'&&access.value.permissions.includes('reports.view')))
</script>
<template>
 <t-tabs v-model="tab" style="margin-bottom:24px">
  <t-tab-panel value="summary" :label="college?'本院统计报表':'总体报表'"/>
  <t-tab-panel v-if="!college" value="single" label="单项分析"/>
  <t-tab-panel v-if="!college" value="history" label="历年对比"/>
  <t-tab-panel value="details" :label="college?'完整体质数据与导出':'学生明细'"/>
  <t-tab-panel v-if="canUsage" value="usage" label="项目名额与签到"/>
 </t-tabs>
 <KeepAlive>
  <StudentScores v-if="tab==='details'"/>
  <ProjectUsage v-else-if="tab==='usage'"/>
  <Statistics v-else :key="tab" :mode="tab"/>
 </KeepAlive>
</template>
