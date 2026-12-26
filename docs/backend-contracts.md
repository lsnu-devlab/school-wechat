# 云函数业务契约

当前协议以源码和 shared/contracts.ts、shared/administration.ts 为准；运行与限制见 backend-deployment.md。

## 传输与权限

请求 {action,args,accessToken?}，响应 {success:true,data} 或 {success:false,error:{code,message}}。Web 使用 Bearer；小程序使用云调用 accessToken 字段。旧 sessionToken 拒绝。身份必须由平台核验，不能传 accountId、studentId 或 role 授权自己。

- auth：login(username,password)、refresh(refreshToken)、logout、getSession、getStudent、getAdminContact；管理员可 provisionAccount、linkAccount、resetPassword、getAccounts、setAccountDisabled。
- appointment：getSlots、getSlot、getBookings、getBooking；仅绑定学生可创建、取消、改约、放弃本人预约。
- 学生列表使用 getBookingPage({page,pageSize,status})；日历使用 getSlotBrowser({date?,month?,bookingId?,period,page,pageSize})，返回日期摘要、当日时段页及同轮有效预约关联。均只读本人身份，最大100条，客户端每页20条。
- checkin：getSessions、getBookingPage、findCredential、changeBooking。签到人员可签到，取消仍要求 administrator。
- fitness：getReports、getReport；仅本人已发布成绩。
- 学生成绩页使用 getReportPage({page,pageSize}) 返回摘要，选中后用 getReport 读取一份明细，不自动装载全部报告项目。
- admin：场次、名单、批次、导入、发布、轮次、核分、修订历史及配置；要求 administrator。
- 教师工作台 getWorkbenchPage({page,pageSize})、场次筛选 getSessionOptionPage({page,pageSize}) 允许现场签到人员读取；getBookingPage 响应附带当前页相关 sessions，避免客户端全量读取场次。

超级管理员以独立 super_administrator 角色标识，同时保留 administrator 业务权限，兼容全部函数。当前仅 lsnu_admin 拥有该角色，数据库唯一索引保证项目只有一个超管。provisionAccount 不接受 super_administrator；普通管理员不能停用、重置密码或重新关联超管账号，后端在实际写入前强制检查，前端按钮不是权限边界。

超管可 startImpersonation(accountId)，返回 {id,username,roles,student,expiresAt}，不返回目标 Token。代入请求携带 impersonationId，仍使用原超管 accessToken；服务端按目标身份处理，只读白名单、30分钟有效、每次重查权限。endImpersonation(id) 结束并追加审计。普通账号不可使用此能力，代入期间禁止写业务和身份操作。小程序工作台提供选择入口，各页显示退出横条。

## 管理分页与汇总

getStudentPage({page,pageSize,search?,college?}) 返回 {items,total,colleges}；getSessionPage({page,pageSize,search?,state?,date?,campus?}) 返回 {items,total}；getResultBatchPage({page,pageSize,search?,published?}) 返回 {items,total,page,pageSize}。page 从1开始，pageSize最大100。批次摘要包含 recordCount，records为空，不能将它当作完整报告；详情使用 getResultBatch(id)。getOverview 返回服务端日期、今日占用/签到/待签到、待发布批次数、近期五场与学院聚合。旧全量接口保留兼容，新增页面优先使用分页与汇总。

Web 预约查询使用 getBookingPage({page,pageSize,sessionId?,search?,attendance?,itemCode?})，attendance 为 all/pending/signed，itemCode 省略或 all 表示全部项目、whole 表示未记录项目的旧整场预约、其余为体测项目编码；返回 {items,total,page,pageSize}，记录包含可选 itemCode/itemName（旧整场不返回）。搜索和筛选在数据库分页前完成，学生信息批量装配。页面每页20条；导出使用同一筛选条件按每批100条获取完整名单，不把当前页误作全部结果。signed 保留原页面对已签到及兼容结束状态的分类口径。学院账号需 students.view，服务端固定按本院且本校区（沿用校区权限规则，旧空校区兼容）范围查询和导出，拒绝跨学院范围参数，并记录 college_bookings_read 审计。学院返回的记录不包含预约凭证（credential 为空），关键词搜索只匹配姓名和学号，不匹配预约码；学院只能调用 admin/getBookingPage，checkin 组接口仍对学院拒绝。电话端/学校管理员接口保持原返回。

