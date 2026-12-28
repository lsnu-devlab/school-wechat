const assert=require('node:assert/strict');
function page(file){let d;global.Component=v=>d=v;delete require.cache[require.resolve(file)];require(file);delete global.Component;const p={data:JSON.parse(JSON.stringify(d.data)),updates:0,setData(v){this.updates++;Object.assign(this.data,v);}};for(const[k,v]of Object.entries(d.methods))p[k]=v.bind(p);return p;}
exports.run=async()=>{
  const {appointmentService:s}=require('../miniprogram/services/appointment.service.ts');
  const saved={...s},oldWx=global.wx,oldApp=global.getApp;const redirects=[],toasts=[];
  global.getApp=()=>({globalData:{}});global.wx={...oldWx,redirectTo:v=>redirects.push(v.url),showToast:v=>toasts.push(v.title)};
  const booking={id:'confirmed',slotId:'target',status:'reserved',statusText:'已预约',actions:{cancel:true,reschedule:true,abandon:false}};
  const confirm=()=>{const p=page('../miniprogram/pages/booking-confirm/booking-confirm.ts');p.setData({id:'target',operationId:'same-request',student:{id:'student'},slot:{id:'target'}});return p;};
  try{
    let queries=0;s.getBookings=async()=>{queries++;return[booking];};s.createBooking=async()=>{throw new Error('响应丢失');};
    const p=confirm();await p.submit();assert.equal(queries,1);assert.match(redirects.pop(),/id=confirmed$/,'重查已有预约时只打开详情，不显示本次预约成功弹窗');assert.equal(p.data.submitting,false);
    const {ServiceError}=require('../miniprogram/services/service-error.ts');
    for(const code of ['NETWORK_ERROR','INTERNAL_ERROR']){
      s.createBooking=async()=>{throw new ServiceError(code,'响应丢失');};
      const lost=confirm();await lost.submit();assert(redirects.length>0,'网络错误须重查已提交预约');assert(redirects.pop().includes('id=confirmed'));
    }
    queries=0;s.createBooking=async()=>{throw new ServiceError('CONFLICT','重复预约');};
    const conflict=confirm();conflict.refresh=async()=>{};await conflict.submit();assert.equal(queries,0);assert.equal(redirects.length,0);assert.equal(conflict.data.submitError,'重复预约');
    s.createBooking=async()=>{throw new Error('响应丢失');};
    s.getBooking=async()=>booking;s.rescheduleBooking=async()=>{throw new Error('响应丢失');};const changed=confirm();changed.data.bookingId='confirmed';await changed.submit();assert(redirects.pop().includes('id=confirmed'));
    s.getBookings=async()=>{throw new Error('断网');};const unknown=confirm();unknown.refresh=async()=>{};await unknown.submit();assert(unknown.data.submitError.includes('确认'));assert.equal(redirects.length,0);
    let finish;s.createBooking=()=>new Promise(resolve=>finish=resolve);const late=confirm();const pending=late.submit();late.onUnload();const updates=late.updates;finish(booking);await pending;assert.equal(redirects.length,0);assert.equal(late.updates,updates);
    let finishRecovery;s.createBooking=async()=>{throw new Error('超时');};s.getBookings=()=>new Promise(resolve=>finishRecovery=resolve);const lateRecovery=confirm();const recovering=lateRecovery.submit();await Promise.resolve();lateRecovery.onUnload();const recoveryUpdates=lateRecovery.updates;finishRecovery([booking]);await recovering;assert.equal(redirects.length,0);assert.equal(lateRecovery.updates,recoveryUpdates);
    for(const [action,status,method]of [['cancel','cancelled','cancelBooking'],['abandon','withdrawn','abandonBooking']]){
      s[method]=async()=>{throw new Error('响应丢失');};s.getBooking=async()=>({...booking,status,statusText:'已结束',actions:{cancel:false,reschedule:false,abandon:false}});
      const detail=page('../miniprogram/pages/booking-detail/booking-detail.ts');detail.setData({id:'confirmed',booking,action,dialog:true,usableCode:true});await detail.confirmAction();assert.equal(detail.data.booking.status,status);assert.equal(detail.data.usableCode,false);assert.equal(detail.data.dialog,false);
    }
    let finishCancel;s.cancelBooking=()=>new Promise(resolve=>finishCancel=resolve);const detail=page('../miniprogram/pages/booking-detail/booking-detail.ts');detail.setData({id:'confirmed',booking,action:'cancel'});const cancel=detail.confirmAction();detail.onUnload();const detailUpdates=detail.updates;finishCancel({...booking,status:'cancelled'});await cancel;assert.equal(detail.updates,detailUpdates);assert.equal(toasts.length,0);
    s.cancelBooking=async()=>{throw new Error('超时');};s.getBooking=async()=>{throw new Error('断网');};
    const uncertain=page('../miniprogram/pages/booking-detail/booking-detail.ts');uncertain.setData({id:'confirmed',booking,action:'cancel',usableCode:true});await uncertain.confirmAction();assert.equal(uncertain.data.usableCode,false);assert(uncertain.data.codeStatus.includes('待确认'));
    const storage=new Map();global.wx.getStorageSync=k=>storage.get(k);global.wx.setStorageSync=(k,v)=>storage.set(k,v);global.wx.removeStorageSync=k=>storage.delete(k);
    const keys=[];s.cancelBooking=async(_id,context)=>{keys.push(context.requestId);throw new Error('断网');};
    for(let i=0;i<2;i++){const retry=page('../miniprogram/pages/booking-detail/booking-detail.ts');retry.setData({id:'confirmed',booking,action:'cancel'});await retry.confirmAction();retry.onUnload();}
    assert.equal(keys[0],keys[1],'重开页面须沿用未确认的操作号');
    console.log('PASS 写操作结果重查、重查失败保留未知状态及页面卸载后的跳转/更新隔离');
  }finally{Object.assign(s,saved);global.wx=oldWx;global.getApp=oldApp;}
};
