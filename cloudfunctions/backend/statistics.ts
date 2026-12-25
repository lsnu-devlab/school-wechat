import {BusinessError} from '../core/errors'
import {read,type SqlPool,type Row} from './sql'
import {object,integer,text,date,bad} from './validation'
import type {StatisticsResult,StatisticsRow,ProjectUsageResult,ProjectUsageRow} from '../../shared/statistics'
import {statisticsCharts} from './statistics-charts'
import {isCampus} from '../../shared/campus'
import {BOOKING_PROJECTS,bookingProjectName,isBookingProjectCode} from '../../shared/booking-projects'
const counts="count(*) AS count,count(total_score) AS scored,count(*) FILTER(WHERE total_score>=60) AS passed,count(*) FILTER(WHERE total_score>=90) AS excellent"
function result(r:Row):StatisticsRow {const scored=Number(r.scored);return {name:String(r.name||'全部'),count:Number(r.count),scored,passed:Number(r.passed),excellent:Number(r.excellent),passRate:scored?Number((100*Number(r.passed)/scored).toFixed(1)):null,excellentRate:scored?Number((100*Number(r.excellent)/scored).toFixed(1)):null}}
export async function statistics(pool:SqlPool,input:unknown,scopeCollege?:string,scopeCampus?:string|null):Promise<StatisticsResult>{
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
  const years=(await c.query("SELECT DISTINCT b.academic_year_start AS year FROM fitness.result_batches b JOIN fitness.fitness_reports f ON f.batch_id=b.id JOIN fitness.students s ON s.id=f.student_id WHERE b.published AND ($1::text IS NULL OR s.college=$1) AND ($2::text IS NULL OR s.campus=$2) ORDER BY year",[scopeCollege||null,scopeCampus||null])).rows.map(r=>Number(r.year))
  const base="WITH ranked AS (SELECT f.id,f.student_id,f.sex_snapshot,f.college_year_snapshot,f.scoring_version,f.source,b.test_date,f.updated_at,"+score+" AS total_score,s.college,s.class_name,s.major,b.academic_year_start,row_number() OVER(PARTITION BY f.student_id,b.academic_year_start ORDER BY b.test_date DESC,f.updated_at DESC,f.id DESC) AS rn FROM fitness.fitness_reports f JOIN fitness.result_batches b ON b.id=f.batch_id JOIN fitness.students s ON s.id=f.student_id WHERE b.published AND ($1::text IS NULL OR s.college=$1) AND ($7::text IS NULL OR s.campus=$7)), selected AS (SELECT * FROM ranked WHERE rn=1 AND ($1::text IS NULL OR college=$1) AND ($2::int IS NULL OR college_year_snapshot=$2) AND ($3::text IS NULL OR sex_snapshot=$3) AND ($5::text IS NULL OR class_name=$5) AND ($6::text IS NULL OR major=$6)), filtered AS (SELECT * FROM selected WHERE ($4::int IS NULL OR academic_year_start=$4)) "
  const params=[college,grade,sex,year,q.className?text(q.className,100):null,q.major?text(q.major,100):null,scopeCampus||null]
  const summary=result((await c.query(base+'SELECT '+counts+' FROM filtered',params)).rows[0])
  const groupTotal=Number((await c.query(base+'SELECT count(*) AS n FROM (SELECT '+groups[group]+' FROM filtered GROUP BY 1) grouped',params)).rows[0].n)
  const grouped=(await c.query(base+'SELECT '+groups[group]+' AS name,'+counts+' FROM filtered GROUP BY 1 ORDER BY 1 LIMIT $8 OFFSET $9',[...params,size,(page-1)*size])).rows.map(result)
  const trend=(await c.query(base+"SELECT academic_year_start::text||'—'||(academic_year_start+1)::text AS name,"+counts+' FROM selected GROUP BY academic_year_start ORDER BY academic_year_start',params)).rows.map(result)
  const weak=(await c.query(base+"SELECT i.item_code AS name,count(*) AS count,count(*) FILTER(WHERE coalesce(i.review_score,i.score)<60) AS failed FROM filtered f JOIN fitness.report_items i ON i.report_id=f.id WHERE i.status='measured' AND coalesce(i.review_score,i.score) IS NOT NULL GROUP BY i.item_code ORDER BY count(*) FILTER(WHERE coalesce(i.review_score,i.score)<60)::numeric/count(*) DESC,i.item_code",params)).rows.map(r=>({name:String(r.name),count:Number(r.count),failed:Number(r.failed),rate:Number((100*Number(r.failed)/Number(r.count)).toFixed(1))}))
  const charts=q.includeCharts===false?undefined:await statisticsCharts(c,base,params,q)
  return {groupTotal,years,summary,groups:grouped,trend,weak,...(charts?{charts}:{})}
 })
}

const usageRate = (checkedIn: number, occupied: number) => occupied > 0 ? Number((100 * checkedIn / occupied).toFixed(1)) : null

/**
 * 项目名额与签到统计（#75）。
 * 口径：按「日期 × 校区 × 项目」汇总 session_item_attendance（取消/超时/补位后的有效占用、已签到数）。
 * 学院账号只能看到本学院校区、且面向本学院开放的场次（session_colleges 为空或包含本学院）；传别的校区直接拒绝。
 * 占用为 0 时签到率为 null，前端显示「无样本」。
 */