项目名额与签到统计使用 `admin/getProjectUsage({page,pageSize,date?,project?,campus?})`，返回 `{rows,total,page,pageSize,summary,filters}`；rows 含 `key/date/campus/project/projectName/quota/occupied/remaining/checkedIn/checkInRate`，`checkInRate` 在占用为 0 时为 `null`（页面显示“无样本”）。仅学校管理员或有 `reports.view` 的学院可调用；学校可按 `campus` 筛选（全部/海棠/苏稽），学院范围由服务端固定为本院校区且只统计面向本学院开放的场次。数据来自 `session_item_attendance` 真实统计（#75 接入，替代 #81 的未接入占位与本地样例预览）。

## 预约

requestId 绑定账号、动作、规范化输入。相同请求重放原结果；不同输入拒绝。客户端网络失败或内部未知结果先查询，再使用原 requestId 重试。幂等结果可能是旧快照，展示二维码前以最新预约状态为准。保留期默认七天，超过清理窗口不承诺重放。

READ COMMITTED 同连接事务；幂等键锁→学生→场次排序→预约。名额统计 status<>cancelled；同轮次 reserved/checked_in 唯一。取消截止包含边界即拒绝，签到窗口为[start,end)。cancelUntil 独立于 bookingDeadline，默认兼容旧表单且不晚于开始。

新签到还要求所属场次 state=open；暂停或关闭返回 SESSION_UNAVAILABLE，手动、扫码及直接接口调用均由后端检查。已经完成的重复签到返回原结果，不新增签到写入。小程序确认页按 cancelUntil 显示取消截止，签到及取消截止统一显示上海时间。改约页按 bookingId 选原预约，候选仅限同轮次，后端仍拒绝跨轮次改约。

## 管理写入

saveSession(input,id?,version?)；修改已有场次需 version。已有任何预约历史时不能改变日期、时段、地点，容量不能低于占用。createRound({name,academicYear}) / getRounds；多轮次创建必须明确 roundId。

previewEmergencyCancellation / confirmEmergencyCancellation（仅学校管理员）：输入 `{reason, sessionIds[], campus?}`，sessionIds 为 1 至 1000 个去重后的明确场次 ID；省略 campus 保持原按选中场次停办。传入 campus 时必须是合法校区（海棠校区/苏稽校区），后端锁定场次并校验每一个所选场次都属于该校区，混入其他校区或未设置校区的旧场次返回 INVALID_ARGUMENT，不取消任何预约。确认需带预览 token 和 requestId；数据变化返回 VERSION_CONFLICT；同账号同 requestId 相同内容重放返回原结果，重复确认只执行一次。只取消待签到预约、关闭场次并通知受影响学生，已签到记录和其他校区不受影响。

电脑端 getSessionPage 支持可选 campus 精确筛选（不包含未设校区的旧场次）；非法校区返回 INVALID_ARGUMENT。该筛选供场次管理页按校区选择/全选停办范围使用，不影响学生端或现场教师的已有校区权限过滤。

学校管理员全局校区筛选：getOverview({campus?}) 的今日占用、签到、待签到、近期场次和学院预约分布按校区过滤（待发布成绩批次为全校口径）；getBookingPage({...,campus?})、getStatistics({...,campus?}) / exportStatistics 仅对学校管理员生效，campus 必须是合法校区，非法值返回 INVALID_ARGUMENT；省略或空字符串仍为全校。学院管理员继续使用服务端固定的本院+本校区范围，忽略请求中的跨范围校区参数；现场教师仍用绑定校区，不能通过参数切换。统计图表与导出沿用同一 campus 范围。

账号预录先创建禁用记录，外部成功后仅允许版本仍为初始值的记录激活；管理员停用会递增版本并阻止预录重试自动激活。远端失败后允许同 UID 重试，不重置已有密码。

linkAccount({accountId,uid,version}) 必须携带页面读取的账号版本；远端身份查询后，在账号行锁内再次检查版本。冲突返回 VERSION_CONFLICT。关联只更新平台身份并递增版本，保留 disabled，不隐式启用；启用单独调用 setAccountDisabled(id,false,currentVersion)。旧 Web 缓存缺少 version 时会被拒绝，发布后需刷新页面。

成绩 previewImport 持久化预览；confirmImport 按预览 token 同事务确认且可重放。setPublished(id,published,version) 只允许完整成绩发布；reviseReport({reportId,batchVersion,reason,items}) 要求未发布，写前后快照并递增批次版本。

