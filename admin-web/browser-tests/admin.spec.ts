import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { parseCsv } from '../../miniprogram/admin/services/csv'
import type { AdminSession } from '../../miniprogram/admin/models'
async function openSidebar(page: Page, title: string) {
  const sidebar=page.locator('.sidebar'),target=sidebar.getByText(title,{exact:true})
  const groups:Record<string,string>={'账号管理':'系统管理','场次配置':'体测业务','预约查询':'体测业务','免测审核':'体测业务','体测统计':'成绩与统计','成绩管理':'成绩与统计','成绩导入':'成绩与统计','学生名单':'组织管理','学院管理':'组织管理','本院体测成绩':'成绩与统计'}
  if(groups[title]){
    const group=sidebar.locator('.t-submenu').filter({has:page.getByText(groups[title],{exact:true})}).first()
    // 学院仅获一个菜单项时，工作台直接渲染该项，不创建折叠分组。
    if(await group.count()){
      if(!await group.evaluate(node=>node.classList.contains('t-is-opened')))await sidebar.getByText(groups[title],{exact:true}).click()
      await expect(group).toHaveClass(/t-is-opened/)
    }
  }
  await target.click()
  if(title!=='系统管理'&&title!=='成绩与统计')await expect(page.locator('main h1').first()).toHaveText(title==='成绩管理'?'学生成绩':title)
}
async function openImport(page: Page) {
  await page.goto('/#import')
  await page.getByPlaceholder('请选择测试轮次').click()
  await page.getByText('浏览器回归轮次 · 2026—2027（第1次）',{exact:true}).click()
  await page.locator('.t-form__item').filter({hasText:'批次名称'}).locator('input').fill('浏览器回归批次')
  await expect(page.getByPlaceholder('选择轮次后自动填写')).toHaveValue('2026—2027')
}
test.beforeEach(async ({ page, request }, testInfo) => {
  await request.post(`http://127.0.0.1:${process.env.TEST_SQL_PORT || '5190'}/__reset`)
  if (testInfo.title.startsWith('登录')) return
  await page.goto('/#login')
  const system=testInfo.title.startsWith('账号管理')||testInfo.title.includes('分配学院导出权限')
  await page.getByPlaceholder('请输入管理员账号').fill(system?'system-test':'admin-test')
  await page.getByPlaceholder('请输入密码').fill(system?'System-test-123!':'private-test-password')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: system?'系统管理':'工作概览', exact: true }),
  ).toBeVisible()
  if(system)await openSidebar(page,'系统管理')
})
const scoreCsv =
  '学号,姓名,性别,年级,身高,体重,肺活量,50米跑,坐位体前屈,立定跳远,力量,耐力跑\r\n2026001001,陈同学,男,1,172,62,3800,7.8,12,230,12,245'

test('学校复审学院送审的免测申请，驳回后学生重新提交',async({page,request})=>{
 const base=`http://127.0.0.1:${process.env.TEST_SQL_PORT||'5190'}`
 async function call(group:string,action:string,args:unknown[],accessToken?:string){
  const response=await request.post(base+'/'+group,{data:{action,args,accessToken}})
  const result=await response.json()
  expect(result.success,JSON.stringify(result)).toBe(true)
  return result.data
 }
 const school=await page.evaluate(()=>JSON.parse(sessionStorage.getItem('fitness-cloudbase-session-v1')!).accessToken as string)
 const system=(await call('auth','login',['system-test','System-test-123!'])).accessToken
 const [person]=(await call('admin','getStudentPage',[{page:1,pageSize:1}],school)).items
 const password='Browser-test-password-123!'
 await call('auth','provisionAccount',[{username:'exempt-student',password,studentId:person.id}],system)
 await call('auth','provisionAccount',[{username:'exempt-college',password,role:'college_administrator',college:person.college,permissions:[]}],system)
 const student=(await call('auth','login',['exempt-student',password])).accessToken
 const college=(await call('auth','login',['exempt-college',password])).accessToken
 const today=new Date(Date.now()+8*3600000)
 const year=today.getUTCFullYear()-(today.getUTCMonth()<8?1:0)
 const round=await call('admin','createRound',[{name:'两级免测审核测试',academicYear:year+'—'+(year+1),sequence:1}],school)
 const input={roundId:round.id,reasonCode:'injury',reasonText:'申请免测并提供诊断证明',attachments:[
  {fileId:`cloud://test-env/exempt/${person.id}/proof.pdf`,fileName:'诊断.pdf',mime:'application/pdf',sizeBytes:1234},
 ]}
 const application=await call('appointment','submitExemption',[input],student)
 expect((await call('admin','getExemptionPage',[{page:1,pageSize:20}],school)).total).toBe(0)
 const forwarded=await call('admin','reviewExemption',[{id:application.id,version:application.version,approve:true,reason:'学院初审通过'}],college)
 expect(forwarded.status).toBe('pending_school')

 await page.goto('/#exemptions')
 await expect(page.getByRole('heading',{name:'免测审核',exact:true})).toBeVisible()
 const row=page.getByRole('row').filter({hasText:'两级免测审核测试'})
 await expect(row).toContainText('待学校审核')
 await row.getByRole('button',{name:'查看材料'}).click()
 await expect(page.getByText('学院初审通过',{exact:true})).toBeVisible()
 await page.getByRole('button',{name:'驳回申请',exact:true}).click()
 await page.getByPlaceholder('请填写审核结论说明，学生可查看此内容').fill('请补充诊断证明的有效期')
 const reviewed=page.waitForResponse(response=>response.url().endsWith('/admin')&&response.request().postDataJSON()?.action==='reviewExemption')
 await page.getByRole('button',{name:'确认驳回',exact:true}).click()
 const result=await (await reviewed).json()
 expect(result.success).toBe(true)
 const [rejected]=await call('appointment','getMyExemptions',[],student)
 expect(rejected.status).toBe('rejected')
 expect(rejected.reviewReason).toBe('请补充诊断证明的有效期')
 const revised=await call('appointment','submitExemption',[{...input,reasonText:'已补充诊断证明有效期',attachments:[],
  previousApplicationId:rejected.id,retainedAttachmentIds:[rejected.attachments[0].id]}],student)
 expect(revised.status).toBe('pending')
 expect(revised.id).not.toBe(rejected.id)
})

test('真实统计四页签按需分页并导出已应用筛选的XLSX',async({page})=>{
 test.setTimeout(60000)
 const calls:{action:string;args:Record<string,unknown>[]}[]=[],errors:string[]=[]
 page.on('pageerror',error=>errors.push(error.message))
 page.on('request',r=>{if(r.method()==='POST'){const body=r.postDataJSON();if(['getStatistics','getStudentScorePage'].includes(body?.action))calls.push(body)}})
 await openSidebar(page,'体测统计')
 await expect(page.getByRole('heading',{name:'体测统计',exact:true})).toBeVisible()
 await expect(page.locator('.statistics-charts canvas')).toHaveCount(4)
 expect(calls.some(r=>r.action==='getStudentScorePage')).toBe(false)
 expect(calls.some(r=>r.action==='getStatistics'&&r.args[0].pageSize===20)).toBe(true)
 await page.getByText('单项分析',{exact:true}).click()
 await expect.poll(()=>calls.some(r=>r.action==='getStatistics'&&r.args[0].itemCode==='vital')).toBe(true)
 await page.getByText('历年对比',{exact:true}).click()
 await expect.poll(()=>calls.some(r=>r.action==='getStatistics'&&r.args[0].group==='year')).toBe(true)
 const download=page.waitForEvent('download');await page.getByRole('button',{name:'导出报表',exact:true}).click()
 const file=await download;expect(file.suggestedFilename()).toBe('体测统计报表.xlsx')
 const {default:ExcelJS}=await import('exceljs'),workbook=new ExcelJS.Workbook()
 await workbook.xlsx.readFile((await file.path())!)
 expect(workbook.worksheets).toHaveLength(1)
 expect(workbook.worksheets[0]!.getRow(1).values).toContain('成绩记录数')
 expect(workbook.worksheets[0]!.rowCount).toBeGreaterThan(1)
 await page.getByText('学生明细',{exact:true}).click()
 await expect(page.getByRole('heading',{name:'学生成绩',exact:true})).toBeVisible()
 await expect.poll(()=>calls.some(r=>r.action==='getStudentScorePage'&&r.args[0].page===1&&r.args[0].pageSize===20)).toBe(true)
 expect(errors).toEqual([])
})

