<script setup lang="ts">
import {defineAsyncComponent} from 'vue'
defineOptions({name:'CollegeStatisticsPage'})
defineEmits<{navigate:[value:string]}>()
const ReportsWorkspace=defineAsyncComponent(()=>import('./ReportsWorkspace.vue'))
</script>
<template><ReportsWorkspace college/></template>
