// 仅本地开发/浏览器联调预览用的项目名额与签到统计样例。
// 正式后端不得引用本文件；正式数据接入后删除本地包装即可。
const dates = ['2026-12-22', '2026-12-21', '2026-12-20']
const colleges = ['人工智能与机器人学院', '经济管理学院', '生命科学学院', '体育学院']
const projects = ['身高', '体重', '肺活量', '坐位体前屈', '立定跳远', '仰卧起坐', '引体向上', '50米跑', '800米跑', '1000米跑']
const rows = []
for (const [i, date] of dates.entries()) {
  for (const [j, college] of colleges.entries()) {
    for (const [k, project] of projects.entries()) {
      const quota = 40 + ((k * 7 + j * 5) % 6) * 5
      const empty = (i + j + k) % 9 === 0
      const occupied = empty ? 0 : Math.min(quota, 20 + ((i * 13 + j * 7 + k * 3) % (quota - 19)))
      const checkedIn = occupied ? Math.min(occupied, Math.floor(occupied * (0.72 + ((i + k) % 3) * 0.07))) : 0
      rows.push({ date, college, project, quota, occupied, checkedIn })
    }
  }
}
function rate(checkedIn, occupied) {
  return occupied ? Number((100 * checkedIn / occupied).toFixed(1)) : null
}
function projectUsagePreview(input, scopeCollege) {
  const q = input && typeof input === 'object' ? input : {}
  const page = Number.isInteger(q.page) && q.page > 0 ? q.page : 1
  const pageSize = Number.isInteger(q.pageSize) && q.pageSize > 0 && q.pageSize <= 100 ? q.pageSize : 20
  const selected = rows.filter(row => (!scopeCollege || row.college === scopeCollege) && (!q.date || row.date === q.date) && (!q.project || row.project === q.project))
  const summaryRows = selected.map(row => ({ ...row, remaining: row.quota - row.occupied, checkInRate: rate(row.checkedIn, row.occupied) }))
  const quota = selected.reduce((sum, row) => sum + row.quota, 0)
  const occupied = selected.reduce((sum, row) => sum + row.occupied, 0)
  const checkedIn = selected.reduce((sum, row) => sum + row.checkedIn, 0)
  return {
    available: true,
    rows: summaryRows.slice((page - 1) * pageSize, page * pageSize),
    total: selected.length,
    page,
    pageSize,
    summary: { quota, occupied, checkedIn, checkInRate: rate(checkedIn, occupied) },
    filters: { dates: [...dates], projects: [...projects] },
  }
}
module.exports = { projectUsagePreview, projectUsagePreviewRows: rows }