test('学院管理新增编辑，场次使用TDesign多选学院年级并保存范围',async({page})=>{
 test.setTimeout(60000)
 await openSidebar(page,'学院管理')
 await page.getByRole('button',{name:'新增学院',exact:true}).click()
 await page.getByPlaceholder('填写学院名称').fill('新设学院')
 await page.locator('.t-dialog:visible').getByRole('button',{name:'确认',exact:true}).click()
 const row=page.locator('tr').filter({hasText:'新设学院'})
 await row.getByRole('button',{name:'编辑',exact:true}).click()
 await page.getByPlaceholder('填写学院名称').fill('新设学院更新')
 await page.locator('.t-dialog:visible').getByRole('button',{name:'确认',exact:true}).click()
 await expect(page.locator('tr').filter({hasText:'新设学院更新'})).toBeVisible()
 await openSidebar(page,'场次配置')
 await page.getByRole('button',{name:'新建补考场次',exact:true}).click()
 const drawer=page.locator('.t-drawer').filter({has:page.getByPlaceholder('如：秋季体测 · 第二批')})
 await drawer.getByPlaceholder('如：秋季体测 · 第二批').fill('限定学院年级场次')
 await drawer.locator('.project-item').filter({hasText:'肺活量'}).locator('input').fill('2')
 await drawer.getByPlaceholder('全部学院（可多选指定学院）').click()
 await page.locator('.t-select-option').getByText('新设学院更新',{exact:true}).click()
 await drawer.getByPlaceholder('如：秋季体测 · 第二批').click()
 await drawer.getByPlaceholder('全部年级（可多选指定年级）').click()
 await page.locator('.t-select-option').getByText('大一',{exact:true}).click()
 await drawer.getByPlaceholder('如：秋季体测 · 第二批').click()
 await drawer.getByPlaceholder('请选择校区').click()
 await page.locator('.t-select-option').getByText('海棠校区',{exact:true}).click()
 await drawer.locator('.t-form__item').filter({hasText:'测试地点'}).locator('input').fill('北操场')
 await drawer.getByRole('button',{name:'保存场次',exact:true}).click()
 await expect(drawer).not.toHaveClass(/t-drawer--open/)
 const session=page.locator('tr').filter({hasText:'限定学院年级场次'})
 await expect(session).toContainText('新设学院更新')
 await expect(session).toContainText('大一')
 await session.getByRole('button',{name:'编辑',exact:true}).click()
 await expect(drawer).toHaveClass(/t-drawer--open/)
 await expect(drawer).toContainText('新设学院更新')
 await expect(drawer).toContainText('大一')
 await page.screenshot({path:'test-results/session-college-scope.png',fullPage:true})
})

