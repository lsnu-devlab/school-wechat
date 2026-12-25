<script setup lang="ts">
import {ref} from 'vue'
import Statistics from './Statistics.vue'
import StudentScores from './StudentScores.vue'
import ProjectUsage from './ProjectUsage.vue'
defineOptions({name:'CollegeStatisticsPage'})
defineEmits<{navigate:[value:string]}>()
const tab=ref('summary')
</script>
<template><t-tabs v-model="tab" style="margin-bottom:24px"><t-tab-panel value="summary" label="本院统计报表"/><t-tab-panel value="details" label="完整体质数据与导出"/><t-tab-panel value="usage" label="项目名额与签到"/></t-tabs><KeepAlive><Statistics v-if="tab==='summary'"/><StudentScores v-else-if="tab==='details'"/><ProjectUsage v-else-if="tab==='usage'"/></KeepAlive></template>
