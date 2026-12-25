<script setup lang="ts">
import {computed,onActivated,reactive,ref,watch} from 'vue'
import {use} from 'echarts/core'
import {LineChart,BarChart,PieChart,HeatmapChart,RadarChart,BoxplotChart} from 'echarts/charts'
import {CanvasRenderer} from 'echarts/renderers'
import {GridComponent,TooltipComponent,LegendComponent,ToolboxComponent,VisualMapComponent} from 'echarts/components'
import VChart from 'vue-echarts'
import {managementService as api} from '../services/management'
import {useResource} from '../composables/resource'
import ResourceError from '../components/ResourceError.vue'
import {access,schoolAccess} from '../services/auth'
import {campusFilter} from '../composables/campus-filter'
import {useMutation} from '../composables/resource'
import {downloadXlsxWorkbook} from '../utils/files'
import {statisticsCharts,projectNames,projectUnits} from '../reports/statistics-charts'
import type {StatisticsQuery,StatisticsResult,StatisticsCharts} from '../../../shared/statistics'
defineOptions({name:'StatisticsPage'})
const props=defineProps<{mode?:string}>()
defineEmits<{navigate:[value:string]}>()
use([PieChart,LineChart,BarChart,HeatmapChart,RadarChart,BoxplotChart,CanvasRenderer,GridComponent,TooltipComponent,LegendComponent,ToolboxComponent,VisualMapComponent])
const showCharts=props.mode!=='history',chartPage=ref(1)
const query=reactive<StatisticsQuery>({group:props.mode==='history'?'year':schoolAccess.value?'college':'className',page:1,pageSize:20,chartSex:'male',chartGradeGroup:'lower',...(props.mode==='single'?{itemCode:'vital'}:{}),campus:campusFilter.value||undefined})
const applied=ref<StatisticsQuery>({...query})
const empty={name:'全部',count:0,scored:0,passed:0,excellent:0,passRate:null,excellentRate:null}
const {data,loading,error,refresh}=useResource(()=>api.getStatistics({...applied.value,page:query.page,includeCharts:showCharts,chartPage:chartPage.value,chartPageSize:20}),{years:[],summary:empty,groups:[],trend:[],weak:[]} as StatisticsResult)
const {data:colleges,error:collegeError,refresh:loadColleges}=useResource(()=>schoolAccess.value?api.getColleges():Promise.resolve([]),[] as import('../../../shared/colleges').College[])
const names:Record<string,string>={height:'身高',weight:'体重',vital:'肺活量',sprint:'50米跑',reach:'坐位体前屈',jump:'立定跳远',pullup:'引体向上',situp:'仰卧起坐',run800:'800米跑',run1000:'1000米跑'}
const trend=computed(()=>({tooltip:{trigger:'axis'},legend:{top:0,data:['合格率','优秀率']},toolbox:{feature:{saveAsImage:{title:'保存图片'}}},grid:{containLabel:true,left:12,right:24,top:52,bottom:32},xAxis:{type:'category',data:data.value.trend.map(r=>r.name)},yAxis:{type:'value',min:0,max:100,axisLabel:{formatter:'{value}%'}},series:[{name:'合格率',type:'line',symbolSize:8,data:data.value.trend.map(r=>r.passRate)},{name:'优秀率',type:'line',symbolSize:8,data:data.value.trend.map(r=>r.excellentRate)}]}))
const weak=computed(()=>({tooltip:{trigger:'axis'},grid:{containLabel:true,left:12,right:24,top:52,bottom:32},xAxis:{type:'value',max:100,axisLabel:{formatter:'{value}%'}},yAxis:{type:'category',inverse:true,data:data.value.weak.map(r=>names[r.name]||r.name)},series:[{name:'单项不及格率',type:'bar',data:data.value.weak.map(r=>r.rate),itemStyle:{color:'#e37318'}}]}))
const composition=computed(()=>({tooltip:{trigger:'item'},legend:{bottom:0},series:[{type:'pie',radius:['42%','68%'],center:['50%','44%'],data:[{name:'优秀',value:data.value.summary.excellent},{name:'合格（不含优秀）',value:data.value.summary.passed-data.value.summary.excellent},{name:'不合格',value:data.value.summary.scored-data.value.summary.passed},{name:'未计分',value:data.value.summary.count-data.value.summary.scored}]}]}))
const groupedChart=computed(()=>({tooltip:{trigger:'axis'},legend:{top:0},grid:{containLabel:true,left:20,right:24,top:52,bottom:35},xAxis:{type:'category',data:data.value.groups.map(r=>r.name),axisLabel:{rotate:20}},yAxis:{type:'value',min:0,max:100,axisLabel:{formatter:'{value}%'}},series:[{name:'合格率',type:'bar',data:data.value.groups.map(r=>r.passRate)},{name:'优秀率',type:'bar',data:data.value.groups.map(r=>r.excellentRate)}]}))
const columns=[{colKey:'name',title:'分组'},{colKey:'count',title:'成绩记录数'},{colKey:'scored',title:'有效计分数'},{colKey:'passed',title:'合格数'},{colKey:'excellent',title:'优秀数'},{colKey:'passRate',title:'合格率（%）'},{colKey:'excellentRate',title:'优秀率（%）'}]
const visuals=computed(()=>statisticsCharts(data.value.charts))
const chartScope=computed(()=>{const c=data.value.charts?.cohort;return c?`${c.year}—${c.year+1} · ${c.sex==='male'?'男生':'女生'} · ${c.gradeGroup==='lower'?'大一大二组':'大三大四组'} · ${c.scoringVersion}`:'当前筛选下没有可比较数据'})
function applyFilters(){query.page=1;chartPage.value=1;applied.value={...query};void refresh()}
watch(campusFilter,()=>{query.campus=campusFilter.value||undefined;applyFilters()})
const {busy,actionError,run}=useMutation()
const canExport=computed(()=>schoolAccess.value||access.value?.permissions.includes('reports.export'))
async function exportRows(){await run(async()=>{
 const snapshot={...applied.value},rows=[]
 for(let page=1;;page++){const r=await api.getStatistics({...snapshot,page,pageSize:100,includeCharts:false},true);rows.push(...r.groups);if(rows.length>=(r.groupTotal||0)||!r.groups.length)break}
 const sheets:{name:string;rows:(string|number|null|undefined)[][]}[]=[{name:'体质数据',rows:[columns.map(c=>c.title),...rows.map(r=>[r.name,r.count,r.scored,r.passed,r.excellent,r.passRate,r.excellentRate])]}]
 if(showCharts){
  const colleges:StatisticsCharts['colleges']=[],seen=new Set<string>();let cohort:StatisticsCharts['cohort']=null,expected:number|null=null
  for(let chartPage=1;;chartPage++){
   const r=(await api.getStatistics({...snapshot,page:1,pageSize:1,chartPage,chartPageSize:100,includeCharts:true},true)).charts
   if(!r)throw new Error('图表接口未更新，请刷新后重试')
   if(expected!==null&&(r.totalColleges!==expected||JSON.stringify(cohort)!==JSON.stringify(r.cohort)))throw new Error('图表数据已变化，请重新导出')
   expected=r.totalColleges;cohort=r.cohort
   for(const row of r.colleges){if(seen.has(row.name))throw new Error('图表数据已变化，请重新导出');seen.add(row.name);colleges.push(row)}
   if(colleges.length>=expected)break;if(!r.colleges.length)throw new Error('图表数据已变化，请重新导出')
  }
  const c=cohort,scope=c?[`${c.year}—${c.year+1}`,c.sex==='male'?'男':'女',c.gradeGroup==='lower'?'大一大二':'大三大四',c.scoringVersion]:['','','','']
  const prefix=['学年','性别','年级评分组','标准版本','学院','项目']
  sheets.push({name:'学院项目热力图',rows:[[...prefix,'有效计分数','不及格数','不及格率（%）'],...colleges.flatMap(college=>college.items.map(i=>[...scope,college.name,projectNames[i.code],i.scored,i.failed,i.failureRate]))]})
  sheets.push({name:'能力得分雷达图',rows:[[...prefix,'有效计分数','平均得分'],...colleges.flatMap(college=>college.items.map(i=>[...scope,college.name,projectNames[i.code],i.scored,i.averageScore]))]})
  const item=String(snapshot.itemCode||'vital')
  sheets.push({name:'原始值箱线图',rows:[[...prefix,'单位','有效测量数','最小值','P25','中位数','P75','最大值'],...colleges.map(college=>{const i=college.items.find(i=>i.code===item);return[...scope,college.name,projectNames[item],projectUnits[item],i?.measured||0,...(i?.box||[null,null,null,null,null])]})]})
 }
 await downloadXlsxWorkbook('体测统计报表',sheets)
})}
onActivated(()=>{void refresh();void loadColleges()})
</script>
<template>
 <div class="page-heading"><div><h1>体测统计</h1><p class="subtitle">体测合格率、优秀率与薄弱项目分析</p></div><t-button v-if="canExport" :loading="busy" :disabled="loading || !!error || !data.groups.length" @click="exportRows">导出报表</t-button></div>
 <ResourceError :error="actionError"/><ResourceError :error="error" @retry="refresh"/><ResourceError :error="collegeError" @retry="loadColleges"/>
 <section class="panel"><div class="toolbar"><t-select v-if="props.mode==='single'" v-model="query.itemCode"><t-option v-for="(name,id) in names" v-show="!['height','weight'].includes(id)" :key="id" :value="id" :label="name"/></t-select>
 <t-select v-model="query.year" clearable placeholder="全部学年"><t-option v-for="year in data.years" :key="year" :value="year" :label="year+'—'+(year+1)"/></t-select>
 <t-select v-if="schoolAccess" v-model="query.college" clearable filterable placeholder="全部学院"><t-option v-for="college in colleges" :key="college.id" :value="college.name" :label="college.name"/></t-select>
 <t-tag v-if="!schoolAccess" theme="primary" variant="light">{{access?.college}}</t-tag><t-input v-model="query.className" clearable placeholder="完整班级名称"/><t-input v-model="query.major" clearable placeholder="专业名称"/><t-select v-model="query.grade" clearable placeholder="全部年级"><t-option v-for="n in 4" :key="n" :value="n" :label="'大'+['一','二','三','四'][n-1]"/></t-select>
 <t-select v-model="query.sex" clearable placeholder="全部性别"><t-option value="male" label="男"/><t-option value="female" label="女"/></t-select>
 <t-select v-model="query.group"><t-option value="year" label="按学年汇总"/><t-option v-if="schoolAccess" value="college" label="按学院汇总"/><t-option value="className" label="按班级汇总"/><t-option value="major" label="按专业汇总"/><t-option value="grade" label="按年级汇总"/><t-option value="sex" label="按性别汇总"/></t-select><t-button :loading="loading" @click="applyFilters">查询</t-button></div>
 <t-descriptions :column="4"><t-descriptions-item label="成绩记录">{{data.summary.count}}</t-descriptions-item><t-descriptions-item label="未计分">{{data.summary.count-data.summary.scored}}</t-descriptions-item><t-descriptions-item label="合格率">{{data.summary.passRate===null?'—':data.summary.passRate+'%'}}</t-descriptions-item><t-descriptions-item label="优秀率">{{data.summary.excellentRate===null?'—':data.summary.excellentRate+'%'}}</t-descriptions-item></t-descriptions>
 </section>
 <div class="statistics-charts"><section class="panel"><h3>跨学年趋势</h3><p class="muted">按学院、年级、性别筛选；学年选择不截断历史趋势。</p><VChart v-if="data.trend.length" :option="trend" autoresize class="chart"/><t-empty v-else description="暂无已发布成绩"/></section><section class="panel"><h3>薄弱项目分布</h3><p class="muted">各项目不及格率，仅含已有得分的实测记录，学校核分优先。</p><VChart v-if="data.weak.length" :option="weak" autoresize class="chart"/><t-empty v-else description="暂无可统计单项"/></section></div>
 <div class="statistics-charts"><section class="panel"><h3>成绩构成</h3><VChart v-if="data.summary.count" :option="composition" autoresize class="chart"/><t-empty v-else description="暂无成绩"/></section><section class="panel"><h3>当前页分组合格率与优秀率</h3><VChart v-if="data.groups.length" :option="groupedChart" autoresize class="chart"/><t-empty v-else description="暂无分组数据"/></section></div>
 <section v-if="showCharts" class="panel chart-scope"><h3>图表对比范围</h3>
  <div class="toolbar"><t-select v-if="!query.sex" v-model="query.chartSex" aria-label="图表性别"><t-option value="male" label="男生"/><t-option value="female" label="女生"/></t-select><t-tag v-else>{{query.sex==='male'?'男生':'女生'}}</t-tag>
   <t-select v-if="query.grade===undefined" v-model="query.chartGradeGroup" aria-label="图表年级评分组"><t-option value="lower" label="大一大二组"/><t-option value="upper" label="大三大四组"/></t-select><t-tag v-else>{{query.grade<=2?'大一大二组':'大三大四组'}}</t-tag>
   <t-button :loading="loading" @click="applyFilters">更新图表</t-button>
  </div>
  <p class="muted chart-cohort">{{chartScope}}</p><p class="muted">沿用上方学院、专业、班级和学年筛选；未选择学年时使用该评分组最近有数据的学年。仅统计普通体测的有效实测数据，学院每页20个。</p>
  <template v-if="props.mode==='single'"><div class="statistics-charts restored-charts">
   <section><h3>能力结构对照</h3><p class="muted">单项平均得分，统一0–100分；图例可切换学院。缺项学院不补零组成雷达。</p><VChart v-if="visuals.hasRadar" :option="visuals.radar" autoresize class="chart radar-chart" data-testid="statistics-radar"/><t-empty v-else description="当前页暂无完整的能力得分"/></section>
   <section><h3>{{projectNames[data.charts?.boxItem||'vital']}}原始值分布</h3><p class="muted">箱体为P25至P75，中线为中位数，须线为最小值与最大值；单位：{{projectUnits[data.charts?.boxItem||'vital']}}。</p><VChart v-if="visuals.hasBoxes" :option="visuals.boxes" autoresize class="chart boxplot-chart" data-testid="statistics-boxplot"/><t-empty v-else description="当前页暂无有效测量值"/></section>
  </div></template>
  <section v-else class="restored-charts"><h3>学院 × 项目薄弱定位</h3><p class="muted">不及格率 = 单项不及格人数 ÷ 单项有效计分人数；缺失项目留空。</p><VChart v-if="visuals.hasHeatmap" :option="visuals.heatmap" autoresize class="heatmap-chart" :style="{height:Math.max(350,(data.charts?.colleges.length||0)*28+145)+'px'}" data-testid="statistics-heatmap"/><t-empty v-else description="当前页暂无可比较的项目得分"/></section>
  <t-pagination v-model:current="chartPage" :total="data.charts?.totalColleges||0" :page-size="20" :show-page-size="false" @change="refresh"/>
 </section>
 <section class="panel"><h3>分组统计报表</h3><t-table row-key="name" :data="data.groups" :columns="columns" :loading="loading"/><t-pagination v-model:current="query.page" :total="data.groupTotal||0" :page-size="20" :show-page-size="false" @change="refresh"/></section>
</template>
<style scoped>
.panel{padding:24px}.panel>.toolbar{padding:0;margin-bottom:20px}.statistics-charts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px}.chart{height:340px}h3{margin:0 0 12px}.toolbar{flex-wrap:wrap}.toolbar :deep(.t-select__wrap){min-width:140px;flex:1}.chart-scope{margin-top:20px}.chart-scope>.toolbar{max-width:650px}.restored-charts{margin:24px 0}.radar-chart{height:390px}.heatmap-chart{width:100%}.chart-cohort{font-weight:600}@media(max-width:1000px){.statistics-charts{grid-template-columns:1fr}}
</style>