test('系统管理员分配学院导出权限，学院菜单、深链接和导出范围遵守授权',async({page,request})=>{
  test.setTimeout(60000)
  const errors:string[]=[]
  page.on('pageerror',error=>errors.push(error.message))
  page.on('console',message=>{if(message.type()==='warning'&&message.text().includes('[Vue warn]'))errors.push(message.text())})
  const base=`http://127.0.0.1:${process.env.TEST_SQL_PORT||'5190'}`
  const token=await page.evaluate(()=>JSON.parse(sessionStorage.getItem('fitness-cloudbase-session-v1')!).accessToken as string)
  const response=await request.post(base+'/auth',{data:{action:'provisionAccount',accessToken:token,args:[{username:'college-browser',password:'Browser-test-password-123!',role:'college_administrator',college:'人工智能与机器人学院',permissions:['students.view','reports.view']}]}})
  expect((await response.json()).success).toBe(true)
  await openSidebar(page,'账号管理')
  const row=page.locator('tr').filter({hasText:'college-browser'})
  await row.getByRole('button',{name:'分配权限',exact:true}).click()
  const dialog=page.locator('.t-dialog:visible')
  await dialog.getByText('导出本院体测成绩',{exact:true}).click()
  await dialog.getByRole('button',{name:'确认',exact:true}).click()
  await expect(dialog).toBeHidden()
  await expect(row).toContainText('3 项权限')
  // 跨身份缓存的学校页签和直达 hash 不能打开学校页面。
  await page.getByRole('button',{name:'退出登录',exact:true}).click()
  await page.getByPlaceholder('请输入管理员账号').fill('college-browser')
  await page.getByPlaceholder('请输入密码').fill('Browser-test-password-123!')
  await page.getByRole('button',{name:'登录',exact:true}).click()
  await expect(page.getByRole('heading',{name:'本院工作概览',exact:true})).toBeVisible()
  const sidebar=page.locator('.sidebar')
  for(const name of ['账号管理','场次配置','成绩导入','成绩管理'])await expect(sidebar.getByText(name,{exact:true})).toHaveCount(0)
  await openSidebar(page,'预约查询')
  await expect(page.getByRole('heading',{name:'预约查询',exact:true})).toBeVisible()
  await page.goto('/#accounts')
  await expect(page.getByRole('heading',{name:'本院工作概览',exact:true})).toBeVisible()
  await expect(page).toHaveURL(/#overview$/)
  await openSidebar(page,'学生名单')
  await expect(page.getByRole('button',{name:'导入学生名单',exact:true})).toHaveCount(0)
  await expect(page.getByRole('button',{name:'导出当前名单',exact:true})).toHaveCount(0)
  await page.goto('/#college-statistics')
  await page.getByText('项目名额与签到',{exact:true}).click()
  // #75 接入真实统计后不再注入样例；学院端保留该页签、只看本院校区，且不显示学校专用的单项分析。
  await expect(page.getByRole('heading',{name:'项目名额与签到',exact:true})).toBeVisible()
  await expect(page.locator('main .table-wrap thead')).toContainText('校区')
  await expect(page.locator('main .table-wrap thead')).toContainText('签到率')
  await expect(page.getByText('单项分析',{exact:true})).toHaveCount(0)
  await page.goto('/#students')
  await sidebar.getByText('成绩与统计',{exact:true}).click()
  await sidebar.getByText('本院体测成绩',{exact:true}).click()
  const download=page.waitForEvent('download')
  await page.getByRole('button',{name:/^导出/}).click()
  const saved=await download
  expect(saved.suggestedFilename()).toMatch(/\.xlsx$/)
  const {default:ExcelJS}=await import('exceljs'),workbook=new ExcelJS.Workbook()
  await workbook.xlsx.readFile((await saved.path())!)
  const sheet=workbook.worksheets[0]!
  expect(sheet.rowCount).toBeGreaterThan(1)
  for(let number=2;number<=sheet.rowCount;number++)expect(sheet.getRow(number).getCell(3).text).toBe('人工智能与机器人学院')
  await page.getByRole('button',{name:'查看详情',exact:true}).first().click()
  await expect(page.getByRole('button',{name:'返回成绩列表',exact:true})).toBeVisible()
  await expect(page.locator('.t-drawer--open')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('登录密码可显示隐藏，输错三次后服务端拒绝当天再次登录', async ({ page }) => {
  await page.goto('/#login')
  await page.getByPlaceholder('请输入管理员账号').fill('admin-test')
  const password = page.getByPlaceholder('请输入密码')
  await password.fill('incorrect-password')
  await expect(password).toHaveAttribute('type', 'password')
  await page.locator('.login-card .t-icon-browse-off').click()
  await expect(password).toHaveAttribute('type', 'text')
  await page.locator('.login-card .t-icon-browse').click()
  await expect(password).toHaveAttribute('type', 'password')
  const submit = page.getByRole('button', { name: '登录', exact: true })
  for (let i = 0; i < 3; i++) {
    await password.fill('incorrect-password')
    await submit.click()
    await expect(password).toHaveValue('')
    await expect(submit).toBeEnabled()
  }
  await password.fill('private-test-password')
  await submit.click()
  await expect(page.getByText('今日密码尝试次数已用完，请于北京时间明日零点后重试', { exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: '管理平台登录', exact: true })).toBeVisible()
})

test('场次标题操作按钮保持成组靠右，窄窗口不溢出', async ({ page }) => {
  await page.goto('/#sessions')
  for (const width of [1800, 900, 640]) {
    await page.setViewportSize({ width, height: 1000 })
    const heading = page.locator('.sessions-heading')
    const round = heading.getByRole('button', { name: '新建轮次', exact: true })
    const session = heading.getByRole('button', { name: '新建普通预约场次', exact: true })
    await expect(round).toBeVisible()
    await expect(session).toBeVisible()
    const boxes = await Promise.all([heading.boundingBox(), round.boundingBox(), session.boundingBox()])
    const [container, left, right] = boxes
    expect(container && left && right).toBeTruthy()
    if (!container || !left || !right) throw new Error('缺少按钮布局信息')
    expect(right.y).toBeGreaterThanOrEqual(left.y - 1)
    expect(left.x).toBeGreaterThanOrEqual(container.x)
    expect(right.x + right.width).toBeLessThanOrEqual(container.x + container.width + 1)
    expect(right.x).toBeGreaterThanOrEqual(container.x)
    expect(left.x + left.width).toBeLessThanOrEqual(container.x + container.width + 1)
  }
  await page.getByRole('button', { name: '新建轮次', exact: true }).click()
  await expect(page.locator('.t-dialog').filter({ hasText: '新建测试轮次' })).toBeVisible()
})

test('刷新只旋转原图标且等待实际请求结束，不插入额外加载圆圈',async({page})=>{
 await page.goto('/#bookings')
 const button=page.getByRole('button',{name:'刷新',exact:true});await expect(button).toBeEnabled()
 let release!:()=>void,intercepted=0;const pending=new Promise<void>(r=>release=r)
 await page.route('**/admin',async route=>{const body=route.request().postDataJSON();if(body?.action==='getBookingPage'){intercepted++;await pending}await route.continue()})
 try{
  await button.click();await expect(button).toBeDisabled();await expect(button.locator('.refresh-icon.is-refreshing')).toHaveCount(1);await expect(button.locator('.t-loading')).toHaveCount(0)
  await expect(page.getByRole('button',{name:'刷新当前页',exact:true}).locator('.refresh-icon.is-refreshing')).toHaveCount(1)
  expect(intercepted).toBe(1)
 }finally{release()}
 await expect(button).toBeEnabled();await expect(button.locator('.is-refreshing')).toHaveCount(0)
 await expect(page.getByRole('button',{name:'刷新当前页',exact:true}).locator('.is-refreshing')).toHaveCount(0)
})

test('成绩XLSX按项目ID匹配测量列，男女力量和耐力列正确',async({page})=>{
 test.setTimeout(60000)
 await page.goto('/#results')
 await page.getByText('批次管理',{exact:true}).click()
 await page.getByRole('row').filter({hasText:'秋季体测 · 第一批'}).getByRole('button',{name:'查看学生成绩',exact:true}).click()
 await expect(page.getByText('已限定测试批次',{exact:true})).toBeVisible()
 const download=page.waitForEvent('download');await page.getByRole('button',{name:'导出 XLSX',exact:true}).click()
 const file=await(await download).path();expect(file).toBeTruthy()
 const {default:ExcelJS}=await import('exceljs'),book=new ExcelJS.Workbook();await book.xlsx.readFile(file!)
 const sheet=book.worksheets[0]!,headers=sheet.getRow(1).values as unknown[]
 function measurements(no:string,names:string[]){let row:import('exceljs').Row|undefined;sheet.eachRow(r=>{if(String(r.getCell(1).value)===no)row=r});expect(row).toBeTruthy();return names.map(name=>{const index=headers.findIndex(h=>String(h).replace(/\s+/g,'')===name+'测量值');expect(index).toBeGreaterThan(0);return row!.getCell(index).value})}
 expect(measurements('2026001001',['身高','体重','肺活量','50米跑','坐位体前屈','立定跳远','引体向上','1000米跑'])).toEqual([172,62,3800,7.8,18,230,12,245])
 expect(measurements('2026001002',['身高','体重','肺活量','50米跑','坐位体前屈','立定跳远','仰卧起坐','800米跑'])).toEqual([162,52,3000,8.8,18,185,40,235])
})

test('预约查询按服务端分页并随筛选重查，不调用全量预约接口',async({page})=>{
 const requests:{action:string;args:Record<string,unknown>[]}[]=[]
 page.on('request',r=>{if(r.method()==='POST'){try{const body=r.postDataJSON();if(['getBookingPage','getBookings','getSessions','getSessionPage'].includes(body.action))requests.push(body)}catch{}}})
 await page.goto('/#bookings')
 await expect.poll(()=>requests.filter(r=>r.action==='getBookingPage').length).toBeGreaterThan(0)
 expect(requests.some(r=>r.action==='getBookings')).toBeFalsy()
 expect(requests.some(r=>r.action==='getSessions'||r.action==='getSessionPage')).toBeFalsy()
 expect(requests.at(-1)?.args[0]).toMatchObject({page:1,pageSize:20})
 await page.locator('.t-pagination__number').filter({hasText:/^2$/}).click()
 await expect.poll(()=>requests.at(-1)?.args[0].page).toBe(2)
 const allDownload=page.waitForEvent('download');await page.getByRole('button',{name:'导出当前名单'}).click()
 const allFile=await(await allDownload).path(),allRows=parseCsv(await readFile(allFile!,'utf8'))
 expect(allRows).toHaveLength(151)
 expect(new Set(allRows.slice(1).map(row=>row[0])).size).toBe(150)
 expect(allRows.slice(1).every(row=>row[4]&&row[5]&&!row[5].includes('undefined'))).toBeTruthy()
 expect(requests.filter(r=>r.args[0].pageSize===100).map(r=>r.args[0].page)).toEqual([1,2])
 await page.getByPlaceholder('搜索姓名、学号或预约码').fill('2026001002')
 await expect.poll(()=>requests.at(-1)?.args[0]).toMatchObject({page:1,search:'2026001002'})
 await expect(page.getByRole('row').filter({hasText:'陈同学'})).toHaveCount(0)
 const download=page.waitForEvent('download');await page.getByRole('button',{name:'导出当前名单'}).click()
 const file=await(await download).path(),rows=parseCsv(await readFile(file!,'utf8'))
 expect(rows).toHaveLength(2);expect(rows[1][0]).toBe('2026001002')
 await page.getByRole('button',{name:'全部场次',exact:true}).click()
 await expect.poll(()=>requests.find(r=>r.action==='getSessionPage')?.args[0]).toMatchObject({page:1,pageSize:20})
 await page.locator('.t-dialog').getByRole('button',{name:'全部场次',exact:true}).click()
})
test('预约查询按项目筛选回第一页，列表与导出共用条件且旧整场可查', async ({ page }) => {
  test.setTimeout(60000)
  const requests: { action: string; args: Record<string, unknown>[] }[] = []
  page.on('request', (request) => {
    if (request.method() !== 'POST') return
    try {
      const body = request.postDataJSON()
      if (body.action === 'getBookingPage') requests.push(body)
    } catch {}
  })
  await page.goto('/#bookings')
  await expect(page.getByText('共 150 条预约记录', { exact: true })).toBeVisible()
  // 第 1 个下拉是签到状态，第 2 个是项目筛选（#74 的 10 项预约目录，含身高、体重）。
  const projectSelect = page.locator('.toolbar .t-select__wrap').nth(1)
  await projectSelect.click()
  expect(await page.locator('.t-select-option').allTextContents()).toEqual([
    '全部项目',
    '整场',
    '身高',
    '体重',
    '肺活量',
    '立定跳远',
    '坐位体前屈',
    '仰卧起坐',
    '引体向上',
    '50米跑',
    '800米跑',
    '1000米跑',
  ])
  await page.locator('.t-select-option').filter({ hasText: /^整场$/ }).click()
  await expect.poll(() => requests.at(-1)?.args[0]).toMatchObject({ page: 1, itemCode: 'whole' })
  await expect(page.getByText('共 50 条预约记录', { exact: true })).toBeVisible()
  await expect(page.locator('.table-wrap thead')).toContainText('项目')
  const wholeRows = page.locator('.table-wrap tbody tr')
  await expect(wholeRows).toHaveCount(20)
  expect((await wholeRows.allTextContents()).every((text) => text.includes('整场'))).toBe(true)
  await page.locator('.t-pagination__number').filter({ hasText: /^2$/ }).click()
  await expect.poll(() => requests.at(-1)?.args[0]).toMatchObject({ page: 2, itemCode: 'whole' })
  await projectSelect.click()
  await page.locator('.t-select-option').filter({ hasText: /^肺活量$/ }).click()
  await expect.poll(() => requests.at(-1)?.args[0]).toMatchObject({ page: 1, itemCode: 'vital' })
  await expect(page.getByText('共 10 条预约记录', { exact: true })).toBeVisible()
  const projectRows = page.locator('.table-wrap tbody tr')
  await expect(projectRows).toHaveCount(10)
  expect((await projectRows.allTextContents()).every((text) => text.includes('肺活量'))).toBe(true)
  const projectDownload = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出当前名单' }).click()
  const projectCsv = parseCsv(await readFile((await (await projectDownload).path())!, 'utf8'))
  expect(projectCsv[0]).toEqual([
    '学号', '姓名', '学院', '班级', '测试日期', '时段', '地点', '项目', '预约码', '状态',
  ])
  expect(projectCsv).toHaveLength(11)
  expect(projectCsv.slice(1).every((row) => row[7] === '肺活量')).toBe(true)
  expect(requests.some((request) => request.args[0].pageSize === 100 && request.args[0].page === 1 && request.args[0].itemCode === 'vital')).toBe(true)
  await projectSelect.click()
  await page.locator('.t-select-option').filter({ hasText: /^整场$/ }).click()
  await expect.poll(() => requests.at(-1)?.args[0]).toMatchObject({ page: 1, itemCode: 'whole' })
  const wholeDownload = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出当前名单' }).click()
  const wholeCsv = parseCsv(await readFile((await (await wholeDownload).path())!, 'utf8'))
  expect(wholeCsv).toHaveLength(51)
  expect(wholeCsv.slice(1).every((row) => row[7] === '整场' && row[0] && row[4] && row[5] && !row[5].includes('undefined'))).toBe(true)
  expect(requests.some((request) => request.args[0].pageSize === 100 && request.args[0].page === 1 && request.args[0].itemCode === 'whole')).toBe(true)
  await projectSelect.click()
  await page.locator('.t-select-option').filter({ hasText: /^全部项目$/ }).click()
  await expect.poll(() => requests.at(-1)?.args[0]).toMatchObject({ page: 1 })
  expect(requests.at(-1)?.args[0]).not.toHaveProperty('itemCode')
  await expect(page.getByText('共 150 条预约记录', { exact: true })).toBeVisible()
})
test('学院预约查询和导出只包含本院记录并保持项目筛选', async ({ page, request }) => {
  test.setTimeout(90000)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  const base = `http://127.0.0.1:${process.env.TEST_SQL_PORT || '5190'}`
  const system = (await (await request.post(base + '/auth', {
    data: { action: 'login', args: ['system-test', 'System-test-123!'] },
  })).json()).data.accessToken as string
  const provision = async (username: string, permissions: string[]) => {
    const response = await request.post(base + '/auth', {
      data: {
        action: 'provisionAccount',
        accessToken: system,
        args: [{ username, password: 'Browser-test-password-123!', role: 'college_administrator', college: '人工智能与机器人学院', permissions }],
      },
    })
    expect((await response.json()).success).toBe(true)
  }
  await provision('college-bookings', ['students.view', 'reports.view'])
  await provision('college-no-bookings', ['reports.view'])
  const login = async (username: string) => {
    await page.getByPlaceholder('请输入管理员账号').fill(username)
    await page.getByPlaceholder('请输入密码').fill('Browser-test-password-123!')
    await page.getByRole('button', { name: '登录', exact: true }).click()
  }
  await page.getByRole('button', { name: '退出登录', exact: true }).click()
  await login('college-bookings')
  await expect(page.getByRole('heading', { name: '本院工作概览', exact: true })).toBeVisible()
  await openSidebar(page, '预约查询')
  await expect(page.getByRole('heading', { name: '预约查询', exact: true })).toBeVisible()
  await expect(page.getByText('共 76 条预约记录', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '全部场次', exact: true })).toHaveCount(0)
  await expect(page.locator('.table-wrap thead')).not.toContainText('预约码')
  await expect(page.getByPlaceholder('搜索姓名或学号', { exact: true })).toBeVisible()
  for (const college of ['经济管理学院', '外国语学院', '电子信息与人工智能学院', '文学与新闻学院', '数学与信息科学学院', '体育学院']) {
    await expect(page.getByRole('row').filter({ hasText: college })).toHaveCount(0)
  }
  const allDownload = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出当前名单' }).click()
  const allRows = parseCsv(await readFile((await (await allDownload).path())!, 'utf8'))
  expect(allRows).toHaveLength(77)
  expect(allRows[0]).toEqual(['学号', '姓名', '学院', '班级', '测试日期', '时段', '地点', '项目', '状态'])
  expect(allRows.slice(1).every((row) => row[2] === '人工智能与机器人学院' && row[7] && !row[7].includes('undefined'))).toBe(true)
  // 项目筛选：学院范围内「肺活量」共 6 条（10 项预约目录轮转），包含王同学 2026001003。
  await page.locator('.toolbar .t-select__wrap').nth(1).click()
  await page.locator('.t-select-option').filter({ hasText: /^肺活量$/ }).click()
  await expect(page.getByText('共 6 条预约记录', { exact: true })).toBeVisible()
  const studentRow = page.getByRole('row').filter({ hasText: '2026001003' })
  await expect(studentRow).toContainText('王同学')
  await expect(studentRow).toContainText('人工智能与机器人学院')
  await expect(studentRow).toContainText('肺活量')
  const projectDownload = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出当前名单' }).click()
  const projectRows = parseCsv(await readFile((await (await projectDownload).path())!, 'utf8'))
  expect(projectRows).toHaveLength(7)
  expect(projectRows.slice(1).every((row) => row[2] === '人工智能与机器人学院' && row[7] === '肺活量')).toBe(true)
  expect(projectRows.slice(1).map((row) => row[0])).toContain('2026001003')
  await page.getByRole('button', { name: '退出登录', exact: true }).click()
  await login('college-no-bookings')
  await expect(page.getByRole('heading', { name: '本院工作概览', exact: true })).toBeVisible()
  await expect(page.locator('.sidebar').getByText('预约查询', { exact: true })).toHaveCount(0)
  await page.goto('/#bookings')
  await expect(page).toHaveURL(/#overview$/)
  await expect(page.getByRole('heading', { name: '本院工作概览', exact: true })).toBeVisible()
  expect(errors).toEqual([])
})

test('账号管理支持预录教师并按版本停用',async({page})=>{
 await openSidebar(page,'账号管理')
 await page.getByRole('button',{name:'预录账号',exact:true}).click()
  await page.getByPlaceholder('填写学校账号').fill('new-staff')
 await page.getByPlaceholder('10至32位，至少包含三类字符').fill('New-password-123!')
 await page.getByPlaceholder('请选择',{exact:true}).last().click()
 await page.getByText('现场签到人员',{exact:true}).click()
 await page.getByPlaceholder('选择负责校区').click()
 await page.locator('.t-select-option').getByText('海棠校区',{exact:true}).click()
 await page.getByRole('button',{name:'确认',exact:true}).click()
 const row=page.getByRole('row').filter({hasText:'new-staff'})
 await expect(row).toBeVisible()
 await row.getByRole('button',{name:'停用',exact:true}).click()
 await page.getByRole('button',{name:'确认',exact:true}).click()
 await expect(row.getByRole('button',{name:'启用',exact:true})).toBeVisible()
 let linkInput:Record<string,unknown>|undefined
 page.on('request',r=>{if(r.method()==='POST'){try{const b=r.postDataJSON();if(b.action==='linkAccount')linkInput=b.args[0]}catch{}}})
 await row.getByRole('button',{name:'关联 UID',exact:true}).click()
 await page.getByRole('button',{name:'确认',exact:true}).click()
 await expect.poll(()=>linkInput?.version).toBe(3)
 await expect(row.getByRole('button',{name:'启用',exact:true})).toBeVisible()
})
test('创建第二轮次后新场次可明确选择所属轮次',async({page})=>{
 await openSidebar(page,'场次配置')
 await page.getByRole('button',{name:'新建轮次',exact:true}).click()
  await page.getByPlaceholder('填写轮次名称').fill('第二轮体测')
 await page.getByPlaceholder('2026—2027',{exact:true}).fill('2026—2027')
 await page.getByRole('button',{name:'确认',exact:true}).click()
 await expect(page.getByPlaceholder('填写轮次名称')).not.toBeVisible()
 await page.getByRole('button',{name:'新建普通预约场次',exact:true}).click()
 const dialog=page.locator('.t-dialog:visible').filter({hasText:'新建一级场次'})
 await dialog.locator('.t-form__item').filter({hasText:'轮次'}).locator('.t-select').click()
 await expect(page.locator('.t-select-option:visible').getByText('第二轮体测',{exact:true})).toBeVisible()
})
test('未发布成绩可修订并查看审计记录',async({page})=>{
 await openSidebar(page,'成绩管理')
 await page.getByText('批次管理',{exact:true}).click()
 const row=page.getByRole('row').filter({hasText:'未发布'}).first()
 await row.getByRole('button',{name:'查看学生成绩',exact:true}).click()
 await page.getByRole('button',{name:'查看详情',exact:true}).first().click()
 await page.getByRole('button',{name:'修订或核分',exact:true}).click()
  await page.getByPlaceholder('填写核实依据和修订原因').fill('浏览器回归核实原始值')
 await page.getByRole('button',{name:'确认',exact:true}).click()
 await expect(page.getByPlaceholder('填写核实依据和修订原因')).not.toBeVisible()
 await page.getByRole('button',{name:'查看修订记录',exact:true}).click()
 await expect(page.getByText('浏览器回归核实原始值',{exact:false})).toBeVisible()
})
test('多页签保留导入，刷新页签确认后清空', async ({ page }) => {
  await openImport(page)
  await page
    .locator('input[type=file]')
    .setInputFiles({
      name: '待导入.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(scoreCsv),
    })
  await expect(page.getByText('通过 1 条', { exact: true })).toBeVisible()
  await openSidebar(page,'成绩管理')
  await expect(
    page.getByRole('heading', { name: '学生成绩', exact: true }),
  ).toBeVisible()
  await openSidebar(page,'成绩导入')
  await expect(page.getByText('通过 1 条', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '刷新当前页', exact: true }).click()
  await expect(
    page.getByText('丢弃未提交内容？', { exact: true }),
  ).toBeVisible()
  await page.getByRole('button', { name: '继续编辑', exact: true }).click()
  await expect(page.getByText('通过 1 条', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '刷新当前页', exact: true }).click()
  await page.getByRole('button', { name: '离开并丢弃', exact: true }).click()
  await expect(page.getByText('通过 1 条', { exact: true })).not.toBeVisible()
})
test('隐藏的导入草稿在退出和浏览器刷新时仍受保护', async ({ page }) => {
  await openImport(page)
  await page.locator('.t-form__item').filter({hasText:'批次名称'}).locator('input').fill('尚未保存的批次')
  await openSidebar(page,'工作概览')
  await page.getByRole('button', { name: '退出登录' }).click()
  await expect(
    page.getByText('丢弃未提交内容？', { exact: true }),
  ).toBeVisible()
  await page.getByRole('button', { name: '继续编辑', exact: true }).click()
  const dialog = page.waitForEvent('dialog').then(async (value) => {
    expect(value.type()).toBe('beforeunload')
    await value.dismiss()
  })
  await Promise.all([
    dialog,
    page.evaluate(() => window.location.reload()).catch(() => {}),
  ])
  await openSidebar(page,'成绩导入')
  await expect(page.locator('.t-form__item').filter({hasText:'批次名称'}).locator('input')).toHaveValue(
    '尚未保存的批次',
  )
  await page.getByRole('button', { name: '退出登录' }).click()
  await page.getByRole('button', { name: '离开并丢弃', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: '管理平台登录' }),
  ).toBeVisible()
})
test('外观设置持久化，系统主题实时更新', async ({ page }) => {
  await page.getByRole('button', { name: '切换主题', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('theme-mode', 'dark')
  await page.getByRole('button', { name: '折叠侧栏', exact: true }).click()
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('theme-mode', 'dark')
  await expect(page.locator('.app-shell')).toHaveClass(/sidebar-collapsed/)
  await page.getByRole('button', { name: '界面设置', exact: true }).click()
  await page.getByText('跟随系统', { exact: true }).click()
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(page.locator('html')).toHaveAttribute('theme-mode', 'light')
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(page.locator('html')).toHaveAttribute('theme-mode', 'dark')
  await page.getByText('运动绿', { exact: true }).click()
  await page.screenshot({
    path: 'test-results/workspace-settings-dark.png',
    fullPage: true,
  })
})
test('页签去重、关闭其他页面及全部页面', async ({ page }) => {
  for (const title of ['学生名单', '预约查询', '学生名单'])
    await openSidebar(page,title)
  await expect(page.locator('.workspace-tabs .t-tabs__nav-item')).toHaveCount(3)
  await page.getByRole('button', { name: '页签操作', exact: true }).click()
  await page.getByText('关闭其他页', { exact: true }).click()
  await expect(page.locator('.workspace-tabs .t-tabs__nav-item')).toHaveCount(2)
  await page.getByRole('button', { name: '页签操作', exact: true }).click()
  await page.getByText('关闭全部页', { exact: true }).click()
  await expect(
    page.getByRole('heading', { name: '工作概览', exact: true }),
  ).toBeVisible()
  await expect(page.locator('.workspace-tabs .t-tabs__nav-item')).toHaveCount(1)
  await page.screenshot({
    path: 'test-results/workspace-light.png',
    fullPage: true,
  })
})

test('预约查询不再声称统计入场人数', async ({ page }) => {
  await page.goto('/#bookings')
  await expect(
    page.getByText('预约、签到与入场人数分别统计', { exact: true }),
  ).toHaveCount(0)
  await expect(
    page.getByText('签到仅表示已到场，不代表仍在场或已完成体测', {
      exact: true,
    }),
  ).toBeVisible()
})
test('预约签到筛选只有三个唯一选项且结果一致', async ({ page }) => {
  await page.goto('/#bookings')
  // 服务端分页不保证指定学生在第一页；先限定到已知的少量名单再检查状态。
  await page.getByPlaceholder('搜索姓名、学号或预约码').fill('202600100')
  // 工具栏新增「项目」筛选后，签到状态下拉是第一个 t-select。
  const select = page.locator('.toolbar .t-select__wrap').first()
  await select.click()
  expect(await page.locator('.t-select-option').allTextContents()).toEqual([
    '全部',
    '待签到',
    '已签到',
  ])
  await page
    .locator('.t-select-option')
    .filter({ hasText: /^已签到$/ })
    .click()
  await expect(
    page.getByRole('row').filter({ hasText: '李同学' }),
  ).toBeVisible()
  await expect(page.getByRole('row').filter({ hasText: '陈同学' })).toHaveCount(
    0,
  )
  await select.click()
  await page
    .locator('.t-select-option')
    .filter({ hasText: /^待签到$/ })
    .click()
  // 赵同学预约的是次日场次，待签到断言不受当天场次的超时规则影响。
  await expect(
    page.getByRole('row').filter({ hasText: '赵同学' }),
  ).toBeVisible()
  await expect(page.getByRole('row').filter({ hasText: '李同学' })).toHaveCount(
    0,
  )
})
test('登录入口、刷新保持和退出返回', async ({ page }) => {
  await page.goto('/#sessions')
  await expect(
    page.getByRole('heading', { name: '管理平台登录' }),
  ).toBeVisible()
  await page.screenshot({ path: 'test-results/login.png', fullPage: true })
  await page.getByPlaceholder('请输入管理员账号').fill('admin-test')
  await page.getByPlaceholder('请输入密码').fill('private-test-password')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: '场次配置', exact: true }),
  ).toBeVisible()
  const stored = await page.evaluate(() =>
    JSON.stringify({ ...sessionStorage, ...localStorage }),
  )
  expect(stored).not.toContain('private-test-password')
  expect(stored).not.toContain('admin-test')
  await page.reload()
  await expect(
    page.getByRole('heading', { name: '场次配置', exact: true }),
  ).toBeVisible()
  await page.getByRole('button', { name: '退出登录' }).click()
  await expect(
    page.getByRole('heading', { name: '管理平台登录' }),
  ).toBeVisible()
  await page.goto('/#results')
  await expect(
    page.getByRole('heading', { name: '管理平台登录' }),
  ).toBeVisible()
})
test('填表规范默认折叠并可展开收起', async ({ page }) => {
  await openImport(page)
  const rule = page.getByText('使用模板表头，学号按文本填写，保留前导零。', {
    exact: true,
  })
  await expect(rule).not.toBeVisible()
  await page.getByText('填表规范', { exact: true }).click()
  await expect(rule).toBeVisible()
  await page.getByText('填表规范', { exact: true }).click()
  await expect(rule).not.toBeVisible()
})
test('切换筛选清除隐藏的学生选择', async ({ page }) => {
  await page.goto('/#students')
  await page
    .getByRole('row')
    .filter({ hasText: '2026001001' })
    .locator('.t-checkbox')
    .click()
  await expect(
    page.getByRole('button', { name: '批量修改学院 / 班级' }),
  ).toBeEnabled()
  await page.getByPlaceholder('搜索学号、姓名或班级').fill('李同学')
  await expect(
    page.getByRole('button', { name: '批量修改学院 / 班级' }),
  ).toBeDisabled()
})
test('新文件读取失败不保留旧成绩文件', async ({ page }) => {
  await openImport(page)
  await page.locator('input[type=file]').setInputFiles({
    name: '正确.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(scoreCsv),
  })
  await expect(page.getByText('通过 1 条', { exact: true })).toBeVisible()
  await page.locator('input[type=file]').setInputFiles({
    name: '错误.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('invalid'),
  })
  await expect(
    page.getByText('请选择 .xlsx 或 UTF-8 编码的 .csv 文件', { exact: true }),
  ).toBeVisible()
  await expect(page.getByText('正确.csv', { exact: true })).not.toBeVisible()
  await expect(
    page.getByRole('button', { name: '重新校验当前文件' }),
  ).not.toBeVisible()
})
test('六个管理页面均可访问，工作概览正常渲染', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  for (const [hash, title] of [
    ['overview', '工作概览'],
    ['sessions', '场次配置'],
    ['bookings', '预约查询'],
    ['students', '学生名单'],
    ['results', '学生成绩'],
    ['import', '成绩导入'],
  ]) {
    await page.goto('/#' + hash)
    await expect(
      page.getByRole('heading', { name: title, exact: true }),
    ).toBeVisible()
    await expect(page.locator('.t-loading--full')).toHaveCount(0)
  }
  const overview = page.waitForResponse(response =>
    response.url().endsWith('/admin') && response.request().postDataJSON()?.action === 'getOverview',
  )
  await page.goto('/#overview')
  const { success, data } = await (await overview).json()
  expect(success).toBe(true)
  await expect(page.locator('.stat-number')).toHaveText(
    [data.booked, data.signed, data.pending, data.pendingBatches].map(String),
  )
  await page.screenshot({ path: 'test-results/overview.png', fullPage: true })
  expect(errors).toEqual([])
})
test('场次暂停与重新开放保留预约人数', async ({ page }) => {
  const sessions = page.waitForResponse(response =>
    response.url().endsWith('/admin') && response.request().postDataJSON()?.action === 'getSessionPage',
  )
  await page.goto('/#sessions')
  const { success, data } = await (await sessions).json()
  expect(success).toBe(true)
  // 选择尚未开始的常规场次，保证暂停和开放期间预约不会因签到超时而失效。
  const upcoming = (data.items as AdminSession[]).find(slot =>
    slot.title === '秋季体测 · 常规测试' && slot.state === 'open',
  )
  if (!upcoming) throw new Error('测试夹具缺少开放中的常规场次')
  const row = page.getByRole('row').filter({ hasText: upcoming.title }).filter({ hasText: upcoming.date })
  await expect(row).toContainText('40 / 80')
  await row.getByRole('button', { name: '暂停', exact: true }).click()
  await page.getByRole('button', { name: '确认', exact: true }).click()
  await expect(row).toContainText('已暂停')
  await expect(row).toContainText('40 / 80')
  await row.getByRole('button', { name: '开放', exact: true }).click()
  await page.getByRole('button', { name: '确认', exact: true }).click()
  await expect(row).toContainText('开放中')
  await expect(row).toContainText('40 / 80')
})
test('错误成绩阻止导入，修正后导入、明细核对与发布', async ({ page }) => {
  await openImport(page)
  await page.locator('.t-form__item').filter({hasText:'批次名称'}).locator('input').fill('成绩导入回归批次')
  await page.locator('input[type=file]').setInputFiles({
    name: '错误成绩.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(scoreCsv.replace('172,62', '172,')),
  })
  await expect(page.getByText('错误 1 条', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: /确认导入/ })).toBeDisabled()
  await page.locator('input[type=file]').setInputFiles({
    name: '成绩.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(scoreCsv),
  })
  await expect(page.getByText('通过 1 条', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '单项成绩', exact: true }).click()
  await expect(page.getByText('男生 · 大一', { exact: true })).toBeVisible()
  await page.locator('.t-dialog:visible .t-dialog__close').last().click()
  await page.getByRole('button', { name: '确认导入 1 条成绩' }).click()
  await expect(page.getByText(/已导入，尚未发布/)).toBeVisible()
  await page.getByRole('button', { name: '前往成绩管理' }).click()
  await page.getByText('批次管理',{exact:true}).click()
  const row = page.getByRole('row').filter({ hasText: '成绩导入回归批次' })
  await expect(row).toContainText('未发布')
  await row.getByRole('button', { name: '发布成绩', exact: true }).click()
  await page.getByRole('button', { name: '确认', exact: true }).click()
  await expect(row).toContainText('已发布')
  await row.getByRole('button', { name: '撤回发布', exact: true }).click()
  await page.getByRole('button', { name: '确认', exact: true }).click()
  await expect(row).toContainText('未发布')
})
test('学生名单导入保留前导零，重复学号整批拒绝', async ({ page }) => {
  await page.goto('/#students')
  const csv =
    '学号,姓名,性别,年级,学院,班级\n00001234,新同学,女,1,体育学院,体教2601'
  await page.locator('input[type=file]').setInputFiles({
    name: '学生名单.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csv),
  })
  await expect(page.getByText('00001234', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '确认导入', exact: true }).click()
  await page.getByPlaceholder('搜索学号、姓名或班级').fill('00001234')
  await expect(
    page.getByRole('row').filter({ hasText: '00001234' }),
  ).toContainText('新同学')
  await page.locator('input[type=file]').setInputFiles({
    name: '重复名单.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csv),
  })
  await page.getByRole('button', { name: '确认导入', exact: true }).click()
  await expect(page.getByText(/学号重复或已在学生名单中/)).toBeVisible()
})
test('预约筛选与CSV下载', async ({ page }) => {
  await page.goto('/#bookings')
  await page.getByPlaceholder('搜索姓名、学号或预约码').fill('2026001002')
  await expect(
    page.getByRole('row').filter({ hasText: '李同学' }),
  ).toBeVisible()
  await expect(page.getByRole('row').filter({ hasText: '陈同学' })).toHaveCount(
    0,
  )
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出当前名单' }).click()
  expect((await download).suggestedFilename()).toBe('预约名单.csv')
})
test('Excel工作表能读取并进行同一套成绩校验', async ({ page }) => {
  await openImport(page)
  await page
    .locator('input[type=file]')
    .setInputFiles('browser-tests/fixtures/results.xlsx')
  await expect(page.getByText('通过 1 条', { exact: true })).toBeVisible()
  await expect(
    page.getByRole('row').filter({ hasText: '2026001001' }),
  ).toContainText('陈同学')
  await page.screenshot({ path: 'test-results/import.png', fullPage: true })
})
test('新建场次校验必填项并保存', async ({ page }) => {
  await page.goto('/#sessions')
  await page.getByRole('button', { name: '新建补考场次', exact: true }).click()
  await page.getByRole('button', { name: '保存场次', exact: true }).click()
  await expect(page.locator('.t-drawer').getByText(/请至少为一个项目填写名额/)).toBeVisible()
  await page.locator('.t-drawer .project-item').filter({hasText:'肺活量'}).locator('input').fill('2')
  await page.getByPlaceholder('如：秋季体测 · 第二批').fill('周末专项体测')
  await page.locator('.t-drawer .t-form__item').filter({ hasText: '所属校区' }).getByPlaceholder('请选择校区').click()
  await page.locator('.t-select-option').getByText('海棠校区', { exact: true }).click()
  await page.locator('.t-drawer .t-form__item').filter({ hasText: '测试地点' }).locator('input').fill('回归测试地点')
  await page.getByRole('button', { name: '保存场次', exact: true }).click()
  await expect(
    page.getByRole('row').filter({ hasText: '周末专项体测' }),
  ).toContainText('开放中')
})
test('选择学生后批量修改学院班级', async ({ page }) => {
  await page.goto('/#students')
  const row = page.getByRole('row').filter({ hasText: '2026001001' })
  await row.locator('.t-checkbox').click()
  await expect(row.getByRole('checkbox')).toBeChecked()
  await page.getByRole('button', { name: '批量修改学院 / 班级' }).click()
  const dialog = page.locator('.t-dialog:visible')
  await dialog.getByPlaceholder('请选择学院').click()
  await page.locator('.t-select-option:visible').getByText('体育学院',{exact:true}).click()
  await dialog.locator('.t-form__item').filter({hasText:'班级'}).locator('input').fill('体教2601')
  await dialog.getByRole('button', { name: '确认', exact: true }).click()
  await expect(row).toContainText('体育学院')
  await expect(row).toContainText('体教2601')
})

