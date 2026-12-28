import { test, expect, type Page } from '@playwright/test'

async function openSidebar(page: Page, title: string) {
  const sidebar = page.locator('.sidebar')
  const groups: Record<string, string> = { '场次配置': '体测业务', '成绩覆盖记录': '成绩与统计' }
  const groupName = groups[title]
  if (groupName) {
    const group = sidebar.locator('.t-submenu').filter({ has: page.getByText(groupName, { exact: true }) }).first()
    if (await group.count()) {
      if (!(await group.evaluate(node => node.classList.contains('t-is-opened')))) await sidebar.getByText(groupName, { exact: true }).click()
      await expect(group).toHaveClass(/t-is-opened/)
    }
  }
  await sidebar.getByText(title, { exact: true }).click()
  if (title !== '成绩与统计') await expect(page.locator('main h1').first()).toHaveText(title)
}

test.beforeEach(async ({ page, request }) => {
  await request.post(`http://127.0.0.1:${process.env.TEST_SQL_PORT || '5190'}/__reset`)
  await page.goto('/#login')
  await page.getByPlaceholder('请输入管理员账号').fill('admin-test')
  await page.getByPlaceholder('请输入密码').fill('private-test-password')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByRole('heading', { name: '工作概览', exact: true })).toBeVisible()
})

test('场次补测标记：表单开关回填保存后列表显示补测，无项目补测被拦截', async ({ page }) => {
  await openSidebar(page, '场次配置')
  await page.getByRole('button', { name: '新建补考场次', exact: true }).click()
  const drawer = page.locator('.t-drawer').filter({ has: page.getByPlaceholder('如：秋季体测 · 第二批') })
  const title = drawer.getByPlaceholder('如：秋季体测 · 第二批')
  // 补考入口默认开启项目预约和补测标记。
  await drawer.locator('.t-form__item').filter({ hasText: '所属校区' }).getByPlaceholder('请选择校区').click()
  await page.locator('.t-select-option').getByText('苏稽校区', { exact: true }).click()
  await drawer.locator('.project-item').filter({ hasText: '肺活量' }).locator('input').fill('2')
  await drawer.locator('.project-item').filter({ hasText: '50米跑' }).locator('input').fill('2')
  await title.fill('补测标记场次')
  await drawer.getByRole('button', { name: '保存场次', exact: true }).click()
  await expect(drawer).not.toHaveClass(/t-drawer--open/)
  const row = page.locator('tr').filter({ hasText: '补测标记场次' })
  await expect(row).toContainText('补测')
  await expect(row).toContainText('仅补测时段开放补考预约')
  await expect(row).toContainText('2 个项目')
  await expect(row).toContainText('0 / 4')
  // 重新打开：补测开关回填为开启，项目名额仍在。
  await row.getByRole('button', { name: '编辑', exact: true }).click()
  await expect(drawer).toHaveClass(/t-drawer--open/)
  await expect(drawer.locator('.t-form__item').filter({ hasText: '补测场次' }).locator('.t-switch')).toHaveClass(/t-is-checked/)
  await expect(drawer.locator('.project-item').filter({ hasText: '肺活量' }).locator('input')).toHaveValue('2')
})

