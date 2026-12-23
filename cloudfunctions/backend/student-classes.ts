import {read,type SqlPool} from './sql'
import {administrator,type Actor} from './models'
import {requireCollege, collegeCampus} from './access'
import {object,integer,text} from './validation'
import {BusinessError} from '../core/errors'
export function createStudentClasses(pool:SqlPool){return (actor:Actor,input:unknown)=>{
 const q=object(input),page=integer(q.page,1,100000),size=integer(q.pageSize,1,100)
 let college=q.college?text(q.college,100):''
 if(actor.access?.level==='college'){const own=requireCollege(actor,'students.view');if(college&&college!==own)throw new BusinessError('FORBIDDEN','只能查询本院班级');college=own}else administrator(actor)
 const campus=actor.access?.level==='college'?collegeCampus(actor):null
 const search=q.search?text(q.search,100):''
 return read(pool,async c=>{
  const filter=" FROM fitness.students WHERE ($1='' OR college=$1) AND ($2='' OR position(lower($2) in lower(class_name))>0) AND ($3::text IS NULL OR campus=$3)"
  const total=Number((await c.query('SELECT count(*) AS n FROM (SELECT college,class_name'+filter+' GROUP BY college,class_name) grouped',[college,search,campus])).rows[0].n)
  const rows=(await c.query('SELECT college,class_name,count(*) AS n'+filter+' GROUP BY college,class_name ORDER BY college,class_name LIMIT $4 OFFSET $5',[college,search,campus,size,(page-1)*size])).rows
  return {total,items:rows.map(r=>({id:String(r.college)+':'+String(r.class_name),college:String(r.college),className:String(r.class_name),students:Number(r.n)}))}
 })
}}