test('页签保留筛选，单页关闭后重新打开清空筛选', async ({ page }) => {
  await openSidebar(page,'学生名单')
  const search = page.locator('.toolbar input').first()
  await search.fill('陈同学')
  await openSidebar(page,'预约查询')
  await openSidebar(page,'学生名单')
  await expect(search).toHaveValue('陈同学')
  await expect(page.getByRole('row').filter({ hasText: '李同学' })).toHaveCount(
    0,
  )
  await page
    .locator('.workspace-tabs .t-tabs__nav-item')
    .filter({ hasText: '学生名单' })
    .locator('.remove-btn')
    .click()
  await openSidebar(page,'学生名单')
  await expect(search).toHaveValue('')
  await expect(
    page.getByRole('row').filter({ hasText: '李同学' }),
  ).toBeVisible()
})

test('平台令牌即将到期时刷新一次，刷新页面保持业务登录', async ({ page }) => {
  let refreshes = 0
  page.on('request', request => {
    if (request.method() === 'POST' && request.postDataJSON()?.action === 'refresh') refreshes++
  })
  const original = await page.evaluate(() => {
    const key = 'fitness-cloudbase-session-v1'
    const value = JSON.parse(sessionStorage.getItem(key) || 'null')
    const access = value.accessToken
    value.expiresAt = 1
    sessionStorage.setItem(key, JSON.stringify(value))
    return access
  })
  await page.reload()
  await expect(page.getByRole('heading', { name: '工作概览', exact: true })).toBeVisible()
  const next = await page.evaluate(() => JSON.parse(sessionStorage.getItem('fitness-cloudbase-session-v1') || 'null'))
  expect(next.accessToken).not.toBe(original)
  expect(next.expiresAt).toBeGreaterThan(Date.now())
  expect(refreshes).toBe(1)
})