测量值在评分前必须能精确表示为最多三位小数，与 numeric(12,3) 一致；导入预览、导入确认及修订共用校验，不先评分再依赖数据库舍入。确认时也会拒绝旧预览的超精度值并整体回滚；已确认历史数据不自动改写。成绩 CSV 按项目 ID 映射到固定列，缺项留空，力量/耐力按性别选择 pullup/situp 和 run1000/run800。

## 数据安全

业务位于 fitness schema，平台 auth schema 不直接修改。客户端角色没有业务表权限。预约凭证和幂等响应加密，密钥仅服务端保存。当前方案 B 使用标准规格 PostgreSQL，保留 pg.Pool 私网 TLS 同连接事务，不使用共享实例 RPC 改造。详见运行文档。

## 补考资格与预约入口（#53 前端 / #52 后端交接）

学生端只展示后端结论，不计算资格、不累加次数。后端 #52 接入时按以下契约下发：

- `FitnessReport.retest?: RetestEligibility` 为可选字段；缺失或 `status='closed'` 时前端整卡隐藏，老成绩不受影响。
- `status` 只能是 `eligible`（有资格可预约）、`pending`（已预约待补测）、`ineligible`（无资格）、`no_session`（有资格但暂无场次）、`closed`（入口关闭）。
- `reasonText` 为后端生成并直接展示给学生的原因；`pendingBookingId` 仅在 `pending` 且需要直达预约详情时下发。
- `attemptsUsed`、`attemptsLimit` 为可选字段，是否展示及扣减口径由 #52 确认；后端未下发时前端不显示次数，不填默认上限。
- `getReport` 的完整报告必须携带最新 `retest`；`getReportPage` 可只返回摘要，但若返回 `retest` 必须与详情一致。
- `getSlotBrowser` 的第一个查询参数已接受可选 `retestReportId`。#52 必须校验该报告属于当前登录学生且为可预约状态，再筛选补测场次；不能只信任前端传入的 ID。
- `createBooking` 入参白名单已按 #74 扩展为 `slotId`、`requestId` 与可选 `itemCodes`（项目场次必填）；补测报告关联仍未实现，待 #76 接入。真实后端必须依据权威场次/资格记录建立预约与补测报告的关联，或经评审后扩展命令契约；不要依赖云函数内存或前端 `globalData` 作为业务凭据。

前端行为：`eligible` 写入导航上下文 `globalData.retestReportId` 后切换到场次 tab；场次页把上下文传给 `getSlotBrowser` 并在选场时通过 URL 传给确认页；`pending`、退出补测、预约成功后清空上下文。该上下文只用于页面流转，不是资格证明。

本地预览仅存在于 `cloudfunctions/tests/support/web-server.cjs`，且要求 `SPORTS_LOCAL_DEV=1`：默认 `eligible`；可用 `SPORTS_RETEST_STATE=pending|ineligible|no_session|closed` 固定单态，或 `rotate` 按报告 ID 分配五态。演示服务按登录令牌模拟“选择补测场次 → `createBooking` 成功 → 报告变 `pending`、`attemptsUsed=1`、`pendingBookingId=真实预约 ID`”；取消或放弃成功响应后回到可预约演示态（是否允许及次数口径仍由正式后端决定）。该内存模拟不能作为正式规则，接入 #52 后删除包装即可，页面和翻译层不改。

回归测试：`tests/retest-entry.cjs` 覆盖五态翻译、上下文写入/清理、详情参数、场次透传与确认页；`tests/result-entry.cjs` 覆盖成绩页到详情页的导航。提交 #53 前将 `miniprogram/config/backend.ts` 的 `useLocalInDevtools` 改回 `false`，并排除本机配置与预览脚本。

## 按项目预约（#74）

完整设计与迁移说明见 [project-booking.md](project-booking.md)。要点：

