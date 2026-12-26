import {randomUUID} from 'node:crypto'
import {read,transaction,type SqlClient,type SqlPool,type Row} from './sql'
import {type Actor,studentId} from './models'
import {requireCollege, collegeCampus} from './access'
import {BusinessError} from '../core/errors'
import {object,integer,text,uuid,academicYear,bad} from './validation'

const dto=(r:Row)=>({...r,total_score:r.total_score===null?null:Number(r.total_score)})

/** Immutable published snapshot; a second call with the same batch version is a no-op. */
export async function archiveBatch(c:SqlClient,batchId:string,actorId:string){
 const release=(await c.query(`INSERT INTO fitness.archive_releases(id,batch_id,batch_version,academic_year_start,batch_name,test_date,created_by)
 SELECT $1,id,version,academic_year_start,name,test_date,$3 FROM fitness.result_batches WHERE id=$2 AND published
 ON CONFLICT DO NOTHING RETURNING id`,[randomUUID(),batchId,actorId])).rows[0]
 if(!release)return false
 await c.query(`INSERT INTO fitness.archive_records(id,release_id,report_id,report_version,student_id,student_no,student_name,college,major,class_name,sex,college_year,total_score,grade,scoring_version,payload)
 SELECT gen_random_uuid(),$1,f.id,f.version,s.id,f.student_no_snapshot,f.name_snapshot,s.college,s.major,s.class_name,
 f.sex_snapshot,f.college_year_snapshot,f.total_score,f.grade,f.scoring_version,
 jsonb_build_object('report',to_jsonb(f),'items',coalesce((SELECT jsonb_agg(to_jsonb(i) ORDER BY i.item_code) FROM fitness.report_items i WHERE i.report_id=f.id),'[]'::jsonb))
 FROM fitness.fitness_reports f JOIN fitness.students s ON s.id=f.student_id WHERE f.batch_id=$2`,[release.id,batchId])
 return true
}
export function archivesApi(pool:SqlPool){return async(actor:Actor,action:string,input:unknown)=>{
 const level=actor.access?.level
 if(!['school','college','student'].includes(level||''))throw new BusinessError('FORBIDDEN','当前身份不能访问体质档案')
 const college=level==='college'?requireCollege(actor,action==='exportArchivePage'?'reports.export':'reports.view'):'',person=level==='student'?studentId(actor):null
 const campus=level==='college'?collegeCampus(actor):null
 if(action==='exportArchivePage'&&level==='college')requireCollege(actor,'reports.view')
 if(action==='archiveAcademicYear'){
  if(level!=='school')throw new BusinessError('FORBIDDEN','仅学校管理员可生成学年归档')
  const q=object(input),year=academicYear(q.year)
  return transaction(pool,async c=>{
   // Coordinate with publication, so a released batch cannot be revised halfway through a snapshot.
   const batches=(await c.query('SELECT id FROM fitness.result_batches WHERE academic_year_start=$1 AND published AND kind<>\'retest\' ORDER BY id FOR UPDATE',[year])).rows
   let releases=0
   for(const batch of batches){
    // 已上线旧版本的补测可能只增加过报告版本，补齐对应的归档版本。
    await c.query(`UPDATE fitness.result_batches b SET version=b.version+1,updated_at=clock_timestamp()
      WHERE b.id=$1 AND EXISTS (
        SELECT 1 FROM fitness.archive_releases r
        JOIN fitness.archive_records a ON a.release_id=r.id
        JOIN fitness.fitness_reports f ON f.id=a.report_id
        WHERE r.batch_id=b.id AND r.batch_version=b.version AND f.version>a.report_version
      )`,[batch.id])
    if(await archiveBatch(c,String(batch.id),actor.accountId)){
     releases++
     await c.query("INSERT INTO fitness.archive_events(id,batch_id,actor_id,action) VALUES($1,$2,$3,'annual_archive')",[randomUUID(),batch.id,actor.accountId])
    }
   }
   return {releases,batches:batches.length}
  })
 }
 const build=(q:Record<string,unknown>)=>{
  if(college&&q.college&&q.college!==college)throw new BusinessError('FORBIDDEN','不能查询其他学院档案')
  const v:unknown[]=[college||(q.college?text(q.college,60):''),person,q.year?academicYear(q.year):null,q.search?text(q.search,100):'',q.className?text(q.className,100):'',campus||null]
  let where=" WHERE ($1='' OR s.college=$1) AND ($2::uuid IS NULL OR a.student_id=$2) AND ($3::int IS NULL OR r.academic_year_start=$3) AND ($4='' OR position($4 in a.student_no||a.student_name)>0) AND ($5='' OR a.class_name=$5) AND ($6::text IS NULL OR s.campus=$6)"
  if(college)where+=' AND s.college=$1'
  if(person||college)where+=' AND b.published'
  return {v,where}
 }
 const from=' FROM fitness.archive_records a JOIN fitness.archive_releases r ON r.id=a.release_id JOIN fitness.result_batches b ON b.id=r.batch_id JOIN fitness.students s ON s.id=a.student_id'
 const columns='a.id,a.report_id,a.report_version,a.student_id,a.student_no,a.student_name,a.college,a.major,a.class_name,a.sex,a.college_year,a.total_score,a.grade,a.scoring_version,r.academic_year_start,r.batch_name,r.test_date,r.created_at,r.batch_version,b.published'
 if(['getArchivePage','exportArchivePage','getArchiveVersionPage'].includes(action))return read(pool,async c=>{
  if(action==='exportArchivePage'&&level==='student')throw new BusinessError('FORBIDDEN','请通过个人档案页面查看')
  const q=object(input),page=integer(q.page,1,100000),size=integer(q.pageSize,1,100),{v,where}=build(q)
  const history=action==='getArchiveVersionPage'
  if(history){v.push(uuid(q.reportId))}
  const extra=history?' AND a.report_id=$7':" AND NOT EXISTS(SELECT 1 FROM fitness.archive_records newer JOIN fitness.archive_releases nr ON nr.id=newer.release_id WHERE newer.report_id=a.report_id AND nr.batch_version>r.batch_version)"
  const total=Number((await c.query('SELECT count(*) AS n'+from+where+extra,v)).rows[0].n)
  return {total,items:(await c.query('SELECT '+columns+(action==='exportArchivePage'?',a.payload':'')+from+where+extra+' ORDER BY r.created_at DESC,a.id LIMIT $'+(v.length+1)+' OFFSET $'+(v.length+2),[...v,size,(page-1)*size])).rows.map(dto)}
 })
 if(action==='getArchiveDetail')return read(pool,async c=>{
  const q=object(input),{v,where}=build({}),id=uuid(q.id)
  const row=(await c.query('SELECT '+columns+',a.payload'+from+where+' AND a.id=$7',[...v,id])).rows[0]
  if(!row)throw new BusinessError('NOT_FOUND','档案不存在或不在可查看范围')
  return dto(row)
 })
 if(action==='getArchiveChangePage')return read(pool,async c=>{
  const q=object(input),page=integer(q.page,1,100000),size=integer(q.pageSize,1,100),{v,where}=build({}),id=uuid(q.reportId)
  if(!(await c.query('SELECT a.id'+from+where+' AND a.report_id=$7 LIMIT 1',[...v,id])).rows.length)throw new BusinessError('NOT_FOUND','档案不存在或不在可查看范围')
  const history="SELECT id,reason,occurred_at,before_report->>'totalScore' AS before_score,after_report->>'totalScore' AS after_score FROM fitness.report_revisions WHERE report_id=$1 UNION ALL SELECT e.id,CASE e.action WHEN 'publish' THEN '成绩发布并归档' WHEN 'withdraw' THEN '撤回发布' ELSE '学年归档' END AS reason,e.occurred_at,NULL::text,NULL::text FROM fitness.archive_events e WHERE e.batch_id=(SELECT batch_id FROM fitness.fitness_reports WHERE id=$1)"
  return {total:Number((await c.query('SELECT count(*) AS n FROM ('+history+') h',[id])).rows[0].n),items:(await c.query('SELECT * FROM ('+history+') h ORDER BY occurred_at DESC,id LIMIT $2 OFFSET $3',[id,size,(page-1)*size])).rows}

 })
 bad('未知档案操作')
}}