test('停办选中场次需要原因和二次确认，完成后刷新人数',async({page})=>{
  await page.goto('/#sessions')
  const button=page.getByRole('button',{name:'停办选中场次'})
  await expect(button).toBeDisabled()
  const row=page.getByRole('row').filter({hasText:'秋季体测 · 常规测试'}).filter({hasText:'海棠校区-南操场'})
  await row.locator('.t-checkbox').click()
  await button.click()
  const preview=page.getByRole('button',{name:'预览影响'})
  await expect(preview).toBeDisabled()
  await page.getByPlaceholder('例如：场地维修').fill('天气原因')
  await preview.click()
  await expect(page.getByText(/将取消 40 条待签到预约/)).toBeVisible()
  await page.getByRole('button',{name:'确认停办',exact:true}).click()
  await expect(page.getByRole('status').filter({hasText:'取消 40 条预约'})).toBeVisible()
  await expect(row).toContainText('0 / 80')
})

test('按校区全选超过停办上限时停止翻页并提示缩小范围',async({page})=>{
  const requestedPages:number[]=[]
  await page.route('**/admin',async route=>{
    const request=route.request().postDataJSON()
    const query=request.args?.[0]
    if(request.action!=='getSessionPage'||query?.pageSize!==100)return route.continue()
    requestedPages.push(query.page)
    await route.fulfill({json:{success:true,data:{items:[],total:1001}}})
  })
  await page.goto('/#sessions')
  await page.getByPlaceholder('全部校区').click()
  await page.getByText('海棠校区',{exact:true}).last().click()
  await page.getByRole('button',{name:'全选当前筛选结果'}).click()
  await expect(page.getByText(/当前筛选有 1001 个，请缩小筛选范围/)).toBeVisible()
  expect(requestedPages).toEqual([1])
  await expect(page.getByRole('button',{name:'停办选中场次'})).toBeDisabled()
})
test('场次按项目配置名额：苏稽分室内外两组、总容量自动求和、保存后重开一致', async ({ page }) => {
  await page.goto('/#sessions')
  await page.getByRole('button', { name: '新建补考场次', exact: true }).click()
  const drawer = page.locator('.t-drawer').filter({ has: page.getByPlaceholder('如：秋季体测 · 第二批') })
  await drawer.getByPlaceholder('如：秋季体测 · 第二批').fill('项目名额场次')
  await drawer.locator('.t-form__item').filter({ hasText: '所属校区' }).getByPlaceholder('请选择校区').click()
  await page.locator('.t-select-option').getByText('苏稽校区', { exact: true }).click()
  await expect(drawer.locator('.t-form__item').filter({ hasText: '按项目预约' }).locator('.t-switch')).toHaveClass(/t-is-checked/)
  await expect(drawer.getByText('室内项目 · 文体中心一楼')).toBeVisible()
  await expect(drawer.getByText('室外项目 · 田径场')).toBeVisible()
  await drawer.locator('.project-item').filter({ hasText: '肺活量' }).locator('input').fill('2')
  await drawer.locator('.project-item').filter({ hasText: '50米跑' }).locator('input').fill('3')
  await expect(drawer.locator('.capacity-total')).toContainText('5')
  await drawer.getByRole('button', { name: '保存场次', exact: true }).click()
  await expect(drawer).not.toHaveClass(/t-drawer--open/)
  const row = page.locator('tr').filter({ hasText: '项目名额场次' })
  await expect(row).toContainText('2 个项目')
  await expect(row).toContainText('0 / 5')
  await row.getByRole('button', { name: '编辑', exact: true }).click()
  await expect(drawer).toHaveClass(/t-drawer--open/)
  await expect(drawer.locator('.project-item').filter({ hasText: '肺活量' }).locator('input')).toHaveValue('2')
  await expect(drawer.locator('.project-item').filter({ hasText: '50米跑' }).locator('input')).toHaveValue('3')
})