- 项目目录为独立字典（10 项，含性别适用、室内/室外类别、成绩码映射），不直接复用 `scoreItems`；场地按「校区 + 项目类别」：苏稽 indoor=文体中心一楼 / outdoor=田径场，海棠统一北校区操场。
- 场次配置了 `session_items` 就是项目场次：`getSlot` / `getSlots` / `getSlotBrowser` 返回 `items[]`（按本人性别过滤，含 `venue`、`remaining`）；`remaining` 为本人可见项目余量合计。旧整场场次没有 `items` 字段。
- `createBooking` 新增可选 `itemCodes`（1—10 项，不重复）；项目场次必填，旧整场不得传。任一项目满额返回 `ITEM_FULL`，`error.details = { itemCodes, itemNames }`，整单失败不产生部分预约；同轮同项目重复、同一场次重复、或与同轮其他有效预约时间区间重叠（首尾相接不算）返回 `DUPLICATE_BOOKING`（时间重叠消息为「该时段与已有预约时间重叠，请选择其他场次」）。普通预约只与普通预约比较、补测只与补测比较，补测与原普通预约仍可共存。
- 同一学生同一轮可有多条有效预约（不同场次、不同项目）；同一场次唯一由 `bookings_active_student_session_uq` 保证，跨场次时间重叠由事务内 `getSession(startAt/endAt)` 校验；同一轮同一项目唯一在事务内按学生锁校验。旧整场场次仍按每轮一条有效预约。
- 改约整单进行且项目集合固定：目标场次未开放原项目、项目满额或同时段冲突（含目标时间与本人其他有效预约重叠，排除自身）都会失败并保留原预约；旧整场原预约不能改到项目场次。
- `getSlotBrowser` 新增 `activeBookings[{id,slotId,roundId,date,time,startAt,endAt,retest,items[{code,name}]}]`：本人本轮有效预约摘要（普通与补测都含、带 `retest` 标记），供场次列表提示、二级选项目页禁用已预约项目与时间重叠提示。`items[].activeBookingId` 语义不变：项目场次仅本时段已有有效预约时返回。
- `saveSession` 新增 `items[{itemCode, capacity}]`：有 items 时 `capacity` 由服务端按之和写回；名额不能低于已占用、不能取消有占用的项目；已有整场预约的场次不能改为项目预约（`CONFLICT`）。`items` 为空/不传是旧整场。
- `Booking` / `AdminBooking` 增加 `items[]`（项目 + 各自场地）；`AdminSession` 增加 `items[]`（容量/占用/余量）；学校消息正文带预约项目与场地。
- 迁移 `0025_project_booking.sql` 先于函数发布；本次未部署云端。


## 项目预约运营闭环（#75）

完整设计与迁移说明见 [project-operations.md](project-operations.md)。要点：

- `admin/getBookingPage` / `checkin/getBookingPage`：`itemCode` 可选（`all` 全部、`whole` 仅旧整场、项目目录编码按 `booking_items` 过滤）；`AdminBooking.items[]` 带名称与各自场地；分页、计数、状态/场次/关键词组合筛选与 CSV 导出同一条件。
- 学院账号：`admin/getBookingPage` 固定 `students.college=本院` 且 `campus=collegeCampus(actor)`，强制 `allowCredential=false`（`credential=''`、关键词不匹配预约码）；缺 `students.view`、跨院 `college` 参数返回 `FORBIDDEN`（后者记 `access_denied:*`），读取成功记 `admin_events('college_bookings_read')`；`checkin` 组对学院整体 `FORBIDDEN`。
- `admin/getProjectUsage`：按「日期 × 校区 × 项目」汇总真实 `session_item_attendance`；入参 `{page,pageSize,date?,project?,campus?}`；返回 `rows[key,date,campus,project,projectName,quota,occupied,remaining,checkedIn,checkInRate]`、`total/page/pageSize`、`summary{quota,occupied,remaining,checkedIn,checkInRate}`、`filters{dates,projects:[{code,name}]}`；`checkInRate` 在 `occupied=0` 时为 `null`（无样本），剩余为 0 显示已满；学院需 `reports.view`，固定本院校区、仅面向本学院开放的场次；传其他校区 `FORBIDDEN`。
- `checkin/addCheckinException({bookingId,reason})` / `checkin/getCheckinExceptionPage({page,pageSize,sessionId?})`（`admin` 组也可调用）：迁移 `0026_checkin_exceptions.sql`，只追加记录，不改变签到状态；签到员按负责校区限制，学院禁止；登记写 `admin_events('checkin_exception')`。
- 小程序签到页展示 `booking.items`、支持登记异常（不改状态）并回读异常列表；`tests/project-checkin-page.cjs` 覆盖。
- 迁移 `0026_checkin_exceptions.sql` 先于函数发布；本次未部署云端。


## 补考全链路（#76）

完整规则、数据模型、接口与测试见 [retest.md](retest.md)。要点：

