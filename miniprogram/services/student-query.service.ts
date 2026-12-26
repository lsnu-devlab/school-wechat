import {callCloud} from './cloud-client'
import type {Booking,FitnessReport,SlotBrowserResult} from '../models/fitness'
export interface QueryPage<T>{items:T[];total:number;page:number;pageSize:number}
export const studentQueryService={
 // retestReportId 仅透传：后端 #52 接入后据此筛补测场次，未接入时被忽略，普通预约行为不变。
 slotBrowser:(query:{date?:string;month?:string;page:number;period:string;bookingId?:string;retestReportId?:string;pageSize?:number})=>callCloud<SlotBrowserResult>('appointment','getSlotBrowser',[{...query,pageSize:query.pageSize||20}]),
 bookings:(page:number,status:string)=>callCloud<QueryPage<Booking>>('appointment','getBookingPage',[{page,pageSize:20,status}]),
 reports:(page:number)=>callCloud<QueryPage<FitnessReport>>('fitness','getReportPage',[{page,pageSize:20}]),
}
