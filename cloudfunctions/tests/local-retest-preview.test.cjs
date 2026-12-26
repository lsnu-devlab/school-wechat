// 仅本地演示（SPORTS_LOCAL_DEV=1）的补考状态机回归：选择补测场次 → 预约成功 → 报告待补测 → 取消后回到可预约。
// 状态机从 web-server.cjs 抽到 support/local-retest.cjs，正式云函数不加载它；这里直接做纯逻辑测试。
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createLocalRetestPreview,retestStates,localRetest}=require('./support/local-retest.cjs')

const report=(id)=>({id,academicYear:'2026—2027',items:[]})
const payload=(data)=>({success:true,data})
const event=(action,extra={})=>({action,accessToken:'demo-token',...extra})
const reports=result=>result.data
const byId=(list,id)=>list.find(row=>row.id===id)

test('本地演示补考状态机：可预约→选补测场次→预约成功转待补测→取消回到可预约',()=>{
  const preview=createLocalRetestPreview({enabled:true,forcedState:'eligible'})
  // 默认：所有成绩报告都下发 eligible（可预约），带后端原因和次数。
  const initial=preview('fitness',event('getReports'),payload([report('report-a'),report('report-b')]))
  for(const row of reports(initial)){
    assert.equal(row.retest.status,'eligible')
    assert.equal(row.retest.reasonText,'本次体测可申请补测，请在截止前预约')
    assert.equal(row.retest.attemptsUsed,0)
    assert.equal(row.retest.attemptsLimit,2)
  }
  // 选补测场次（带 retestReportId）只记录选择，不改预约入参；场次页无报告 id 的请求清空选择。
  const slots=preview('appointment',event('getSlotBrowser',{args:[{date:'2026-12-27',retestReportId:'report-a'}]}),payload({items:[{id:'slot-3'}]}))
  assert.deepEqual(slots.data.items,[{id:'slot-3'}])
  const booking=preview('appointment',event('createBooking',{args:[{slotId:'slot-3'}]}),payload({id:'booking-1',slotId:'slot-3'}))
  assert.equal(booking.success,true)
  // 预约成功后：被选中的报告变 pending、指向真实预约单、已用 1 次；其它报告不受影响。
  const pending=reports(preview('fitness',event('getReports'),payload([report('report-a'),report('report-b')])))
  assert.equal(byId(pending,'report-a').retest.status,'pending')
  assert.equal(byId(pending,'report-a').retest.pendingBookingId,'booking-1')
  assert.equal(byId(pending,'report-a').retest.attemptsUsed,1)
  assert.equal(byId(pending,'report-a').retest.reasonText,'已预约补测，请按预约时间到场')
  assert.equal(byId(pending,'report-b').retest.status,'eligible')
  // getReport / getReportPage 同样带出 pending。
  const detail=preview('fitness',event('getReport'),payload(report('report-a')))
  assert.equal(detail.data.retest.status,'pending')
  assert.equal(detail.data.retest.pendingBookingId,'booking-1')
  const page=preview('fitness',event('getReportPage'),payload({items:[report('report-a'),report('report-b')],total:2,page:1,pageSize:20}))
  assert.equal(byId(page.data.items,'report-a').retest.status,'pending')
  assert.equal(byId(page.data.items,'report-b').retest.status,'eligible')
  // 取消预约：报告回到可预约，待补测指针清空。
  preview('appointment',event('cancelBooking',{args:['booking-1']}),payload({id:'booking-1',status:'cancelled'}))
  const restored=reports(preview('fitness',event('getReports'),payload([report('report-a'),report('report-b')])))
  assert.equal(byId(restored,'report-a').retest.status,'eligible')
  assert.equal(byId(restored,'report-a').retest.pendingBookingId,undefined)
  assert.equal(byId(restored,'report-a').retest.attemptsUsed,0)
})

