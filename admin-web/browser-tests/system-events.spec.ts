import {test,expect,type Page} from '@playwright/test'
const base=`http://127.0.0.1:${process.env.TEST_SQL_PORT||'5190'}`
async function login(page:Page,username:string,password:string){await page.goto('/#login');await page.getByPlaceholder('请输入管理员账号').fill(username);await page.getByPlaceholder('请输入密码',{exact:true}).fill(password);await page.getByRole('button',{name:'登录',exact:true}).click();await expect(page.getByRole('button',{name:'退出登录',exact:true})).toBeVisible()}
test('统一消息、预警、学年档案与XLSX在系统学校学院身份下连通',async({page,request})=>{
 test.setTimeout(120000);await request.post(base+'/__reset')
 async function api(token:string,group:string,action:string,args:unknown[]=[]){const r=await(await request.post(base+'/'+group,{data:{action,args,accessToken:token||undefined}})).json();expect(r.success,JSON.stringify(r)).toBe(true);return r.data}
 const system=(await api('','auth','login',['system-test','System-test-123!'])).accessToken,school=(await api('','auth','login',['admin-test','private-test-password'])).accessToken
 const student=(await api(school,'admin','getStudentPage',[{page:1,pageSize:1,search:'2026001001'}])).items[0]
 await api(school,'admin','getColleges')
 await api(system,'auth','provisionAccount',[{username:'archive-college',password:'College-test-123!',role:'college_administrator',college:student.college,permissions:['reports.view','reports.export']}])
 await api(system,'auth','provisionAccount',[{username:'archive-student',password:'Student-test-123!',studentId:student.id}])
 const rounds=await api(school,'admin','getRounds')
 const previous=await api(school,'admin','getResultBatchPage',[{page:1,pageSize:20}]);for(const batch of previous.items)if(batch.published)await api(school,'admin','setPublished',[batch.id,false,batch.version])
 const csv='学号,姓名,性别,年级,身高,体重,肺活量,50米跑,坐位体前屈,立定跳远,力量,耐力跑\r\n2026001001,陈同学,男,1,172,62,3800,7.8,12,230,12,245'
 let target:string=''
 for(const [index,score]of [80,60,40].entries()){
  const preview=await api(school,'admin','previewImport',[csv,{name:'档案验证批次'+index,academicYear:'2026—2027',date:`2026-1${index}-01`,roundId:rounds[0].id}])
  let batch=await api(school,'admin','confirmImport',[preview.token])
  const record=batch.records[0],report=record.report;target=report.id
  batch=await api(school,'admin','reviseReport',[{reportId:report.id,batchVersion:batch.version,reason:'核查试验单项得分',items:report.items.filter((item:{id:string})=>!['height','weight'].includes(item.id)).map((item:{id:string;value:number})=>({id:item.id,status:'measured',value:item.value,review:{score,bonus:0}}))}])
  await api(school,'admin','setPublished',[batch.id,true,batch.version])
 }
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='warning'&&m.text().includes('[Vue warn]'))errors.push(m.text())})
 await login(page,'system-test','System-test-123!');await page.goto('/#automation')
 await expect(page.getByRole('heading',{name:'自动通知',exact:true})).toBeVisible();await expect(page.getByText('预警阈值',{exact:true})).toBeVisible()
 await page.getByText('发送记录',{exact:true}).click();await expect(page.locator('tbody:visible')).toContainText('已送达')
 await page.getByRole('button',{name:'退出登录',exact:true}).click();await login(page,'admin-test','private-test-password')
 await page.goto('/#health-alerts');await expect(page.getByRole('heading',{name:'异常预警',exact:true})).toBeVisible();await expect(page.locator('tbody:visible')).toContainText('连续下降')
 await page.goto('/#notifications');await expect(page.locator('tbody:visible')).toContainText('未读');await page.getByRole('link').filter({hasText:'连续下降'}).first().click();await expect(page.locator('.t-dialog:visible')).toContainText('最近三次')
 await page.locator('.t-dialog:visible .t-dialog__close').click();await page.goto('/#health-archives')
 await expect(page.getByRole('heading',{name:'学年档案',exact:true})).toBeVisible();await expect(page.locator('tbody:visible')).toContainText('陈同学')
 await page.getByRole('button',{name:'查看档案',exact:true}).first().click();const dialog=page.locator('.t-dialog:visible');await expect(dialog).toContainText('肺活量');await dialog.getByText('变更留痕',{exact:true}).click();await expect(dialog).toContainText('核查试验单项得分');await dialog.locator('.t-dialog__close').click()
 const download=page.waitForEvent('download');await page.getByRole('button',{name:'导出档案 XLSX',exact:true}).click();const file=await download
 const {default:ExcelJS}=await import('exceljs'),workbook=new ExcelJS.Workbook();await workbook.xlsx.readFile((await file.path())!);expect(workbook.worksheets[0]!.rowCount).toBeGreaterThan(3)
 await page.getByRole('button',{name:'退出登录',exact:true}).click();await login(page,'archive-college','College-test-123!');await page.goto('/#health-archives');await expect(page.locator('tbody:visible')).toContainText(student.college)
 await expect(page.getByRole('button',{name:'生成学年归档',exact:true})).toHaveCount(0)
 const studentToken=(await api('','auth','login',['archive-student','Student-test-123!'])).accessToken
 const inbox=await api(studentToken,'auth','getMessagePage',[{page:1,pageSize:20}]);expect(inbox.items.filter((n:{category:string})=>n.category==='results')).toHaveLength(3)
 const archives=await api(studentToken,'fitness','getArchiveVersionPage',[{reportId:target,page:1,pageSize:1}]);expect(archives.total).toBe(1)
 expect(errors).toEqual([])
})