test('预约名单按项目筛选、导出项目列，并与项目名额签到统计对上', async ({ page, request }) => {
  const base = `http://127.0.0.1:${process.env.TEST_SQL_PORT || '5190'}`
  async function call(group: string, action: string, args: unknown[], accessToken?: string) {
    const response = await request.post(base + '/' + group, { data: { action, args, accessToken } })
    const result = await response.json()
    expect(result.success, JSON.stringify(result)).toBe(true)
    return result.data
  }
  const school = await page.evaluate(() => JSON.parse(sessionStorage.getItem('fitness-cloudbase-session-v1')!).accessToken as string)
  const system = (await call('auth', 'login', ['system-test', 'System-test-123!'])).accessToken
  const rounds = await call('admin', 'getRounds', [], school)
  const day = new Date(Date.now() + 2 * 86400000 + 8 * 3600000).toISOString().slice(0, 10)
  const created = await call('admin', 'saveSession', [{
    roundId: rounds[0].id, title: '项目运营回归场次', location: '北校区操场', campus: '海棠校区',
    date: day, startTime: '09:00', endTime: '10:00', bookingDeadline: day + 'T08:00',
    state: 'open', capacity: 5, items: [{ itemCode: 'vital', capacity: 2 }, { itemCode: 'sprint', capacity: 2 }, { itemCode: 'jump', capacity: 1 }],
  }], school)
  await call('admin', 'importStudents', ['学号,姓名,性别,年级,学院,班级,校区\r\n2026009001,项目测试学生,男,1,人工智能与机器人学院,测试班,海棠校区'], school)
  const person = (await call('admin', 'getStudents', [], school)).find((s: any) => s.studentNo === '2026009001')
  const password = 'Item-test-password-123!'
  await call('auth', 'provisionAccount', [{ username: 'item-student', password, studentId: person.id }], system)
  const studentToken = (await call('auth', 'login', ['item-student', password])).accessToken
  const booking = await call('appointment', 'createBooking', [{ slotId: created.id, itemCodes: ['vital', 'sprint'], requestId: crypto.randomUUID() }], studentToken)
  expect(booking.items.length).toBe(2)

  // 预约名单：项目列 + 按项目筛选。
  await page.goto('/#bookings')
  await page.getByPlaceholder('搜索姓名、学号或预约码').fill('项目测试学生')
  const studentRow = page.getByRole('row').filter({ hasText: '项目测试学生' })
  await expect(studentRow).toContainText('肺活量')
  await expect(studentRow).toContainText('50米跑')
  await page.locator('.toolbar .t-select').nth(1).click()
  await page.locator('.t-select-option').getByText('肺活量', { exact: true }).click()
  await expect(studentRow).toBeVisible()
  await expect(page.getByRole('row').filter({ hasText: '陈同学' })).toHaveCount(0)
  await expect(page.locator('.table-toolbar')).toContainText('共 1 条预约记录')
  // 导出使用同一筛选条件，CSV 含项目列且只有当前条件的 1 条。
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出当前名单' }).click()
  const csv = await readFile(await (await download).path(), 'utf8')
  expect(csv).toContain('"项目"')
  expect(csv).toContain('肺活量（北校区操场）、50米跑（北校区操场）')
  expect(csv).toContain('项目测试学生')
  expect(csv.split('\r\n').filter(line => line.includes('项目测试学生')).length).toBe(1)
  // 按“整场”筛选：项目场次预约不出现。
  await page.locator('.toolbar .t-select').nth(1).click()
  await page.locator('.t-select-option').getByText('整场', { exact: true }).click()
  await expect(page.getByRole('row').filter({ hasText: '项目测试学生' })).toHaveCount(0)
  await expect(page.locator('.table-toolbar')).toContainText('共 0 条预约记录')

  // 项目名额与签到统计：真实名额/占用/剩余/签到率，占用为 0 显示“无样本”。
  await page.goto('/#statistics')
  await page.getByText('项目名额与签到', { exact: true }).click()
  await expect(page.getByRole('heading', { name: '项目名额与签到', exact: true })).toBeVisible()
  const vitalRow = page.getByRole('row').filter({ hasText: '肺活量' })
  await expect(vitalRow).toContainText('2')
  await expect(vitalRow).toContainText('1')
  await expect(vitalRow).toContainText('0%')
  const jumpRow = page.getByRole('row').filter({ hasText: '立定跳远' })
  await expect(jumpRow).toContainText('无样本')
  const usageText = await page.locator('main').innerText()
  expect(usageText).toContain(day)
  expect(usageText).toContain('海棠校区')
})