test('本地演示补考状态机：未选择补测/普通预约/其他令牌都不影响报告状态',()=>{
  const preview=createLocalRetestPreview({enabled:true,forcedState:'eligible'})
  // 普通选场（没有 retestReportId）→ 普通预约：报告仍为 eligible。
  preview('appointment',event('getSlotBrowser',{args:[{date:'2026-12-27'}]}),payload({items:[{id:'slot-1'}]}))
  preview('appointment',event('createBooking',{args:[{slotId:'slot-1'}]}),payload({id:'normal-booking'}))
  let rows=reports(preview('fitness',event('getReports'),payload([report('report-a')])))
  assert.equal(rows[0].retest.status,'eligible')
  // 选择补测后，又发起不带 retestReportId 的选场（退出补测）→ 清空选择，后续普通预约不转 pending。
  preview('appointment',event('getSlotBrowser',{args:[{retestReportId:'report-a'}]}),payload({items:[]}))
  preview('appointment',event('getSlotBrowser',{args:[{date:'2026-12-27'}]}),payload({items:[{id:'slot-1'}]}))
  preview('appointment',event('createBooking',{args:[{slotId:'slot-1'}]}),payload({id:'normal-booking-2'}))
  rows=reports(preview('fitness',event('getReports'),payload([report('report-a')])))
  assert.equal(rows[0].retest.status,'eligible')
  // 不同登录令牌互不影响。
  preview('appointment',event('getSlotBrowser',{accessToken:'other',args:[{retestReportId:'report-a'}]}),payload({items:[]}))
  preview('appointment',event('createBooking',{accessToken:'other',args:[{slotId:'slot-9'}]}),payload({id:'other-booking'}))
  preview('appointment',event('getSlotBrowser',{args:[{retestReportId:'report-a'}]}),payload({items:[]}))
  preview('appointment',event('createBooking',{args:[{slotId:'slot-3'}]}),payload({id:'booking-1'}))
  const mine=reports(preview('fitness',event('getReports'),payload([report('report-a')])))
  assert.equal(mine[0].retest.pendingBookingId,'booking-1','其它令牌的预约不能改变当前学生的报告')
  const other=preview('fitness',event('getReports',{accessToken:'other'}),payload([report('report-a')])).data
  assert.equal(other[0].retest.status,'pending')
  assert.equal(other[0].retest.pendingBookingId,'other-booking','两个令牌的待补测指针互不覆盖')
  // 非成绩/非预约组原样返回。
  const untouched=payload({ok:true})
  assert.equal(preview('admin',event('getStudents'),untouched),untouched)
  // 失败响应不装饰、不改状态。
  assert.deepEqual(preview('fitness',event('getReports'),{success:false,error:{code:'X'}}),{success:false,error:{code:'X'}})
})

test('本地演示补考状态机：强制状态与 rotate 五态、关闭与重开',()=>{
  // SPORTS_RETEST_STATE 指定单态：closed → 全部隐藏态；ineligible/no_session 按状态给原因。
  for(const status of ['pending','ineligible','no_session','closed']){
    const preview=createLocalRetestPreview({enabled:true,forcedState:status})
    const rows=reports(preview('fitness',event('getReports'),payload([report('report-a'),report('report-b')])))
    assert(rows.every(row=>row.retest.status===status),`强制 ${status} 应作用于全部报告`)
    assert.equal(rows[0].retest.reasonText,localRetest(status).reasonText)
  }
  // rotate：按报告 ID 分配五态，五种状态都能出现（不写死日期/报告）。
  const rotate=createLocalRetestPreview({enabled:true,forcedState:'rotate'})
  const ids=Array.from({length:40},(_,index)=>report('r'+index))
  const seen=new Set(reports(rotate('fitness',event('getReports'),payload(ids))).map(row=>row.retest.status))
  assert.deepEqual([...seen].sort(),[...retestStates].sort())
  // 非法 forcedState 按 rotate 兜底（保持原演示行为），不会下发未定义状态。
  const fallback=createLocalRetestPreview({enabled:true,forcedState:'unknown-state'})
  assert.ok(retestStates.includes(fallback('fitness',event('getReports'),payload([report('r0')])).data[0].retest.status))
  // reset 清空所有令牌的演示态。
  const preview=createLocalRetestPreview({enabled:true,forcedState:'eligible'})
  preview('appointment',event('getSlotBrowser',{args:[{retestReportId:'report-a'}]}),payload({items:[]}))
  preview('appointment',event('createBooking'),payload({id:'booking-1'}))
  assert.equal(preview('fitness',event('getReports'),payload([report('report-a')])).data[0].retest.status,'pending')
  preview.reset()
  assert.equal(preview('fitness',event('getReports'),payload([report('report-a')])).data[0].retest.status,'eligible')
  // 正式模式（enabled=false）：不装饰、不写内存。
  const disabled=createLocalRetestPreview({enabled:false})
  const plain=payload([report('report-a')])
  assert.equal(disabled('fitness',event('getReports'),plain),plain)
})

test('本地开发默认保留后端补测资格，只有显式指定有效状态才预览', () => {
  const {createLocalRetestFromEnvironment} = require('./support/local-retest.cjs')
  const report = {success:true,data:{id:'report',retest:{status:'ineligible',reasonText:'免测成绩'}}}
  const event = {action:'getReport'}
  for (const env of [{SPORTS_LOCAL_DEV:'1'}, {SPORTS_LOCAL_DEV:'1',SPORTS_RETEST_STATE:'typo'}, {SPORTS_RETEST_STATE:'eligible'}]) {
    assert.strictEqual(createLocalRetestFromEnvironment(env)('fitness',event,report),report)
  }
  const preview = createLocalRetestFromEnvironment({SPORTS_LOCAL_DEV:'1',SPORTS_RETEST_STATE:'eligible'})
  assert.equal(preview('fitness',event,report).data.retest.status,'eligible')
})