export async function projectUsage(pool: SqlPool, input: unknown, scopeCollege?: string, scopeCampus?: string | null): Promise<ProjectUsageResult> {
  const q = object(input)
  const page = q.page === undefined ? 1 : integer(q.page, 1, 100000)
  const pageSize = q.pageSize === undefined ? 20 : integer(q.pageSize, 1, 100)
  const day = q.date ? date(q.date) : null
  const project = q.project && q.project !== 'all' ? text(q.project, 20) : null
  if (project && !isBookingProjectCode(project)) bad('项目筛选条件有误')
  let campus = q.campus ? text(q.campus, 10) : null
  if (campus && !isCampus(campus)) bad('校区筛选条件有误')
  if (scopeCollege && scopeCampus) {
    if (campus && campus !== scopeCampus) throw new BusinessError('FORBIDDEN', '只能查看本院所在校区的统计')
    campus = scopeCampus
  }
  const scopeParam = scopeCollege || null
  const scopeWhere = " AND ($4::text IS NULL OR NOT EXISTS(SELECT 1 FROM fitness.session_colleges sc WHERE sc.session_id=s.id) OR EXISTS(SELECT 1 FROM fitness.session_colleges sc JOIN fitness.colleges co ON co.id=sc.college_id WHERE sc.session_id=s.id AND co.name=$4))"
  const params = [day, project, campus, scopeParam]
  return read(pool, async c => {
    const base = ` FROM fitness.session_item_attendance sia JOIN fitness.sessions s ON s.id=sia.session_id
      WHERE ($1::date IS NULL OR (s.start_at AT TIME ZONE 'Asia/Shanghai')::date=$1::date)
        AND ($2::text IS NULL OR sia.item_code=$2) AND ($3::text IS NULL OR s.campus=$3)` + scopeWhere
    const grouped = `SELECT (s.start_at AT TIME ZONE 'Asia/Shanghai')::date::text AS date, s.campus AS campus, sia.item_code AS project,
        sum(sia.capacity)::bigint AS quota, sum(sia.occupied_count)::bigint AS occupied, sum(sia.checked_in_count)::bigint AS checked_in` + base + ' GROUP BY 1,2,3'
    const total = Number((await c.query('SELECT count(*) AS n FROM (' + grouped + ') g', params)).rows[0].n)
    const raw = (await c.query(grouped + ' ORDER BY date DESC, campus, project LIMIT $5 OFFSET $6', [...params, pageSize, (page - 1) * pageSize])).rows
    const sums = (await c.query(`SELECT coalesce(sum(g.quota),0)::bigint AS quota, coalesce(sum(g.occupied),0)::bigint AS occupied, coalesce(sum(g.checked_in),0)::bigint AS checked_in FROM (` + grouped + ') g', params)).rows[0]
    const dates = (await c.query(`SELECT DISTINCT (s.start_at AT TIME ZONE 'Asia/Shanghai')::date::text AS date FROM fitness.session_items si JOIN fitness.sessions s ON s.id=si.session_id
      WHERE ($1::text IS NULL OR s.campus=$1) AND ($2::text IS NULL OR NOT EXISTS(SELECT 1 FROM fitness.session_colleges sc WHERE sc.session_id=s.id) OR EXISTS(SELECT 1 FROM fitness.session_colleges sc JOIN fitness.colleges co ON co.id=sc.college_id WHERE sc.session_id=s.id AND co.name=$2))
      ORDER BY date DESC`, [campus, scopeParam])).rows.map(r => String(r.date))
    const projects = (await c.query(`SELECT DISTINCT si.item_code AS code FROM fitness.session_items si JOIN fitness.sessions s ON s.id=si.session_id
      WHERE ($1::text IS NULL OR s.campus=$1) AND ($2::text IS NULL OR NOT EXISTS(SELECT 1 FROM fitness.session_colleges sc WHERE sc.session_id=s.id) OR EXISTS(SELECT 1 FROM fitness.session_colleges sc JOIN fitness.colleges co ON co.id=sc.college_id WHERE sc.session_id=s.id AND co.name=$2))`, [campus, scopeParam])).rows.map(r => String(r.code))
    const rows: ProjectUsageRow[] = raw.map(r => {
      const quota = Number(r.quota), occupied = Number(r.occupied), checkedIn = Number(r.checked_in)
      return { key: `${r.date}|${r.campus}|${r.project}`, date: String(r.date), campus: String(r.campus || ''), project: String(r.project),
        projectName: bookingProjectName(String(r.project)), quota, occupied, remaining: quota - occupied, checkedIn,
        checkInRate: usageRate(checkedIn, occupied) }
    })
    const quota = Number(sums.quota), occupied = Number(sums.occupied), checkedIn = Number(sums.checked_in)
    const ordered = BOOKING_PROJECTS.filter(row => projects.includes(row.code)).map(row => ({ code: row.code, name: row.name }))
    return { rows, total, page, pageSize,
      summary: { quota, occupied, remaining: quota - occupied, checkedIn, checkInRate: usageRate(checkedIn, occupied) },
      filters: { dates, projects: ordered } }
  })
}