test('学院账号预约查询：本院本校区、不显示预约码、无学校场次筛选且不能绕过边界', async ({ page, request }) => {
  const base = `http://127.0.0.1:${process.env.TEST_SQL_PORT || '5190'}`
  const systemLogin = await request.post(base + '/auth', { data: { action: 'login', args: ['system-test', 'System-test-123!'] } })
  const systemToken = (await systemLogin.json()).data.accessToken as string
  const provision = await request.post(base + '/auth', { data: { action: 'provisionAccount', accessToken: systemToken, args: [{ username: 'college-bookings', password: 'Browser-test-password-123!', role: 'college_administrator', college: '人工智能与机器人学院', permissions: ['students.view'] }] } })
  const provisionBody=await provision.json(); expect(provisionBody.success, JSON.stringify(provisionBody)).toBe(true)
  await page.getByRole('button', { name: '退出登录', exact: true }).click()
  await page.getByPlaceholder('请输入管理员账号').fill('college-bookings')
  await page.getByPlaceholder('请输入密码').fill('Browser-test-password-123!')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByRole('heading', { name: '本院工作概览', exact: true })).toBeVisible()
  const sidebar = page.locator('.sidebar')
  await sidebar.getByText('体测业务', { exact: true }).click()
  await sidebar.getByText('预约查询', { exact: true }).click()
  await expect(page.getByRole('heading', { name: '预约查询', exact: true })).toBeVisible()
  // 学院没有学校专用的场次筛选入口，但保留项目与签到状态筛选。
  await expect(page.getByRole('button', { name: '全部场次', exact: true })).toHaveCount(0)
  await expect(page.locator('.toolbar .t-select')).toHaveCount(2)
  await expect(page.locator('.table-toolbar')).toContainText('条预约记录')
  // 名单只包含本院学生，且接口不返回预约码。
  const collegeToken = await page.evaluate(() => JSON.parse(sessionStorage.getItem('fitness-cloudbase-session-v1')!).accessToken as string)
  const call = async (group: string, action: string, args: unknown[]) => (await (await request.post(base + '/' + group, { data: { action, args, accessToken: collegeToken } })).json())
  const list = await call('admin', 'getBookingPage', [{ page: 1, pageSize: 100 }])
  expect(list.success).toBe(true)
  expect(list.data.items.length).toBeGreaterThan(0)
  expect(list.data.items.every((row: any) => row.student.college === '人工智能与机器人学院')).toBe(true)
  expect(list.data.items.every((row: any) => row.credential === '')).toBe(true)
  // 学校专用场次接口、checkin 组均被拒绝。
  expect((await call('admin', 'getSessionOptionPage', [{ page: 1, pageSize: 20 }])).success).toBe(false)
  expect((await call('admin', 'getSessions', [])).success).toBe(false)
  expect((await call('checkin', 'getBookingPage', [{ page: 1, pageSize: 20 }])).success).toBe(false)
  expect((await call('checkin', 'findCredential', ['anything'])).success).toBe(false)
  // 跨院参数被拒。
  expect((await call('admin', 'getBookingPage', [{ page: 1, pageSize: 20, college: '体育学院' }])).success).toBe(false)
})

