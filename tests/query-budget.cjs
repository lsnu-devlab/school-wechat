const assert=require('node:assert/strict')
function page(file){let d;global.Component=v=>d=v;delete require.cache[require.resolve(file)];require(file);delete global.Component;const p={data:structuredClone(d.data),setData(v){Object.assign(this.data,v)}};for(const[k,v]of Object.entries(d.methods))p[k]=v.bind(p);return p}
exports.run=async()=>{
 const {studentQueryService:s}=require('../miniprogram/services/student-query.service.ts'),{teacherQueryService:t}=require('../miniprogram/admin/services/query.service.ts'),{adminService:a}=require('../miniprogram/admin/services/admin.service.ts'),{appointmentService:b}=require('../miniprogram/services/appointment.service.ts'),{resultService:r}=require('../miniprogram/services/result.service.ts'),{identityService:i}=require('../miniprogram/services/identity.service.ts')
 const {notificationService:n}=require('../miniprogram/services/notification.service.ts'),noticeSaved={...n};let messageQueries=0
 const saved=[{...s},{...t},{...a},{...b},{...r},{...i}],oldPages=global.getCurrentPages;let bookings=0,reports=0,details=0,work=0,options=0,lists=0,slotPages=0
 try{
  b.getBookings=b.getSlots=r.getReports=i.getStudent=async()=>{throw new Error('不能预取或全量读取')};global.getCurrentPages=()=>[]
  s.nextBooking=async()=>null
  n.page=async(page,pageSize)=>{messageQueries++;assert.equal(page,1);assert.equal(pageSize,3);return {items:[],total:300,unread:200}}
  const home=page('../miniprogram/pages/index/index.ts');home.onShow();await home.refresh();assert.equal(home.data.error,'');assert.equal(home.data.unread,200);assert.equal(messageQueries,2);home.onHide()
  s.slotBrowser=async q=>{slotPages++;return {items:[],total:41,page:q.page,pageSize:20,date:'2026-11-29',calendar:[],months:{first:'2026-11',last:'2027-02'},booking:null,bookingId:''}}
  const slots=page('../miniprogram/pages/sessions/sessions.ts');assert.equal(slotPages,0);await slots.refresh();assert.equal(slotPages,0,'普通预约首页不查历史场次');slots.setData({retestReportId:'report-test'});await slots.refresh();assert.equal(slotPages,1);slots.setData({page:2});await slots.refresh();assert.equal(slotPages,2)
  s.bookings=async(page,status)=>{bookings++;assert.equal(status,'active');return {items:[],total:41,page,pageSize:20}}
  const list=page('../miniprogram/pages/bookings/bookings.ts');assert.equal(bookings,0);await list.refresh();assert.equal(bookings,1);assert.equal(list.data.total,41)
  s.reports=async p=>{reports++;return {items:Array.from({length:20},(_,n)=>({id:'report-'+(p*20+n),academicYear:'2026—2027',batch:'批次',items:[]})),total:41,page:p,pageSize:20}}
  r.getReport=async id=>{details++;return {id,items:[]}}
  const results=page('../miniprogram/pages/results/results.ts');assert.equal(reports,0);await results.refresh();assert.equal(reports,1);assert.equal(details,1);await results.selectReport({detail:{value:'1'}});assert.equal(details,2);assert.equal(reports,1)
  let finishSummary;s.reports=()=>new Promise(resolve=>finishSummary=resolve);const leaving=page('../miniprogram/pages/results/results.ts'),pending=leaving.refresh();leaving.onHide();finishSummary({items:[{id:'hidden-report'}],total:1,page:1,pageSize:20});await pending;assert.equal(details,2,'离开成绩页后摘要才返回，不继续查明细')
  t.workbench=async page=>{work++;return {items:[],total:41,page,pageSize:20,day:'2026-11-29',counts:{booked:5,checkedIn:2}}};a.getSessions=async()=>{throw new Error('不能获取全部场次')}
  const staff=page('../miniprogram/admin/pages/workbench/workbench.ts');assert.equal(work,0);await staff.refresh();assert.equal(work,1);assert.equal(staff.data.counts.booked,5)
  a.getBookingPage=async q=>{lists++;return {items:[],sessions:[],total:41,page:q.page,pageSize:20}};t.options=async page=>{options++;return {items:[],total:41,page,pageSize:20}}
  const teacher=page('../miniprogram/admin/pages/bookings/bookings.ts');await teacher.loadPage(1);await teacher.loadPage(2);assert.equal(lists,2);assert.equal(options,0);await teacher.openSessionPicker();assert.equal(options,1)
  for(const value of ['a','ab','abc'])teacher.search({detail:{value}});assert.equal(lists,2);await new Promise(r=>setTimeout(r,400));assert.equal(lists,3)
  teacher.search({detail:{value:'abcd'}});teacher.onHide();await new Promise(r=>setTimeout(r,400));assert.equal(lists,3)
  console.log('PASS 首页仅取三条消息、未预取预约与成绩、按访问分页、单份成绩明细、场次筛选懒加载及搜索防抖/离页取消')
 }finally{Object.assign(n,noticeSaved);Object.assign(s,saved[0]);Object.assign(t,saved[1]);Object.assign(a,saved[2]);Object.assign(b,saved[3]);Object.assign(r,saved[4]);Object.assign(i,saved[5]);global.getCurrentPages=oldPages}
}
