import {read,type SqlPool,type Row} from './sql'
import {administrator,student,report,type Actor} from './models'
import {requireCollege, collegeCampus} from './access'
import {object,text,integer,uuid,academicYear,bad} from './validation'
import {BusinessError} from '../core/errors'
import type {ScoreRow} from '../../shared/score-browser'
import {randomUUID} from 'node:crypto'
const codes=['vital','sprint','reach','jump','pullup','situp','run800','run1000']
export function createScoreBrowser(pool:SqlPool){return (actor:Actor,action:string,input:unknown)=>{
 const college=actor.access?.level==='college'?requireCollege(actor,'reports.view'):''
 const campus=college?collegeCampus(actor):null
 if(!college)administrator(actor)
 if(college&&action==='exportStudentScorePage')requireCollege(actor,'reports.export')
 return read(pool,async c=>{
  const q=object(input),page=integer(q.page,1,100000),size=integer(q.pageSize,1,100)
  if(action==='getStudentScoreClassPage'){
   if(q.college&&college&&q.college!==college)throw new BusinessError('FORBIDDEN','只能查询本院班级')
   const selectedCollege=college||(q.college?text(q.college,100):''),search=q.search?text(q.search,100):''
   const from=" FROM fitness.students s JOIN fitness.fitness_reports f ON f.student_id=s.id JOIN fitness.result_batches b ON b.id=f.batch_id WHERE ($1='' OR s.college=$1) AND ($2='' OR position(lower($2) in lower(s.class_name))>0) AND ($3::text IS NULL OR s.campus=$3)"+(college?' AND b.published':'')
   const args=[selectedCollege,search,campus]
   return {total:Number((await c.query('SELECT count(*) AS n FROM (SELECT s.college,s.class_name'+from+' GROUP BY s.college,s.class_name) grouped',args)).rows[0].n),items:(await c.query('SELECT s.college,s.class_name,count(DISTINCT s.id) AS students'+from+' GROUP BY s.college,s.class_name ORDER BY s.college,s.class_name LIMIT $4 OFFSET $5',[...args,size,(page-1)*size])).rows.map(r=>({id:String(r.college)+':'+String(r.class_name),college:String(r.college),className:String(r.class_name),students:Number(r.students)}))}
  }
  if(action==='getStudentScoreBatchPage'){
   if(q.college&&college&&q.college!==college)throw new BusinessError('FORBIDDEN','只能查询本院批次')
   const selectedCollege=college||(q.college?text(q.college,100):''),search=q.search?text(q.search,100):''
   const from=" FROM fitness.result_batches b WHERE ($1='' OR EXISTS(SELECT 1 FROM fitness.fitness_reports f JOIN fitness.students s ON s.id=f.student_id WHERE f.batch_id=b.id AND s.college=$1 AND ($3::text IS NULL OR s.campus=$3))) AND ($2='' OR position(lower($2) in lower(b.name))>0)"+(college?' AND b.published':'')
   const args=[selectedCollege,search,campus]
   return {total:Number((await c.query('SELECT count(*) AS n'+from,args)).rows[0].n),items:(await c.query('SELECT b.id,b.name,b.test_date::text AS date,b.published'+from+' ORDER BY b.test_date DESC,b.id LIMIT $4 OFFSET $5',[...args,size,(page-1)*size])).rows}
  }
  const values:unknown[]=[],filters:string[]=[]
  const param=(v:unknown)=>{values.push(v);return '$'+values.length}
  if(college){if(q.college&&q.college!==college)throw new BusinessError('FORBIDDEN','只能查看本院成绩');filters.push('s.college='+param(college),'b.published');if(campus)filters.push('s.campus='+param(campus))}
  else if(q.college)filters.push('s.college='+param(text(q.college,100)))
  if(q.id)filters.push('f.id='+param(uuid(q.id)))
  if(q.studentId)filters.push('f.student_id='+param(uuid(q.studentId)))
  if(q.batchId)filters.push('b.id='+param(uuid(q.batchId)))
  if(q.academicYear)filters.push('b.academic_year_start='+param(academicYear(q.academicYear)))
  if(q.major)filters.push('s.major='+param(text(q.major,100)))
  if(q.className)filters.push('s.class_name='+param(text(q.className,100)))
  if(q.sex){if(!['male','female'].includes(String(q.sex)))bad();filters.push('f.sex_snapshot='+param(q.sex))}
  if(q.collegeYear!==undefined)filters.push('f.college_year_snapshot='+param(integer(q.collegeYear,1,4)))
  if(q.published){if(!['true','false'].includes(String(q.published)))bad();if(college&&q.published==='false')throw new BusinessError('FORBIDDEN','学院只能查看已发布成绩');filters.push('b.published='+param(q.published==='true'))}
  if(q.search)filters.push("position(lower("+param(text(q.search,100))+") in lower(s.student_no||' '||s.name))>0")
  function number(value:unknown,max=120){if(typeof value!=='number'||!Number.isFinite(value)||value<0||value>max)bad('分数范围无效');return value}
  for(const [low,high,column,max] of [['minScore','maxScore','f.total_score',120],['minItemScore','maxItemScore','m.item_score',100]] as const){
   if(q[low]!==undefined)filters.push(column+'>='+param(number(q[low],max)))
   if(q[high]!==undefined)filters.push(column+'<='+param(number(q[high],max)))
   if(q[low]!==undefined&&q[high]!==undefined&&Number(q[low])>Number(q[high]))bad('最低分不能大于最高分')
  }
  const item=q.itemCode?text(q.itemCode,20):'';if(item&&!codes.includes(item))bad('项目无效')
  if((q.minItemScore!==undefined||q.maxItemScore!==undefined||q.sort==='item')&&!item)bad('请先选择单项')
  const itemParam=param(item)
  const from=` FROM fitness.fitness_reports f JOIN fitness.students s ON s.id=f.student_id JOIN fitness.result_batches b ON b.id=f.batch_id
   LEFT JOIN LATERAL (SELECT CASE WHEN count(score) FILTER(WHERE status='measured' AND item_code NOT IN ('height','weight'))>=2 THEN max(score) FILTER(WHERE status='measured' AND item_code NOT IN ('height','weight'))-min(score) FILTER(WHERE status='measured' AND item_code NOT IN ('height','weight')) END AS spread,
    max(score) FILTER(WHERE status='measured' AND item_code=${itemParam}) AS item_score,
    bool_or(status='missing') AS missing,bool_or(status='pending') AS pending,bool_or(status='measured' AND score<60 AND item_code NOT IN ('height','weight')) AS failed
    FROM (SELECT item_code,status,coalesce(review_score,score) AS score FROM fitness.report_items WHERE report_id=f.id) effective) m ON true
   LEFT JOIN LATERAL (SELECT p.total_score FROM fitness.fitness_reports p JOIN fitness.result_batches pb ON pb.id=p.batch_id
    WHERE p.student_id=f.student_id AND p.total_score IS NOT NULL AND pb.published AND p.source='import' AND f.source='import' AND p.scoring_version=f.scoring_version AND p.sex_snapshot=f.sex_snapshot AND (p.college_year_snapshot<=2)=(f.college_year_snapshot<=2)
     AND (pb.test_date,p.created_at,p.id)<(b.test_date,f.created_at,f.id) ORDER BY pb.test_date DESC,p.created_at DESC,p.id DESC LIMIT 1) previous ON true`
  const delta='(f.total_score-previous.total_score)'
  const flag=q.flag===undefined?'':String(q.flag),threshold=q.difference===undefined?30:number(q.difference)
  if(flag==='failed')filters.push('f.total_score<60')
  else if(flag==='excellent')filters.push('f.total_score>=90')
  else if(flag==='itemFailed')filters.push('m.failed')
  else if(flag==='missing')filters.push('m.missing')
  else if(flag==='pending')filters.push("(m.pending OR (f.total_score IS NULL AND f.source<>'exempt'))")
  else if(flag==='exempt')filters.push("f.source='exempt'")
  else if(flag==='spread')filters.push('m.spread>='+param(threshold),"f.source<>'exempt'")
  else if(['change','improved','declined'].includes(flag))filters.push((flag==='change'?'abs('+delta+')':flag==='declined'?'-'+delta:delta)+'>='+param(threshold))
  else if(flag)bad('筛选类型无效')
  const where=filters.length?' WHERE '+filters.join(' AND '):''
  const orderMap:Record<string,string>={date:'b.test_date',total:'f.total_score',item:'m.item_score',spread:'m.spread',delta,change:'abs('+delta+')'}
  const sort=q.sort===undefined?'date':text(q.sort),direction=q.direction===undefined?'desc':text(q.direction)
  if(!orderMap[sort]||!['asc','desc'].includes(direction))bad('排序参数无效')
  const total=Number((await c.query('SELECT count(*) AS n'+from+where,values)).rows[0].n)
  const pageValues=[...values,size,(page-1)*size]
  const rows=(await c.query('SELECT f.*,b.name AS batch_name,b.academic_year_start,b.test_date::text AS test_date,b.published,b.version AS batch_version,m.spread,previous.total_score AS previous_score,'+delta+' AS delta'+from+where+' ORDER BY '+orderMap[sort]+' '+direction+' NULLS LAST,b.test_date DESC,f.id LIMIT $'+(values.length+1)+' OFFSET $'+(values.length+2),pageValues)).rows
  const ids=rows.map(r=>r.id),people=rows.length?(await c.query('SELECT * FROM fitness.students WHERE id=ANY($1::uuid[])',[rows.map(r=>r.student_id)])).rows:[]
  const items=ids.length?(await c.query('SELECT * FROM fitness.report_items WHERE report_id=ANY($1::uuid[]) ORDER BY report_id,item_code',[ids])).rows:[]
  const numeric=(v:unknown)=>v===null||v===undefined?null:Number(v)
  const result:ScoreRow[]=[]
  for(const r of rows)result.push({student:student(people.find(p=>p.id===r.student_id)!),report:await report(c,r,items.filter(i=>i.report_id===r.id)),batchId:String(r.batch_id),published:Boolean(r.published),spread:numeric(r.spread),delta:numeric(r.delta),previousScore:numeric(r.previous_score)})
  if(action==='getStudentScoreDetail'){
   if(!result.length)throw new BusinessError('NOT_FOUND','成绩不存在或不在权限范围')
   const r:Row=rows[0],row=result[0]
   return {row,batch:{id:String(r.batch_id),name:String(r.batch_name),academicYear:row.report.academicYear,date:row.report.date,published:Boolean(r.published),version:Number(r.batch_version),records:[{student:row.student,report:row.report}]}}
  }
  if(action==='exportStudentScorePage')await c.query('INSERT INTO fitness.admin_events(id,actor_id,action) VALUES($1,$2,$3)',[randomUUID(),actor.accountId,'student_scores_export'])
  return {items:result,total}
 })
}}