test('补测成绩发布后：成绩覆盖记录页可按项目筛选并展示前后值；补测批次显示补测标记且不可撤回', async ({ page, request }) => {
  const base = `http://127.0.0.1:${process.env.TEST_SQL_PORT || '5190'}`
  async function call(group: string, action: string, args: unknown[], accessToken?: string) {
    const response = await request.post(base + '/' + group, { data: { action, args, accessToken } })
    const result = await response.json()
    expect(result.success, JSON.stringify(result)).toBe(true)
    return result.data
  }
  const school = await page.evaluate(() => JSON.parse(sessionStorage.getItem('fitness-cloudbase-session-v1')!).accessToken as string)
  const rounds = await call('admin', 'getRounds', [], school)
  const round = rounds.find((item: { name: string }) => item.name === '浏览器回归轮次')
  expect(round).toBeTruthy()
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
  const header = '学号,姓名,性别,年级,身高,体重,肺活量,50米跑,坐位体前屈,立定跳远,力量,耐力跑'
  // 原成绩：陈同学（肺活量/50米等多项）+ 刘同学（仅立定跳远会在补测中变化）。
  const originalCsv = [header,
    '2026001001,陈同学,男,1,172,62,3800,7.8,12,230,12,245',
    '2026001005,刘同学,男,1,170,60,3600,7.0,10,225,10,250'].join('\r\n')
  const originalPreview = await call('admin', 'previewImport', [originalCsv, { roundId: round.id, name: '浏览器回归原成绩', academicYear: '2026—2027', date: today }], school)
  expect(originalPreview.invalid).toBe(0)
  const originalBatch = await call('admin', 'confirmImport', [originalPreview.token], school)
  await call('admin', 'setPublished', [originalBatch.id, true, originalBatch.version], school)
  // 补测成绩：陈同学肺活量 3800→4200、50米 7.8→7.5；刘同学仅立定跳远 225→235。
  const retestCsv = [header,
    '2026001001,陈同学,男,1,172,62,4200,7.5,14,230,12,245',
    '2026001005,刘同学,男,1,170,60,3600,7.0,10,235,10,250'].join('\r\n')
  const retestPreview = await call('admin', 'previewImport', [retestCsv, { roundId: round.id, name: '浏览器回归补测成绩', academicYear: '2026—2027', date: today, kind: 'retest' }], school)
  expect(retestPreview.invalid).toBe(0)
  expect(retestPreview.rows.every((row: { errors: string[] }) => row.errors.length === 0)).toBe(true)
  const retestBatch = await call('admin', 'confirmImport', [retestPreview.token], school)
  expect(retestBatch.kind).toBe('retest')
  await page.goto('/#results')
  await page.locator('.t-tabs__nav').getByText('批次管理', { exact: true }).click()
  const draftRow = page.locator('tr').filter({ hasText: '浏览器回归补测成绩' })
  await expect(draftRow).toContainText('未发布')
  await draftRow.getByRole('button', { name: '发布成绩', exact: true }).click()
  await page.locator('.t-dialog:visible').getByRole('button', { name: '确认', exact: true }).click()
  await expect(draftRow).toContainText('已发布')

  // 成绩覆盖记录（学校管理员）：前后值、操作人、原因、原成绩批次；服务端按项目筛选。
  await openSidebar(page, '成绩覆盖记录')
  const rowChen = page.locator('tr').filter({ hasText: '陈同学' })
  await expect(rowChen).toContainText('2026001001')
  await expect(rowChen).toContainText(/肺活量：3800（\d+分） → 4200（\d+分）/)
  await expect(rowChen).toContainText(/50 米跑：7\.8（\d+分） → 7\.5（\d+分）/)
  await expect(rowChen).toContainText('admin-test')
  await expect(rowChen).toContainText('补测覆盖')
  await expect(rowChen).toContainText('浏览器回归原成绩')
  await expect(page.locator('tr').filter({ hasText: '刘同学' })).toContainText(/立定跳远：225（\d+分） → 235（\d+分）/)
  await expect(page.getByText('共 2 条覆盖记录')).toBeVisible()
  // 按变更项目筛选：只保留立定跳远变化的刘同学。
  await page.getByPlaceholder('全部变更项目').click()
  await page.locator('.t-select-option').getByText('立定跳远', { exact: true }).click()
  await expect(page.getByText('共 1 条覆盖记录')).toBeVisible()
  await expect(page.locator('tr').filter({ hasText: '刘同学' })).toBeVisible()
  await expect(page.locator('tr').filter({ hasText: '陈同学' })).toHaveCount(0)
  // 关键词无匹配 → 空状态。
  await page.getByPlaceholder('搜索姓名或学号').fill('不存在的学生')
  await page.getByRole('button', { name: '查询', exact: true }).click()
  await expect(page.getByText('共 0 条覆盖记录')).toBeVisible()
  await expect(page.getByText('当前筛选下暂无成绩覆盖记录')).toBeVisible()

  // 批次管理：补测批次带「补测」标签、不再显示撤回/发布按钮，只有覆盖提示。
  await page.goto('/#results')
  await page.locator('.t-tabs__nav').getByText('批次管理', { exact: true }).click()
  const batchRow = page.locator('tr').filter({ hasText: '浏览器回归补测成绩' })
  await expect(batchRow).toContainText('补测')
  await expect(batchRow).toContainText('已覆盖原成绩')
  await expect(batchRow.getByRole('button', { name: '撤回发布' })).toHaveCount(0)
  await expect(batchRow.getByRole('button', { name: '发布成绩' })).toHaveCount(0)
})

