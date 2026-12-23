import {randomUUID} from 'node:crypto'
import {read,transaction,type SqlPool} from './sql'
import {administrator,type Actor} from './models'
import {object,text,uuid,integer} from './validation'
import {BusinessError} from '../core/errors'
import type {College} from '../../shared/colleges'

export function createColleges(pool:SqlPool){
  return {
    list(actor:Actor){administrator(actor);return read(pool,async c=>(await c.query('SELECT c.*,(SELECT count(*) FROM fitness.students s WHERE s.college=c.name) AS student_count,(SELECT count(*) FROM fitness.college_access a WHERE a.college=c.name) AS administrator_count FROM fitness.colleges c ORDER BY c.name,c.id')).rows.map(r=>({id:String(r.id),name:String(r.name),version:Number(r.version),studentCount:Number(r.student_count),administratorCount:Number(r.administrator_count)} satisfies College)))},
    save(actor:Actor,input:unknown){administrator(actor);const value=object(input),name=text(value.name,60),id=value.id?uuid(value.id):randomUUID();return transaction(pool,async c=>{
      if(value.id){
        const row=(await c.query('SELECT * FROM fitness.colleges WHERE id=$1 FOR UPDATE',[id])).rows[0]
        if(!row)throw new BusinessError('NOT_FOUND','学院不存在')
        if(Number(row.version)!==integer(value.version))throw new BusinessError('VERSION_CONFLICT','学院已更新，请刷新')
        await c.query('UPDATE fitness.colleges SET name=$2,version=version+1 WHERE id=$1',[id,name])
        await c.query('UPDATE fitness.students SET college=$2,version=version+1,updated_at=clock_timestamp() WHERE college=$1',[row.name,name])
        await c.query('UPDATE fitness.notifications SET origin_college=$2 WHERE origin_college=$1',[row.name,name])
        const changed=(await c.query('UPDATE fitness.college_access SET college=$2 WHERE college=$1 RETURNING account_id',[row.name,name])).rows
        if(changed.length)await c.query('UPDATE fitness.accounts SET version=version+1 WHERE id=ANY($1::uuid[])',[changed.map(r=>r.account_id)])
      }else await c.query('INSERT INTO fitness.colleges(id,name) VALUES($1,$2)',[id,name])
      await c.query('INSERT INTO fitness.admin_events(id,actor_id,action,target_id) VALUES($1,$2,$3,$4)',[randomUUID(),actor.accountId,value.id?'rename_college':'create_college',id])
      return {id,name}
    })},
  }
}
// 参数必须由调用方固定编号；不拼接任何用户输入。
export function sessionEligibility(studentParameter:string){
  // 学生只能看到/预约本校区场次；历史测试数据空校区（场次或学生）沿用旧口径，不在此收紧。
  return `EXISTS (SELECT 1 FROM fitness.students eligible_student WHERE eligible_student.id=${studentParameter} AND (cardinality(s.college_years)=0 OR eligible_student.college_year=ANY(s.college_years)) AND (s.campus='' OR eligible_student.campus='' OR s.campus=eligible_student.campus) AND (NOT EXISTS(SELECT 1 FROM fitness.session_colleges sc WHERE sc.session_id=s.id) OR EXISTS(SELECT 1 FROM fitness.session_colleges sc JOIN fitness.colleges co ON co.id=sc.college_id WHERE sc.session_id=s.id AND co.name=eligible_student.college)))`
}
