import type {SqlClient} from './sql'
import {integer,bad} from './validation'
import type {StatisticsCharts} from '../../shared/statistics'

// 固定三次聚合查询，返回当前页学院的项目统计，不读取学生明细到应用进程。
export async function statisticsCharts(c:SqlClient,base:string,params:unknown[],q:Record<string,unknown>):Promise<StatisticsCharts>{
 const page=q.chartPage===undefined?1:integer(q.chartPage,1,100000),size=q.chartPageSize===undefined?20:integer(q.chartPageSize,1,100)
 const sex=String(q.sex||q.chartSex||'male'),gradeGroup=q.grade===undefined?String(q.chartGradeGroup||'lower'):Number(q.grade)<=2?'lower':'upper'
 if(!['male','female'].includes(sex)||!['lower','upper'].includes(gradeGroup))bad('图表评分组无效')
 const projects=['vital','sprint','reach','jump',sex==='male'?'pullup':'situp',sex==='male'?'run1000':'run800']
 const answer:StatisticsCharts={cohort:null,page,pageSize:size,totalColleges:0,projects,boxItem:String(q.itemCode||'vital'),colleges:[]}
 const predicate="source='import' AND sex_snapshot=$8 AND (CASE WHEN college_year_snapshot<=2 THEN 'lower' WHEN college_year_snapshot<=4 THEN 'upper' END)=$9"
 const cohort=(await c.query(base+'SELECT academic_year_start,scoring_version FROM filtered WHERE '+predicate+' ORDER BY academic_year_start DESC,test_date DESC,updated_at DESC,id DESC LIMIT 1',[...params,sex,gradeGroup])).rows[0]
 if(!cohort)return answer
 answer.cohort={year:Number(cohort.academic_year_start),sex:sex as 'male'|'female',gradeGroup:gradeGroup as 'lower'|'upper',scoringVersion:String(cohort.scoring_version)}
 const values=[...params,sex,gradeGroup,answer.cohort.year,answer.cohort.scoringVersion]
 const matching=predicate+' AND academic_year_start=$10 AND scoring_version=$11'
 answer.totalColleges=Number((await c.query(base+'SELECT count(DISTINCT college) AS n FROM filtered WHERE '+matching,values)).rows[0].n)
 const sql=base+`, cohort AS (SELECT * FROM filtered WHERE ${matching}), colleges AS (
 SELECT DISTINCT college FROM cohort ORDER BY college LIMIT $12 OFFSET $13
 ), measured AS (
 SELECT f.college,i.item_code,i.measured_value,coalesce(i.review_score,i.score) AS score
 FROM cohort f JOIN colleges c ON c.college=f.college JOIN fitness.report_items i ON i.report_id=f.id
 WHERE i.status='measured' AND i.item_code=ANY($14::text[]) AND i.measured_value<>'NaN'::numeric
 ) SELECT c.college,m.item_code,count(m.score) AS scored,count(*) FILTER(WHERE m.score<60) AS failed,
 avg(m.score) AS average,count(m.measured_value) AS measured,min(m.measured_value) AS low,max(m.measured_value) AS high,
 percentile_cont(ARRAY[0.25,0.5,0.75]) WITHIN GROUP(ORDER BY m.measured_value) FILTER(WHERE m.measured_value IS NOT NULL) AS quartiles
 FROM colleges c LEFT JOIN measured m ON m.college=c.college GROUP BY c.college,m.item_code ORDER BY c.college,m.item_code`
 const rows=(await c.query(sql,[...values,size,(page-1)*size,projects])).rows
 for(const row of rows){
  let college=answer.colleges.find(x=>x.name===row.college)
  if(!college){college={name:String(row.college),items:projects.map(code=>({code,scored:0,failed:0,averageScore:null,failureRate:null,measured:0,box:null}))};answer.colleges.push(college)}
  if(!row.item_code)continue
  const scored=Number(row.scored),measured=Number(row.measured),quartiles=row.quartiles as number[]|null
  const round=(v:unknown)=>Number(Number(v).toFixed(3))
  Object.assign(college.items.find(x=>x.code===row.item_code)!,{scored,failed:Number(row.failed),averageScore:scored?Number(Number(row.average).toFixed(2)):null,
   failureRate:scored?Number((100*Number(row.failed)/scored).toFixed(1)):null,measured,
   box:measured&&quartiles?[round(row.low),round(quartiles[0]),round(quartiles[1]),round(quartiles[2]),round(row.high)]:null})
 }
 return answer
}
