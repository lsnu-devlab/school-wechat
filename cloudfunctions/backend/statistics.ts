import {BusinessError} from '../core/errors'
import {read,type SqlPool,type Row} from './sql'
import {object,integer,text,date,bad} from './validation'
import type {StatisticsResult,StatisticsRow,ProjectUsageResult,ProjectUsageRow} from '../../shared/statistics'
import {statisticsCharts} from './statistics-charts'
const counts="count(*) AS count,count(total_score) AS scored,count(*) FILTER(WHERE total_score>=60) AS passed,count(*) FILTER(WHERE total_score>=90) AS excellent"
function result(r:Row):StatisticsRow {const scored=Number(r.scored);return {name:String(r.name||'全部'),count:Number(r.count),scored,passed:Number(r.passed),excellent:Number(r.excellent),passRate:scored?Number((100*Number(r.passed)/scored).toFixed(1)):null,excellentRate:scored?Number((100*Number(r.excellent)/scored).toFixed(1)):null}}
export async function statistics(pool:SqlPool,input:unknown,scopeCollege?:string):Promise<StatisticsResult>{
 const q={...object(input)};if(scopeCollege&&q.college&&q.college!==scopeCollege)throw new BusinessError('FORBIDDEN','只能查看本院统计');if(scopeCollege)q.college=scopeCollege
 if(q.includeCharts!==undefined&&typeof q.includeCharts!=='boolean')bad()
 const page=q.page===undefined?1:integer(q.page,1,100000),size=q.pageSize===undefined?20:integer(q.pageSize,1,100)
 const year=q.year===undefined?null:integer(q.year,2000,9998),college=q.college?text(q.college,60):null,grade=q.grade===undefined?null:integer(q.grade,1,4),sex=q.sex||null,group=q.group||'college'
 if(sex!==null&&!['male','female'].includes(String(sex)))bad()
 const groups:Record<string,string>={year:"academic_year_start::text||'—'||(academic_year_start+1)::text",className:"coalesce(nullif(class_name,''),'未登记班级')",major:"coalesce(nullif(major,''),'未登记专业')",college:'college',grade:"coalesce(college_year_snapshot::text,'未知年级')",sex:"CASE sex_snapshot WHEN 'male' THEN '男' WHEN 'female' THEN '女' ELSE '未知性别' END"}
 if(typeof group!=='string'||!Object.prototype.hasOwnProperty.call(groups,group))bad()
 const codes=['vital','sprint','reach','jump','pullup','situp','run800','run1000'];const item=q.itemCode?text(q.itemCode,20):'';if(item&&!codes.includes(item))bad('项目无效')
 const score=item?"(SELECT coalesce(i.review_score,i.score) FROM fitness.report_items i WHERE i.report_id=f.id AND i.status='measured' AND i.item_code='"+item+"')":'f.total_score'
 return read(pool,async c=>{
  const years=(await c.query("SELECT DISTINCT b.academic_year_start AS year FROM fitness.result_batches b JOIN fitness.fitness_reports f ON f.batch_id=b.id JOIN fitness.students s ON s.id=f.student_id WHERE b.published AND ($1::text IS NULL OR s.college=$1) ORDER BY year",[scopeCollege||null])).rows.map(r=>Number(r.year))
  const base="WITH ranked AS (SELECT f.id,f.student_id,f.sex_snapshot,f.college_year_snapshot,f.scoring_version,f.source,b.test_date,f.updated_at,"+score+" AS total_score,s.college,s.class_name,s.major,b.academic_year_start,row_number() OVER(PARTITION BY f.student_id,b.academic_year_start ORDER BY b.test_date DESC,f.updated_at DESC,f.id DESC) AS rn FROM fitness.fitness_reports f JOIN fitness.result_batches b ON b.id=f.batch_id JOIN fitness.students s ON s.id=f.student_id WHERE b.published AND ($1::text IS NULL OR s.college=$1)), selected AS (SELECT * FROM ranked WHERE rn=1 AND ($1::text IS NULL OR college=$1) AND ($2::int IS NULL OR college_year_snapshot=$2) AND ($3::text IS NULL OR sex_snapshot=$3) AND ($5::text IS NULL OR class_name=$5) AND ($6::text IS NULL OR major=$6)), filtered AS (SELECT * FROM selected WHERE ($4::int IS NULL OR academic_year_start=$4)) "
  const params=[college,grade,sex,year,q.className?text(q.className,100):null,q.major?text(q.major,100):null]
  const summary=result((await c.query(base+'SELECT '+counts+' FROM filtered',params)).rows[0])
  const groupTotal=Number((await c.query(base+'SELECT count(*) AS n FROM (SELECT '+groups[group]+' FROM filtered GROUP BY 1) grouped',params)).rows[0].n)
  const grouped=(await c.query(base+'SELECT '+groups[group]+' AS name,'+counts+' FROM filtered GROUP BY 1 ORDER BY 1 LIMIT $7 OFFSET $8',[...params,size,(page-1)*size])).rows.map(result)
  const trend=(await c.query(base+"SELECT academic_year_start::text||'—'||(academic_year_start+1)::text AS name,"+counts+' FROM selected GROUP BY academic_year_start ORDER BY academic_year_start',params)).rows.map(result)
  const weak=(await c.query(base+"SELECT i.item_code AS name,count(*) AS count,count(*) FILTER(WHERE coalesce(i.review_score,i.score)<60) AS failed FROM filtered f JOIN fitness.report_items i ON i.report_id=f.id WHERE i.status='measured' AND coalesce(i.review_score,i.score) IS NOT NULL GROUP BY i.item_code ORDER BY count(*) FILTER(WHERE coalesce(i.review_score,i.score)<60)::numeric/count(*) DESC,i.item_code",params)).rows.map(r=>({name:String(r.name),count:Number(r.count),failed:Number(r.failed),rate:Number((100*Number(r.failed)/Number(r.count)).toFixed(1))}))
  const charts=q.includeCharts===false?undefined:await statisticsCharts(c,base,params,q)
  return {groupTotal,years,summary,groups:grouped,trend,weak,...(charts?{charts}:{})}
 })
}