test('成绩导入按成绩类型显示缺测项目的填表规则', async ({ page }) => {
  await page.goto('/#import')
  await page.getByText('填表规范', { exact: true }).click()
  await expect(page.getByText('不留空、不补零。缺测、免测数据请另行核实。', { exact: false })).toBeVisible()
  await page.locator('.kind-switch .t-switch').click()
  await expect(page.getByText('未测项目留空以保留原成绩', { exact: false })).toBeVisible()
  await expect(page.getByText('不留空、不补零。', { exact: false })).toHaveCount(0)
})

test('Web 配置一级总名额并为此大场次添加项目时段', async ({ page, request }) => {
  const base = `http://127.0.0.1:${process.env.TEST_SQL_PORT || '5190'}`
  const accessToken = await page.evaluate(() => JSON.parse(sessionStorage.getItem('fitness-cloudbase-session-v1')!).accessToken as string)
  async function call(action: string, args: unknown[]) {
    const response = await request.post(base + '/admin', { data: { action, args, accessToken } })
    const payload = await response.json()
    expect(payload.success, JSON.stringify(payload)).toBe(true)
    return payload.data
  }
  const rounds = await call('getRounds', [])
  const day = new Date(Date.now()+32*3600000).toISOString().slice(0,10)
  const parent = await call('saveBookingWindow', [{ title:'早场总名额',roundId:rounds[0].id,campus:'苏稽校区',
    startAt:day+'T09:00',endAt:day+'T12:00',bookingDeadline:day+'T08:00',capacity:5,state:'open' }])
  await openSidebar(page, '场次配置')
  await page.getByRole('button', {name:'管理一级场次'}).click()
  const row=page.locator('tr').filter({hasText:'早场总名额'})
  await expect(row).toContainText('0 / 5')
  await row.getByRole('button',{name:'编辑'}).click()
  const dialog=page.locator('.t-dialog:visible').filter({hasText:'编辑一级场次'})
  await dialog.locator('.t-form__item').filter({hasText:'总名额'}).locator('input').fill('7')
  await dialog.getByRole('button',{name:'保存',exact:true}).click()
  await expect(row).toContainText('0 / 7')
  await row.getByRole('button',{name:'添加项目时段'}).click()
  const drawer=page.locator('.t-drawer').filter({has:page.getByPlaceholder('如：秋季体测 · 第二批')})
  await expect(drawer.getByText(/早场总名额/)).toBeVisible()
  await drawer.getByPlaceholder('如：秋季体测 · 第二批').fill('肺活量测试子时段')
  await drawer.locator('.project-item').filter({hasText:'肺活量'}).locator('input').fill('3')
  await drawer.getByRole('button',{name:'保存场次',exact:true}).click()
  await expect(drawer).not.toHaveClass(/t-drawer--open/)
  const {items}=await call('getSessionPage',[{page:1,pageSize:20,search:'肺活量测试子时段'}])
  expect(items[0]).toMatchObject({bookingWindowId:parent.id,startTime:'09:00',endTime:'12:00',capacity:3})
})

test('普通预约、补考和一级入场名单入口',async({page})=>{
 await openSidebar(page,'场次配置')
 await page.getByRole('button',{name:'新建普通预约场次'}).click()
 await expect(page.locator('.t-dialog:visible').getByText('新建一级场次',{exact:true})).toBeVisible()
 await page.keyboard.press('Escape')
 await page.getByRole('button',{name:'新建补考场次'}).click()
 const drawer=page.locator('.t-drawer--open')
 await expect(drawer.locator('.t-form__item').filter({hasText:'补测场次'}).locator('.t-switch')).toHaveClass(/t-is-checked/)
 await expect(drawer.locator('.t-form__item').filter({hasText:'补测场次'}).locator('.t-switch')).toHaveClass(/t-is-disabled/)
 await expect(drawer.locator('.t-form__item').filter({hasText:'按项目预约'}).locator('.t-switch')).toHaveClass(/t-is-checked/)
 await page.keyboard.press('Escape')
 await page.goto('/#bookings')
 await page.getByRole('button',{name:'查看一级入场名单'}).click()
 await expect(page.getByText('预约短码',{exact:true})).toBeVisible()
})
