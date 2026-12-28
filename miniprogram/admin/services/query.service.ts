import {callCloud} from '../../services/cloud-client'
import type {AdminSession} from '../models'
import type {QueryPage} from '../../services/student-query.service'
export type SessionOption=Pick<AdminSession,'id'|'title'|'date'|'startTime'|'endTime'>
export const teacherQueryService={
 workbench:(page:number,group:string='all')=>callCloud<QueryPage<AdminSession>&{day:string;counts:{booked:number;checkedIn:number}}>('admin','getWorkbenchPage',[{page,pageSize:20,group}]),
 options:(page:number)=>callCloud<QueryPage<SessionOption>>('admin','getSessionOptionPage',[{page,pageSize:20}]),
}
