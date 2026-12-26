const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

exports.run = async root => {
  require('./miniprogram-runtime.cjs').run();
  const sourceRoot = path.join(root, 'miniprogram');
  const app = JSON.parse(fs.readFileSync(path.join(sourceRoot, 'app.json'), 'utf8'));
  const project = JSON.parse(fs.readFileSync(path.join(root, 'project.config.json'), 'utf8'));
  assert.equal(project.setting.es6, true, 'TDesign ESM 组件需要 JS 编译');
  assert.equal(project.setting.enhance, true, '保持增强编译开启');
  const iconCss = fs.readFileSync(path.join(sourceRoot, 'miniprogram_npm/tdesign-miniprogram/icon/icon.wxss'), 'utf8');
  assert(iconCss.includes('data:font/woff;base64,'), '图标字体必须已内嵌');
  assert(!/https:\/\/tdesign\.gtimg\.com\/icon\/[^)]+fonts/.test(iconCss), '图标不再请求外网字体');
  const { qrRows } = require('../miniprogram/utils/qrcode.ts');
  assert.deepEqual(qrRows(''), []);
  const qr = qrRows('TY20261201001');
  assert(qr.length >= 21 && qr.every(row => row.length === qr.length));
  assert.notDeepEqual(qr, qrRows('TY20261201002'), '预约码变化必须更新二维码');
  const { routes, navigate } = require('../miniprogram/utils/navigation.ts');
  const allPages = [...app.pages, ...(app.subPackages || []).flatMap(pkg => pkg.pages.map(page => pkg.root + '/' + page))];
  for (const route of Object.values(routes)) assert(allPages.includes(route.slice(1)), route);
  for (const tab of app.tabBar.list) assert(app.pages.includes(tab.pagePath));
  const registered = [...app.pages, ...(app.subPackages || []).flatMap(pkg => pkg.pages.map(page => pkg.root + '/' + page))];
  const queue = registered.map(page => path.join(sourceRoot, page + '.json'));
  if (app.tabBar.custom) queue.push(path.join(sourceRoot, 'custom-tab-bar/index.json'));
  const visited = new Set();
  while (queue.length) {
    const file = queue.pop();
    if (visited.has(file)) continue;
    visited.add(file);
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const [tag, component] of Object.entries(json.usingComponents || {})) {
      const stem = component.startsWith('tdesign-miniprogram/')
        ? path.join(sourceRoot, 'miniprogram_npm', component)
        : component.startsWith('/') ? path.join(sourceRoot, component.slice(1))
        : path.resolve(path.dirname(file), component);
      for (const ext of ['.json', '.wxml', '.wxss']) assert(fs.existsSync(stem + ext), `${tag}: ${stem + ext}`);
      assert(fs.existsSync(stem + '.ts') || fs.existsSync(stem + '.js'), `${tag}: 缺少脚本`);
      queue.push(stem + '.json');
    }
    const template = fs.readFileSync(file.replace(/\.json$/, '.wxml'), 'utf8');
    for (const tag of template.matchAll(/<([a-z]+-[a-z-]+)\b/g)) {
      if (['scroll-view', 'radio-group'].includes(tag[1])) continue;
      assert(json.usingComponents && json.usingComponents[tag[1]], `${file}: 未注册 ${tag[1]}`);
    }
  }
  const navigated = [];
  global.wx = { switchTab: value => navigated.push(['tab', value.url]), navigateTo: value => navigated.push(['page', value.url]) };
  navigate(routes.results); navigate(routes.result + '?id=report-2026');
  assert.equal(navigated[0][0], 'tab'); assert.equal(navigated[1][0], 'page');
  console.log(`PASS 页面路由及 ${visited.size} 个页面/组件的引用链（含 TDesign 构建产物）`);

  const { resultService } = require('../miniprogram/services/result.service.ts');
  const { appointmentService } = require('../miniprogram/services/appointment.service.ts');
  const { identityService } = require('../miniprogram/services/identity.service.ts');
  await require('./cloud-services.cjs').run();
  // 页面回归显式注入测试夹具；正式入口不再包含虚构数据。
  const fixture = require('./fixtures/student/fitness.mock.ts');
  Object.assign(resultService, fixture.mockResultService);
  Object.assign(identityService, fixture.mockIdentityService);
  Object.assign(appointmentService, fixture.mockAppointmentService);
  Object.assign(require('../miniprogram/admin/services/admin.service.ts').adminService,
    require('./fixtures/admin/mock.ts').createAdminMock());
  const studentQueries=require('../miniprogram/services/student-query.service.ts').studentQueryService;
  studentQueries.slotBrowser=async q=>{
    const slots=(await appointmentService.getSlots()).slice().sort((a,b)=>a.date.localeCompare(b.date)||a.time.localeCompare(b.time)),bookings=await appointmentService.getBookings(),rounds=new Map(slots.map(s=>[s.id,s.roundId])),active=bookings.filter(b=>['reserved','checked_in','entered'].includes(b.status));
    const requested=bookings.find(b=>b.id===q.bookingId&&b.actions.reschedule),round=requested?rounds.get(requested.slotId):undefined,bookingId=requested&&round?requested.id:'',candidates=bookingId?slots.filter(s=>s.roundId===round):slots;
    const month=q.month||q.date?.slice(0,7)||candidates[0]?.date.slice(0,7)||new Date().toISOString().slice(0,7),calendar=candidates.filter(s=>s.date.startsWith(month)),selected=q.date&&calendar.some(s=>s.date===q.date)?q.date:calendar[0]?.date||month+'-01';
    const rows=candidates.filter(s=>s.date===selected&&(q.period==='all'||(Number(s.time.slice(0,2))<12?'am':'pm')===q.period)).map(s=>({...s,activeBookingId:active.find(b=>rounds.get(b.slotId)===s.roundId)?.id||''}));
    const activeBookings=active.map(b=>{const s=slots.find(x=>x.id===b.slotId);return {id:b.id,slotId:b.slotId,roundId:s?.roundId||'',date:b.date||s?.date||'',time:b.time||s?.time||'',startAt:s?.startAt||'',endAt:s?.endAt||'',retest:!!b.retest,items:(b.items||[]).map(i=>({code:i.code,name:i.name}))}});
    return {items:rows.slice((q.page-1)*20,q.page*20),total:rows.length,page:q.page,pageSize:20,date:selected,calendar,months:{first:candidates[0]?.date.slice(0,7)||month,last:candidates.at(-1)?.date.slice(0,7)||month},booking:bookingId?requested:active[0]||null,bookingId,activeBookings};
  };
  studentQueries.bookings=async(page,status)=>{const all=await appointmentService.getBookings();const rows=status==='active'?all.filter(b=>['reserved','checked_in','entered'].includes(b.status)):all;return {items:rows.slice((page-1)*20,page*20),page,pageSize:20,total:rows.length}};
  studentQueries.reports=async(page)=>{const rows=await resultService.getReports();return {items:rows.slice((page-1)*20,page*20).map(r=>({...r,items:[]})),page,pageSize:20,total:rows.length}};
  const adminFixture=require('../miniprogram/admin/services/admin.service.ts').adminService;
  const fixtureBookingPage=adminFixture.getBookingPage;
  adminFixture.getBookingPage=async q=>({...await fixtureBookingPage(q),sessions:await adminFixture.getSessions()});
  const teacherQueries=require('../miniprogram/admin/services/query.service.ts').teacherQueryService;
  teacherQueries.workbench=async page=>{const rows=await adminFixture.getSessions();return {items:rows.slice((page-1)*20,page*20),page,pageSize:20,total:rows.length,day:'2026-11-29',counts:{booked:0,checkedIn:0}}};
  teacherQueries.options=async page=>{const rows=await adminFixture.getSessions();return {items:rows.slice((page-1)*20,page*20),page,pageSize:20,total:rows.length}};
  Object.assign(require('../miniprogram/services/support.service.ts').supportService,
    require('./fixtures/student/support.mock.ts').mockSupportService);
  const first = await resultService.getReport('report-2026');
  first.items[0].value = -999;
  assert.notEqual((await resultService.getReport('report-2026')).items[0].value, -999);
  const report = await resultService.getReport('report-2026');
  assert(report.items.some(item => item.value === 0 && item.score === 10));
  assert((await resultService.getReport('report-2025')).items.some(item => item.value === null && item.status === 'missing'));
  require('./scoring.cjs').run();
  assert.deepEqual(await resultService.getReports({ academicYear: 'unknown' }), []);
  const filtered = await resultService.getReports({ academicYear: '2025—2026' });
  assert(filtered.length && filtered.every(item => item.academicYear === '2025—2026'));
  await assert.rejects(resultService.getReport('invalid'), error => error.code === 'NOT_FOUND');
  assert(Array.isArray(await appointmentService.getBookings()));
  await assert.rejects(identityService.bindStudent({studentNo:'0001',name:'测试'}), error => error.code === 'NOT_IMPLEMENTED');
  await require('./appointment.cjs').run();
  await require('./booking-pages.cjs').run();
  await require('./student-ux.cjs').run();
  await require('./mutation-recovery.cjs').run();
  await require('./admin-contact.cjs').run();
  await require('./admin.cjs').run();
  await require('./admin-pages.cjs').run();
  await require('./tab-navigation.cjs').run();
  const { loadResource, invalidateResource } = require('../miniprogram/utils/resource.ts');
  const owner = {}; const state = {};
  const update = value => Object.assign(state, value);
  let resolveOld;
  const old = loadResource(owner, () => new Promise(resolve => { resolveOld = resolve; }), update, value => ({value}));
  await loadResource(owner, async () => 'new', update, value => ({value}));
  resolveOld('old'); await old;
  assert.equal(state.value, 'new'); assert.equal(state.loading, false);
  let rejectOld;
  const failing = loadResource(owner, () => new Promise((_, reject) => { rejectOld = reject; }), update, value => ({value}));
  await loadResource(owner, async () => 'latest', update, value => ({value}));
  rejectOld(new Error('过期错误')); await failing;
  assert.equal(state.error, ''); assert.equal(state.value, 'latest');
  let finish;
  const pending = loadResource(owner, () => new Promise(resolve => { finish = resolve; }), update, value => ({value}));
  invalidateResource(owner); finish('after unload'); await pending;
  assert.equal(state.value, 'latest');
  await loadResource(owner, async () => { throw new Error('加载失败'); }, update, value => ({value}));
  assert.equal(state.error, '加载失败'); assert.equal(state.loading, false);
  console.log('PASS 页面请求竞态、过期错误、卸载失效与失败恢复状态');
  await require('./super-entry.cjs').run();
  await require('./super-return.cjs').run();
  await require('./exempt-readonly.cjs').run();
  await require('./result-entry.cjs').run();
  await require('./exempt-upload.cjs').run();
  await require('./exempt-withdraw.cjs').run();
  await require('./query-budget.cjs').run();
  await require('./notifications.cjs').run();
  await require('./feedback.cjs').run();
  await require('./component-packaging.cjs').run();
  await require('./local-transport.cjs').run();
  await require('./retest-entry.cjs').run(root);
  delete global.wx;
};
