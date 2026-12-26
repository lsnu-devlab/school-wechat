import {callCloud} from '../../services/cloud-client'
import type {CheckinExceptionPage} from '../models'

/** 现场签到异常登记与查询（#75）。教师只能操作负责校区的预约；异常只留记录，不改签到状态。 */
export const checkinExceptionService={
  add:(bookingId:string,reason:string)=>callCloud<{id:string;bookingId:string;sessionId:string;reason:string;createdAt:string}>('checkin','addCheckinException',[{bookingId,reason}]),
  page:(query:{page:number;pageSize:number;sessionId?:string})=>callCloud<CheckinExceptionPage>('checkin','getCheckinExceptionPage',[query]),
}
