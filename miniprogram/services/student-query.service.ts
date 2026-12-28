import {callCloud} from './cloud-client'
import type {BookingWindow} from '../../shared/booking-windows'
import type {Booking,FitnessReport,TestSlot} from '../models/fitness'
export interface QueryPage<T>{items:T[];total:number;page:number;pageSize:number}
export type BookingCalendarDay = Pick<TestSlot,'date'|'status'|'remaining'> & {reserved?:boolean}
export interface ProjectOption {
  code:string
  name:string
  category:'indoor'|'outdoor'
  slotCount?:number
}
export type BookableSlot = TestSlot & {activeBookingId?:string; blockedBookingId?:string; blockReason?:string; title?:string; roundName?:string}
export interface NextBooking {id:string;kind:string;title:string;location:string;date:string;time:string;ongoing:boolean;signed:boolean}
export const studentQueryService={
 nextBooking:()=>callCloud<NextBooking|null>('appointment','getNextBooking',[]),
 bookingWindows:(page:number,view:'reserved'|'schedule',filters?:{date?:string;month?:string;period:string})=>
   callCloud<{items:BookingWindow[];total:number;page?:number;date?:string;calendar?:BookingCalendarDay[];months?:{first:string;last:string}}>(
     'appointment','getBookingWindowPage',[{page,pageSize:20,view,...filters}]),
 windowAdmission:(id:string)=>callCloud<{id:string;windowId:string;title:string;campus:string;startAt:string;endAt:string;credential:string;usable:boolean;checkedIn:boolean}>('appointment','getWindowAdmission',[id]),
 rescheduleWindow:(id:string,targetId:string)=>callCloud<BookingWindow>('appointment','rescheduleBookingWindow',[{id,targetId}]),
 reserveWindow:(id:string)=>callCloud<BookingWindow>('appointment','reserveBookingWindow',[{id}]),
 cancelWindow:(id:string)=>callCloud<BookingWindow>('appointment','cancelBookingWindow',[{id}]),
 // retestReportId 仅透传：后端 #52 接入后据此筛补测场次，未接入时被忽略，普通预约行为不变。
 slotBrowser:(query:{date?:string;month?:string;page:number;pageSize?:number;period:string;bookingId?:string;retestReportId?:string;itemCode?:string;wholeOnly?:boolean;windowId?:string;projectsOnly?:boolean})=>callCloud<QueryPage<BookableSlot>&{projectOptions?:ProjectOption[];projectName?:string;originalSlotId?:string;calendar:Pick<TestSlot,'date'|'status'|'remaining'>[];months:{first:string;last:string};date:string;booking:Booking|null;bookingId:string}>('appointment','getSlotBrowser',[{pageSize:20,...query}]),
 bookings:(page:number,status:string)=>callCloud<QueryPage<Booking>>('appointment','getBookingPage',[{page,pageSize:20,status}]),
 reports:(page:number)=>callCloud<QueryPage<FitnessReport>>('fitness','getReportPage',[{page,pageSize:20}]),
}
