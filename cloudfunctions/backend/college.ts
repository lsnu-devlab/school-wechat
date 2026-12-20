import { randomUUID } from 'node:crypto'
import { BusinessError } from '../core/errors'
import { requireCollege, collegeCampus } from './access'
import { read, type SqlPool, type SqlClient } from './sql'
import { student, report, type Actor } from './models'
import { object, integer, text, academicYear } from './validation'
import type { CollegeOverview, CollegeReportRow } from '../../shared/administration'

// 所有学院查询由这里给 SQL 加范围，不能用请求中的学院替代账号授权。
export function createCollege(pool: SqlPool) {
  async function audit(c: SqlClient, actor: Actor, action: string) {
    await c.query('INSERT INTO fitness.admin_events(id,actor_id,action,target_id) VALUES($1,$2,$3,$2)',
      [randomUUID(), actor.accountId, action])
  }
  return async function dispatch(actor: Actor, action: string, args: unknown[]) {
    const permission = action === 'getStudentPage' ? 'students.view' : action === 'exportCollegeReportPage' ? 'reports.export' : ['getCollegeReportPage','getCollegeClassPage'].includes(action) ? 'reports.view' : undefined
    const college = requireCollege(actor, permission)
    const campus = collegeCampus(actor)
    return read(pool, async c => {
      if (action === 'getCollegeOverview') {
        const allowed = actor.access!.permissions
        const students = allowed.includes('students.view') ? Number((await c.query('SELECT count(*) AS n FROM fitness.students WHERE college=$1 AND ($2::text IS NULL OR campus=$2)', [college,campus])).rows[0].n) : null
        const counts = allowed.includes('reports.view') ? (await c.query('SELECT count(*) AS n,count(*) FILTER(WHERE f.total_score<60) AS failed FROM fitness.fitness_reports f JOIN fitness.students s ON s.id=f.student_id JOIN fitness.result_batches b ON b.id=f.batch_id WHERE s.college=$1 AND ($2::text IS NULL OR s.campus=$2) AND b.published', [college,campus])).rows[0] : null
        await audit(c, actor, 'college_overview_read')
        return { college, students, reports: counts ? Number(counts.n) : null, failed: counts ? Number(counts.failed) : null } satisfies CollegeOverview
      }
      const q = object(args[0]), page = integer(q.page, 1, 100000), pageSize = integer(q.pageSize, 1, 100)
      const search = q.search === undefined || q.search === '' ? '' : text(q.search, 100)
      if (q.college !== undefined && q.college !== college) throw new BusinessError('FORBIDDEN', '只能访问本院学生数据')
      const className = q.className === undefined || q.className === '' ? '' : text(q.className, 100)
      if (action === 'getCollegeClassPage') {
        const filter = " FROM fitness.students WHERE college=$1 AND ($2='' OR position(lower($2) in lower(class_name))>0) AND ($3::text IS NULL OR campus=$3)"
        const total = Number((await c.query('SELECT count(DISTINCT class_name) AS n'+filter,[college,search,campus])).rows[0].n)
        const rows = (await c.query('SELECT class_name,count(*)::int AS students'+filter+' GROUP BY class_name ORDER BY class_name LIMIT $4 OFFSET $5',[college,search,campus,pageSize,(page-1)*pageSize])).rows
        await audit(c,actor,'college_classes_read')
        return {items:rows.map(row=>({className:String(row.class_name),students:Number(row.students)})),total}
      }
      if (action === 'getStudentPage') {
        const filter = " FROM fitness.students WHERE college=$1 AND ($2='' OR position(lower($2) in lower(student_no||' '||name||' '||class_name))>0) AND ($3='' OR class_name=$3) AND ($4::text IS NULL OR campus=$4)"
        const total = Number((await c.query('SELECT count(*) AS n' + filter, [college, search, className,campus])).rows[0].n)
        const rows = (await c.query('SELECT *' + filter + ' ORDER BY student_no,id LIMIT $5 OFFSET $6', [college, search, className,campus, pageSize, (page-1)*pageSize])).rows
        await audit(c, actor, 'college_students_read')
        return { items: rows.map(student), total, colleges: [college] }
      }
      if (action === 'exportCollegeReportPage') requireCollege(actor, 'reports.view')
      const year = q.academicYear ? academicYear(q.academicYear) : null
      const filter = " FROM fitness.fitness_reports f JOIN fitness.students s ON s.id=f.student_id JOIN fitness.result_batches b ON b.id=f.batch_id WHERE s.college=$1 AND ($5::text IS NULL OR s.campus=$5) AND b.published AND ($2='' OR position(lower($2) in lower(s.student_no||' '||s.name||' '||s.class_name))>0) AND ($3::int IS NULL OR b.academic_year_start=$3) AND ($4='' OR s.class_name=$4)"
      const params = [college, search, year, className,campus]
      const total = Number((await c.query('SELECT count(*) AS n'+filter, params)).rows[0].n)
      const rows = (await c.query('SELECT f.*,b.name AS batch_name,b.academic_year_start,b.test_date::text AS test_date'+filter+' ORDER BY b.test_date DESC,f.id LIMIT $6 OFFSET $7', [...params, pageSize, (page-1)*pageSize])).rows
      const people = rows.length ? (await c.query('SELECT * FROM fitness.students WHERE college=$1 AND id=ANY($2::uuid[]) AND ($3::text IS NULL OR campus=$3)', [college, rows.map(r=>r.student_id),campus])).rows : []
      const items = rows.length ? (await c.query('SELECT * FROM fitness.report_items WHERE report_id=ANY($1::uuid[]) ORDER BY report_id,item_code', [rows.map(r=>r.id)])).rows : []
      const records: CollegeReportRow[] = []
      for (const row of rows) records.push({ student: student(people.find(p=>p.id===row.student_id)!), report: await report(c, row, items.filter(i=>i.report_id===row.id)) })
      await audit(c, actor, action === 'exportCollegeReportPage' ? 'college_reports_export' : 'college_reports_read')
      return { items: records, total }
    })
  }
}
