const assert = require('node:assert/strict');
function page(file) {
  let definition;
  global.Component = value => { definition = value; };
  delete require.cache[require.resolve(file)];
  require(file);
  delete global.Component;
  const instance = { data: JSON.parse(JSON.stringify(definition.data)), setData(value) { Object.assign(this.data, value); } };
  instance.observers = definition.observers;
  for (const [key, method] of Object.entries(definition.methods)) instance[key] = method.bind(instance);
  return instance;
}
exports.run = async () => {
  const app = { globalData: {} };
  global.getApp = () => app;
  const redirected = [];
  const oldWx = global.wx;
  global.wx = { ...oldWx, redirectTo: input => redirected.push(input.url), showToast() {} };
  const sessions = page('../miniprogram/pages/sessions/sessions.ts');
  sessions.setData({retestReportId:'report-test'});
  await sessions.refresh();
  if(sessions.data.dates.length<2)await sessions.changeMonth({detail:{month:sessions.data.calendarMonths.last}});
  assert(sessions.data.dates.length > 1);
  await sessions.selectDate({currentTarget:{dataset:{date:sessions.data.dates[1].value}}});
  await sessions.selectPeriod({detail:{value:'pm'}});
  assert(sessions.data.visibleSlots.length);
  assert(sessions.data.visibleSlots.every(slot => slot.date === sessions.data.date && Number(slot.time.slice(0,2)) >= 12));
  const calendarTimestamp = new Date(sessions.data.dates[0].value + 'T00:00:00').getTime();
  await sessions.selectCalendar({detail:{value:calendarTimestamp}});
  assert.equal(sessions.data.calendarValue,calendarTimestamp);
  assert(sessions.data.visibleSlots.every(slot => slot.date === sessions.data.dates[0].value));
  const slot = sessions.data.visibleSlots.find(row => row.status === 'open');
  const confirmation = page('../miniprogram/pages/booking-confirm/booking-confirm.ts');
  confirmation.onLoad({id:slot.id});
  await confirmation.refresh();
  await Promise.all([confirmation.submit(), confirmation.submit()]);
  assert.equal(redirected.length,1);
  assert(redirected[0].includes('booking-detail/booking-detail?id='));
  const { appointmentService } = require('../miniprogram/services/appointment.service.ts');
  assert.equal((await appointmentService.getBookings()).filter(row => row.status === 'reserved').length,1);
  const list = page('../miniprogram/pages/bookings/bookings.ts');
  await list.refresh();
  assert.equal(list.data.visibleBookings.length,1);
  await list.selectStatus({detail:{value:'all'}});
  assert.equal(list.data.visibleBookings.length,list.data.bookings.length);
  const failing = page('../miniprogram/pages/booking-confirm/booking-confirm.ts');
  failing.onLoad({id:'missing'}); await failing.refresh();
  assert(failing.data.error); assert.equal(failing.data.loading,false);
  const results = page('../miniprogram/pages/results/results.ts');
  await results.refresh();
  assert.equal(results.data.selected.collegeYear,3);
  assert.equal(results.data.selected.totalScore,68.3);
  await results.selectReport({detail:{value:'1'}});
  assert.equal(results.data.selected.collegeYear,2);
  const scoreCard = page('../miniprogram/components/score-report/score-report.ts');
  scoreCard.observers.report.call(scoreCard, results.data.selected);
  assert.equal(scoreCard.data.assessment.totalScore,null);
  scoreCard.showStandard({currentTarget:{dataset:{id:'sprint'}}});
  assert(scoreCard.data.popup); assert(scoreCard.data.selected.standards.length);
  scoreCard.close(); assert.equal(scoreCard.data.popup,false);
  // 历史整场只能从原单进入改约，改约目标按原轮次过滤。
  const selected=[];
  global.wx.navigateTo=input=>selected.push(input.url);
  const multiRound=page('../miniprogram/pages/sessions/sessions.ts');
  const oldSlots=appointmentService.getSlots,oldBookings=appointmentService.getBookings;
  try {
    appointmentService.getSlots=async()=>[
      {...slot,id:'old-session',roundId:'round-old'},
      {...slot,id:'same-round-session',roundId:'round-old'},
      {...slot,id:'next-session',roundId:'round-next'},
    ];
    appointmentService.getBookings=async()=>[
      {id:'next-booking',slotId:'next-session',status:'reserved',actions:{reschedule:true}},
      {id:'old-booking',slotId:'old-session',status:'reserved',actions:{reschedule:true}},
    ];
    multiRound.setData({bookingId:'old-booking'});
    await multiRound.refresh();
    assert.equal(multiRound.data.booking.id,'old-booking','改约原预约应按ID选择，不能取其他轮次第一条');
    assert(multiRound.data.slots.every(s=>s.roundId==='round-old'),'改约不展示其他轮次');
    multiRound.selectSlot({currentTarget:{dataset:{id:'next-session'}}});assert.equal(selected.length,0);
    multiRound.selectSlot({currentTarget:{dataset:{id:'same-round-session'}}});
    assert.equal(selected.pop(),'/pages/booking-confirm/booking-confirm?id=same-round-session&bookingId=old-booking');
    multiRound.stopChange();await multiRound.refresh();
    assert.equal(multiRound.data.bookingId,'','退出改约恢复两级预约首页');
    multiRound.selectSlot({currentTarget:{dataset:{id:'same-round-session'}}});assert.equal(selected.length,0);
  } finally {appointmentService.getSlots=oldSlots;appointmentService.getBookings=oldBookings;}
  const oldSlot=appointmentService.getSlot;
  try {
    appointmentService.getSlot=async()=>({...slot,cancelUntil:'2026-12-01T00:30:00.000Z',bookingDeadline:'2026-12-01T00:00:00.000Z',checkInDeadline:'2026-12-01T02:00:00.000Z'});
    const deadline=page('../miniprogram/pages/booking-confirm/booking-confirm.ts');deadline.onLoad({id:slot.id});await deadline.refresh();
    assert.equal(deadline.data.cancelUntilText,'2026-12-01 08:30');
    assert.equal(deadline.data.checkInDeadlineText,'2026-12-01 10:00');
    const template=require('node:fs').readFileSync(require('node:path').resolve(__dirname,'../miniprogram/pages/booking-confirm/booking-confirm.wxml'),'utf8');
    assert(template.includes('note="{{cancelUntilText}}"'),'取消截止使用独立字段的格式化结果');
  }finally{appointmentService.getSlot=oldSlot;}
  console.log('PASS 成绩批次切换、年级匹配与单项评分表展开');
  global.wx = oldWx;
  delete global.getApp;
  console.log('PASS 日期/时段筛选、预约提交防重、详情跳转与无效场次恢复');
};