- 学院口径：所有人都有补考机会（不按分数卡资格）；补考只在专门补测时段/补测场次开放；可报场次里开启的全部性别适用项目；不限次数；补测场次挂原成绩轮次；与原预约可共存；补测预约不可改约（取消后重约）。
- 迁移 `0027_retest.sql`：`sessions.is_retest`、`bookings.retest_report_id`、`result_batches.kind` 扩为 `('import','exempt','retest')`、`report_revisions.source`（`'revise'|'retest'`）。先迁移再发布函数。
- `FitnessReport.retest` 五态（`eligible`/`pending`/`no_session`/`closed`/`ineligible`）由后端 `backend/retest.ts` 按报告轮次实时下发到 `fitness/getReport(s)` 与 `fitness/getReportPage`；不返回次数；`pending` 带 `pendingBookingId`。
- `SessionInput.isRetest`（`saveSession` 校验：须项目模式；已有预约场次不能改标记）；`AdminSession.isRetest`、`TestSlot.isRetest`、`Booking.retest` 下发。`getSlots` 排除补测场次；`getSlotBrowser` 不传 `retestReportId` 只返回普通场次、传则只返回原成绩轮次的补测场次。
- `appointment/createBooking` 新增 `retestReportId`：补测场次必填并校验归属/已发布/非免测/轮次；普通场次不可传；补测预约不与普通预约争「同轮同项目」唯一（仅同场次唯一），占项目名额（`ITEM_FULL`），可取消释放；`rescheduleBooking` 对补测预约返回 `BOOKING_STATE_CONFLICT`，普通改补测返回 `SESSION_UNAVAILABLE`。
- 成绩导入 `ImportMeta.kind='retest'`：预览校验该轮次有已发布原成绩；`setPublished` 发布补测批次时 `coverWithRetest` 逐项覆盖同一学生同轮次最近已发布原成绩（重算总分/等级），自动写 `report_revisions(source='retest', reason='补测覆盖（批次名）', before/after, actor, occurred_at)`，删除补测临时报告；补测批次不可撤回。覆盖记录与修订历史可在 `getRetestCoveragePage` / `getReportRevisions` 查看（前后值、操作人、时间、原因）。
- `admin/getRetestCoveragePage({page,pageSize,date?,project?,search?,college?})`：分页 + 真实数据筛选项（覆盖日期、变更项目）；学校看全部，学院需 `reports.view` 且固定本院。
- 电脑端：`Sessions.vue`「补测场次」开关与列表「补测」标签；`ImportResults.vue` 成绩类型（普通/补测）；`BatchManager.vue` 补测批次标签与不可撤回提示；新增「成绩覆盖记录」页（`RetestCoverage.vue`）支持按日期/项目/关键词筛选查看前后值。
- 测试：`cloudfunctions/tests/retest.test.cjs`（5 个 PGlite 集成用例覆盖场次标记、资格五态、预约校验/共存/不限次数/名额/改约、导入覆盖与覆盖记录/学院范围）、`tests/retest-entry.cjs`（确认页提交 `retestReportId` 与详情页补测标识）；OpenAPI 已同步。
- 迁移 `0027_retest.sql` 先于函数发布；本次未部署云端。

### 补考前端准备（PR #71 遗留，已包含在 #76）

- 已补的前端项（PR #71 遗留）：
  - 消息里 `destination.action='rebook'` 的「重新预约」同时清 `bookingToChange` 与 `retestReportId`；预约详情底部 `nextStep`（取消后的「重新预约」/「查看体测成绩」）清 `retestReportId`，重新预约同时清 `bookingToChange`，避免误入补测/改约模式。
  - 成绩页/详情页的补考卡片 `aria-role` 与 `hover-class` 仅在 `retestEntry.url` 存在时给出（`ineligible`/`no_session` 等不可点说明不再挂按钮语义）；`hover-class` 仅在可点击时生效。
  - `getRetestEntry` 对不认识的 `status` 按隐藏兜底（不显示空白/不可点的卡片），旧字段缺失与 `closed` 行为不变。
  - 本地演示状态机从 `cloudfunctions/tests/support/web-server.cjs` 抽到 `cloudfunctions/tests/support/local-retest.cjs`（只在 `SPORTS_LOCAL_DEV=1` 启用），新增 `cloudfunctions/tests/local-retest-preview.test.cjs` 覆盖选择→预约→待补测→取消回可预约、退出补测/普通预约/多令牌隔离、单态与 rotate 五态、reset 与 `enabled=false`。
- 口径确认与实现细节见 [retest.md](retest.md)。
