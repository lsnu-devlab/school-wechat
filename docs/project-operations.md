# 项目预约运营闭环（#75）设计与接口说明

> 依赖 [#74 按项目预约主流程](project-booking.md) 的项目目录、`session_items` / `booking_items` 与 `session_item_attendance` 视图；依赖已合入的校区范围（`0022_campus_scope.sql`）与学院权限规则。
> 本轮只改本地代码并跑本地测试（PGlite / Playwright），**未部署、未上云、未执行云端迁移**。

## 1. 范围

- 现场工作台：按项目核验（查看所选全部项目及各自场地）、重复扫码只登记一次、负责校区/场次限制；签到异常登记与异常列表。
- 电脑端预约名单：新增「项目」列与项目筛选（10 项 +「整场」），服务端分页；项目/状态/场次/关键词变化回第一页；列表与 CSV 使用同一条件。
- 名单权限：学院账号只查本院本校区、不返回预约码、跨院参数被拒并审计；不能用学校专用场次接口或 `checkin` 组越界。
- 项目名额与签到统计：日期 × 校区 × 项目汇总真实名额、占用、剩余、已签到、签到率；占用为 0 显示「无样本」；学校/学院同一口径、各自范围。

## 2. 现场工作台按项目核验

`miniprogram/admin/pages/checkin/*`：

- 扫码 / 输入预约码 → `checkin/findCredential` → `adminService.getSession` → `bookingView`。`AdminBooking.items[]`（`#74` 已加）带出学生所选**全部**项目及各自场地（苏稽：文体中心一楼 / 田径场；海棠：北校区操场）；旧整场预约没有 `items`，页面只显示整场场次。
- 重复扫码：`checkin/changeBooking` 对已 `checked_in` 的预约直接返回当前记录，不重复写事件/不重复计数（既有行为，`tests/admin-pages.cjs` 与 `tests/project-operations.test.cjs` 均覆盖）。
- 负责范围：`findCredential` / `changeBooking` 仍按 `staffCampus(actor)` 过滤场次校区（旧空校区兼容）；签到页带 `sessionId` 时，预约不属于当前场次会被拒绝（「该预约不属于当前场次，请返回名单核实」）。

## 3. 签到异常登记

迁移 `database/migrations/0026_checkin_exceptions.sql`：新增 `fitness.checkin_exceptions`：

| 列 | 说明 |
| --- | --- |
| `id` | uuid 主键 |
| `booking_id` / `session_id` / `student_id` | 关联预约、场次、学生（冗余便于按场次查询） |
| `reason` | 异常原因，2—200 字（去首尾空白后校验） |
| `handled_by` | 处理人（`accounts.id`，登记时取当前登录账号） |
| `created_at` | 登记时间 |

- **只追加记录，不更新 `bookings` / 签到状态 / 版本号**；重复登记允许（每次一条）。
- 权限：学校管理员与 `checkin_staff` 可登记/查询；`checkin_staff` 只能操作 `staffCampus` 负责校区的预约/记录（不匹配返回 `NOT_FOUND`）；学院账号调用 `checkin/addCheckinException` 或 `checkin/getCheckinExceptionPage` 直接 `FORBIDDEN`。
- 审计：登记写 `admin_events(action='checkin_exception', target_id=bookingId)`，另计入既有 `access_audit` 请求日志。
- 接口：
  - `checkin/addCheckinException({ bookingId, reason })` → `{ id, bookingId, sessionId, reason, createdAt }`；也可由 `admin` 组同 action 调用（仅管理员/签到员）。
  - `checkin/getCheckinExceptionPage({ page, pageSize, sessionId? })` → `{ items, total, page, pageSize }`；`items[]`：`{ id, bookingId, sessionId, reason, createdAt, student:{name,studentNo,college,className}, handledBy（登录账号名）, session:{title,date} }`；签到员按负责校区分页过滤。`admin` 组同样可用。
- 小程序：核对结果卡片新增「登记异常」→ 展开原因输入（`t-input`，最多 200 字）→「保存异常记录」；成功后提示「异常已记录」并回读列表；卡片下方展示当前场次/校区的「异常记录」（学生、原因、场次、登记人、时间）。异常登记不改变 `booking.status/version`。

## 4. 电脑端预约名单（`admin-web/src/views/Bookings.vue`）

### 4.1 项目列与筛选

- `BookingPageQuery` 新增 `itemCode?: string`：空/`all` = 全部；`whole` = 仅旧整场预约（无 `booking_items`）；其余必须是合法项目编码（非法值 `INVALID_ARGUMENT`「项目筛选条件有误」）。
- 后端 `admin.ts bookingPage` 用 `EXISTS (SELECT 1 FROM fitness.booking_items bi WHERE bi.booking_id=b.id AND bi.item_code=$5)` 过滤；`whole` 用 `NOT EXISTS`。与 `sessionId` / `attendance`（`all|pending|signed`）/ `search` 组合为 AND 条件；计数与分页同一 WHERE。
- 列表新增「项目」列：`项目名 场地`（每项一行）；旧整场显示「整场」。
- 筛选变化（项目/状态/场次/关键词）都回调 `filterChanged()` 将 `current=1` 再从第 1 页请求；分页用服务端 `LIMIT/OFFSET` 与 `total`。
- 导出：`exportRows` 使用与列表相同的 `bookingQuery(1,100)`（含 `itemCode` 与当前关键词/状态/场次，逐页 100 条、检测名单变化），CSV 表头在「地点」后新增「项目」列，单元格为 `名称（场地）、…`，旧整场为「整场」；行数 = 当前条件 `total`。

### 4.2 学院账号范围与边界

学院账号（`access.level==='college'`）在 `admin` 组调用 `getBookingPage` 时走独立分支（`admin.ts dispatch`）：

1. `requireCollege(actor,'students.view')`：没有 `students.view` 直接 `FORBIDDEN`。
2. 传了 `college` 且不是本院 → `FORBIDDEN`「只能查询本院预约记录」，并记 `admin_events(action='access_denied:admin.getBookingPage')`。
3. 固定过滤：`students.college = 本院` 且场次 `campus = collegeCampus(actor)`（兼容旧空校区）；强制 `allowCredential=false`：响应 `AdminBooking.credential=''`，且关键词搜索不匹配预约码哈希（避免借搜索探测他院凭证）。
4. 成功读取写 `admin_events(action='college_bookings_read')`。
5. 学校管理员路径不受影响（全部校区、返回预约码）。

其它边界：

- `checkin` 组对学院账号整体 `FORBIDDEN`（不能经 `checkin/getBookingPage`、`checkin/findCredential`、`checkin/changeBooking` 绕过）。
- `admin/getSessionOptionPage`、`admin/getSessionPage`、`admin/getSessions` 等学校/签到专用接口仍对学院 `FORBIDDEN`。
- 电脑端菜单（`admin-web/src/workspace/pages.ts`）：学院有 `students.view` 时开放「预约查询」；没有 `reports.view` 仍看不到统计。
- 学院在预约名单页面**不显示场次筛选入口**（`v-if="schoolAccess"`），不会调用学校专用场次接口；仅保留关键词、项目、签到状态筛选与导出。
- 学院导出沿用同一 `getBookingPage`，因此只含本院本校区记录且预约码为空（默认脱敏，不导出凭证）。
- 待确认：如后续确需学院导出预约码，应另加权限位并在后端单独放行；当前默认不带。

## 5. 项目名额与签到统计

### 5.1 口径

- 数据源：`fitness.session_item_attendance`（`session_items` × 有效 `booking_items`，已按取消/超时/放弃剔除、含补位后的占用与已签到数） JOIN `sessions`。
- 行维度：**日期（上海时区） × 校区 × 项目**；`key = date|campus|project`。
- 字段：`date, campus, project(编码), projectName, quota(名额=sum capacity), occupied(占用=sum occupied_count), remaining(quota-occupied), checkedIn(已签到=sum checked_in_count), checkInRate`。
- `checkInRate = round(100 × checkedIn / occupied, 1)`；**`occupied=0` 时为 `null`**，页面显示「无样本」，不显示 0%。
- 满额：`remaining=0` 在页面以「已满」标签显示。
- 汇总 `summary` 为同筛选下全部行的合计（不是当前页）：`quota/occupied/remaining/checkedIn/checkInRate`（`occupied=0` → `null`）。
- 与预约名单对账：未取消时，按某项目筛选的预约名单条数 = 该项目各行 `occupied` 之和；已签到条数 = `checkedIn` 之和（同一预约可含多个项目，故「全部项目」下统计按项目名额计数，与名单条数不能直接相加比较）。测试覆盖 `vital/sprint` 对账与签到后 `attendance:'signed'` 条数对账。

### 5.2 接口

`admin/getProjectUsage`：

```jsonc
// 入参
{ "page": 1, "pageSize": 20, "date": "2026-12-26", "project": "vital", "campus": "苏稽校区" } // 后三项可选
// 返回
{
  "rows": [{ "key": "2026-12-26|苏稽校区|vital", "date": "2026-12-26", "campus": "苏稽校区",
             "project": "vital", "projectName": "肺活量",
             "quota": 2, "occupied": 2, "remaining": 0, "checkedIn": 1, "checkInRate": 50 }],
  "total": 5, "page": 1, "pageSize": 20,
  "summary": { "quota": 6, "occupied": 4, "remaining": 2, "checkedIn": 2, "checkInRate": 50 },
  "filters": { "dates": ["2026-12-26", "2026-12-25"],
               "projects": [{ "code": "vital", "name": "肺活量" }] }
}
```

- 校验：`project` 必须是项目目录编码（或 `all`/空）；`campus` 必须是 `海棠校区|苏稽校区`；非法值 `INVALID_ARGUMENT`。`pageSize` 1—100。
- `filters.dates` / `filters.projects` 由真实数据（有 `session_items` 的场次）动态得出，不写死；`projects` 按项目目录顺序返回。
- 分页：`ORDER BY date DESC, campus, project LIMIT/OFFSET`；`total` 为行数。
- 权限：
  - 学校管理员（`administrator`）可看全部，可按 `campus` 筛选。
  - 学院账号需 `reports.view`（缺权限 `FORBIDDEN`）；强制 `campus = collegeCampus(actor)`（传其他校区 `FORBIDDEN`）；且只统计**面向本学院开放**的场次（`session_colleges` 为空或包含本学院）。学院端页面与学校端同一 `ProjectUsage.vue`，校区下拉只显示本院校区。
  - 学院不能用其他接口越界（`getProjectUsage` 分支在 `administrator`/`checkinStaff` 校验之前，仅按上述条件放行）。

### 5.3 页面

- 新增 `admin-web/src/views/ProjectUsage.vue`：日期/项目/校区下拉（来自 `filters`）、刷新、汇总描述（名额/占用/剩余/已签到/签到率，无样本）、服务端分页表（日期/校区/项目/名额/占用/剩余/已签到/签到率）、空态说明「签到率 = 已签到人数 ÷ 占用名额；占用为 0 时显示『无样本』」。
- 入口：学校「体测统计」`ReportsWorkspace.vue` 与学院「本院体测统计」`CollegeStatistics.vue` 都增加「项目名额与签到」页签（同一组件、同一后端动作，按 `access` 自动决定范围）。
- 不使用模拟数据：正式接口直接查库；`tests/fixtures` 未新增统计假数据。
- 合并上游 #81（`fix/issue-75-project-usage-stats`）后：保留其统一的 `ReportsWorkspace.vue`（`college` 属性、学院隐藏单项分析/历年对比）与页签命名，把原来仅本地预览的配额面板替换为本 PR 的真实 `ProjectUsage.vue` 页签（学校与有 `reports.view` 的学院始终可见）；后端 `projectUsage` 由「返回 available:false 的占位」改为真实统计，同时移除已不再需要的 `SPORTS_ADMIN_PREVIEW` 钩子、`tests/fixtures/local-project-usage.cjs`、`tests/project-usage-fixture.cjs` 与 `tests/frontend.cjs` 中对应引用。

## 6. 迁移与兼容

- 新增 `database/migrations/0026_checkin_exceptions.sql`（紧接 `#74` 的 `0025_project_booking.sql`）：只新增 `fitness.checkin_exceptions` 表、索引、RLS 策略与 `fitness_runtime` 的 `SELECT,INSERT` 授权（`anon/authenticated` 撤销），并记录 `schema_migrations` 版本 `0026_checkin_exceptions`。不改动既有表/视图，可先执行迁移再发布函数。
- 统计直接复用 `#74` 的 `session_item_attendance` 视图，无新增统计表；旧整场场次没有 `session_items`，不出现在项目统计中（名单仍可按「整场」筛选）。
- 名单的 `itemCode` 为可选参数；不传时与旧版行为一致（全部预约，旧整场 `items` 为空）。
- 迁移编号（合并最新 origin/develop 后）：上游已含 `0023_booking_item_project.sql`（占位列 `bookings.item_code` 与旧单项目筛选）、`0024_campus_venues.sql`（校区场地口径）；本堆叠迁移顺延为 `0025_project_booking.sql`（#74，含放宽 `item_code` CHECK 到 10 项目级以兼容旧占位数据）、`0026_checkin_exceptions.sql`（#75）、`0027_retest.sql`（#76）。新模型仍以 `booking_items` 多项目为准；`getBookingPage` 的项目筛选与 `adminBooking` 的 `itemCode/itemName` 对旧 `item_code` 占位记录做兼容回退（详见 [project-booking.md](project-booking.md)）。

## 7. 测试

| 文件 | 覆盖 |
| --- | --- |
| `cloudfunctions/tests/project-operations.test.cjs` | 预约名单项目筛选（项目列、`whole` 整场、组合筛选、非法值）；学院名单范围（本院本校区、无预约码、关键词不匹配预约码、跨院参数 `FORBIDDEN` + `admin_events` 审计、缺 `students.view`、`checkin` 组/学校场次接口拒绝、学校不受限）；统计口径/筛选/动态选项/无样本/分页/汇总/与名单对账；签到后已签到数与签到率、重复签到不重复计数、学院统计范围与权限；异常登记（原因校验、只写记录不改签到、处理人/列表/场次过滤、跨校区 `NOT_FOUND`、学院拒绝、签到后记录仍在）。 |
| `tests/project-checkin-page.cjs` | 签到页展示 `booking.items` 全部项目与场地；登记异常原因校验、成功提示、回读列表、签到状态与版本不变；模板包含项目/异常文案。 |
| `admin-web/browser-tests/admin.spec.ts` | 新增「预约名单按项目筛选、导出项目列，并与项目名额签到统计对上」：真实 API 建项目场次/学生/预约 → 项目筛选、项目列、CSV 表头与行数、整场筛选；统计页签真实数字、满额/无样本、日期与校区。新增「学院账号预约查询…」：学院菜单入口、无场次筛选按钮、仅本院记录且无预约码、`getSessionOptionPage`/`getSessions`/`checkin` 组/跨院参数均被拒。既有学院权限测试同步移除「预约查询应隐藏」。 |
| `tests/` 既有 | `scripts/check.cjs` 主套件与 `scripts/ci-extra-tests.cjs` 补充套件全通过。 |

本地验证与 GitHub Actions 结果见 PR 说明。

## 8. 未做 / 待确认

- **负责场次**：当前权限模型仍为「负责校区 + 工作台所选场次（`sessionId` 客户端校验）」；没有按教师分配单场次的表。如学院要求「只能签到被指派的某一两场」，需另加指派关系并同步 `findCredential` / `changeBooking` / 异常登记。
- 学院导出预约码：默认脱敏（空字符串）；待学院确认是否另开权限。
- 项目统计的学院范围口径：面向本学院开放的场次（非只统计本院学生占用）；如需按「本院学生实际占用」拆分名额，需要学院与教务处确认共享名额的分摊口径。
- 移动端现场工作台的「异常记录」为当前校区/场次最近 20 条，暂无独立的全量异常管理页面（接口已支持分页，可按场次过滤）。