test('预约名单和 CSV 区分签到前放弃与签到后放弃', async ({ page }) => {
  await page.route('**/admin', async route => {
    if (route.request().postDataJSON()?.action !== 'getBookingPage') return route.continue()
    const response = await route.fetch()
    const result = await response.json()
    const [before, after] = result.data.items
    result.data.items = [
      { ...before, student: { ...before.student, name: '签到前放弃同学' }, status: 'withdrawn', checkedInAt: null },
      { ...after, student: { ...after.student, name: '签到后放弃同学' }, status: 'withdrawn', checkedInAt: '2026-12-01T09:00:00+08:00' },
    ]
    result.data.total = 2
    await route.fulfill({ response, json: result })
  })
  await page.goto('/#bookings')
  const rows = page.locator('.table-wrap tbody tr')
  await expect(rows.filter({ hasText: '签到前放弃同学' })).toContainText('已放弃')
  await expect(rows.filter({ hasText: '签到后放弃同学' })).toContainText('已签到')
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出当前名单' }).click()
  const csv = parseCsv(await readFile((await (await download).path())!, 'utf8'))
  expect(csv.slice(1).map(row => [row[1], row[9]])).toEqual([
    ['签到前放弃同学', '已放弃'],
    ['签到后放弃同学', '已签到'],
  ])
})