type MockProjectUsage={date:string;college:string;project:string;quota:number;occupied:number;checkedIn:number}
const mockProjectUsage:MockProjectUsage[]=[
 {date:'2026-12-20',college:'人工智能与机器人学院',project:'50米跑',quota:60,occupied:48,checkedIn:43},
 {date:'2026-12-20',college:'人工智能与机器人学院',project:'立定跳远',quota:60,occupied:51,checkedIn:47},
 {date:'2026-12-20',college:'人工智能与机器人学院',project:'肺活量',quota:60,occupied:39,checkedIn:32},
 {date:'2026-12-19',college:'人工智能与机器人学院',project:'50米跑',quota:50,occupied:44,checkedIn:40},
 {date:'2026-12-19',college:'人工智能与机器人学院',project:'坐位体前屈',quota:50,occupied:0,checkedIn:0},
 {date:'2026-12-18',college:'人工智能与机器人学院',project:'800米跑',quota:40,occupied:37,checkedIn:35},
 {date:'2026-12-18',college:'人工智能与机器人学院',project:'1000米跑',quota:40,occupied:0,checkedIn:0},
]
export function projectUsage(input:unknown,scopeCollege?:string):ProjectUsageResult{
 const q={...object(input)}
 const day=q.date===undefined?null:date(q.date)
 const project=q.project===undefined?null:text(q.project,60)
 const selected=mockProjectUsage.filter(row=>(!scopeCollege||row.college===scopeCollege)&&(!day||row.date===day)&&(!project||row.project===project))
 const rows:ProjectUsageRow[]=selected.map(row=>({date:row.date,college:row.college,project:row.project,quota:row.quota,occupied:row.occupied,remaining:row.quota-row.occupied,checkedIn:row.checkedIn,checkInRate:row.occupied?Number((100*row.checkedIn/row.occupied).toFixed(1)):null}))
 const quota=rows.reduce((sum,row)=>sum+row.quota,0),occupied=rows.reduce((sum,row)=>sum+row.occupied,0),checkedIn=rows.reduce((sum,row)=>sum+row.checkedIn,0)
 return {rows,summary:{quota,occupied,checkedIn,checkInRate:occupied?Number((100*checkedIn/occupied).toFixed(1)):null}}
}
