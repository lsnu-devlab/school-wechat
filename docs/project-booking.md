# 按项目预约（#74）设计与接口说明

2026-12-23 学院确认口径：学生按**校区（隐式）+ 性别**预约体测项目。
苏稽校区按室内/室外分属两个场地并支持分组一键勾选；海棠校区所有项目都在北校区操场、不区分场地。
学生先进入项目，再选择该项目的日期和时段。每个项目在每个时段独立计算名额。接口继续兼容历史多项目预约单及其改约。

> 本次只改本地代码与迁移，**未部署云函数、未执行云迁移**。上线顺序见文末。

## 两级预约

新增迁移 `0029_booking_windows.sql` 后，Web 在「场次配置 → 管理一级场次」设置日期、起止时间、预约截止、校区和总名额。每个大场次可从「添加项目时段」录入多个单项目时间段。子时段与大场次同轮次、同校区，起止时间必须位于大场次内。

学生确认预约一级场次后占一个总名额，并直接进入二级项目列表，点进项目只显示该项目的时段。Web 可在同一一级场次下为同一项目添加多个时段，各时段单独配置起止时间和名额。预约页按日期和时段显示场次，已约场次可在原时段点「继续选项目」。「我的预约」也可继续选项目或取消场次。执行迁移 0030 后，一级场次具备独立入场码，预约详情可展示，教师在一级起止时间内扫码核验入场。项目预约继续使用各自的核验码。旧一级预约在首次查看时生成入场码，取消后立即失效，再预约生成新码。一级场次时间与已有一级预约重叠时，列表提示并打开原预约。已有有效项目预约时，先处理这些预约再取消一级。取消一级会释放总名额；免测通过会同步释放一级名额。学生端普通新预约统一从一级场次进入。已有整场及独立项目预约可在「我的预约」查看、取消或按原规则改约，补测从成绩页进入。旧场次如需继续对学生开放新预约，请在 Web 配置对应的一级场次和项目子时段。

## 1. 项目目录

定义在 `shared/booking-projects.ts`（迁移 `0025_project_booking.sql` 同步建表并写入同一份目录），与成绩评分项 `scoreItems` **不是同一份字典**：

| 顺序 | code | 名称 | 性别 | 苏稽校区场地 | 成绩码 |
| --- | --- | --- | --- | --- | --- |
| 1 | height | 身高 | 全部 | 室内 · 文体中心一楼 | height |
| 2 | weight | 体重 | 全部 | 室内 · 文体中心一楼 | weight |
| 3 | vital | 肺活量 | 全部 | 室内 · 文体中心一楼 | vital |
| 4 | jump | 立定跳远 | 全部 | 室内 · 文体中心一楼 | jump |
| 5 | reach | 坐位体前屈 | 全部 | 室内 · 文体中心一楼 | reach |
| 6 | situp | 仰卧起坐 | 女 | 室内 · 文体中心一楼 | situp |
| 7 | pullup | 引体向上 | 男 | 室外 · 田径场 | pullup |
| 8 | sprint | 50米跑 | 全部 | 室外 · 田径场 | sprint |
| 9 | run800 | 800米跑 | 女 | 室外 · 田径场 | run800 |
| 10 | run1000 | 1000米跑 | 男 | 室外 · 田径场 | run1000 |

- 男：身高、体重、肺活量、立定跳远、坐位体前屈（室内 5 项）＋ 引体向上、50米跑、1000米跑（室外 3 项）。
- 女：身高、体重、肺活量、立定跳远、坐位体前屈、仰卧起坐（室内 6 项）＋ 50米跑、800米跑（室外 2 项）。
- 海棠校区：以上项目全部在北校区操场，不区分室内外场地。
- 场地计算：`bookingProjectVenue(campus, category, 场次地点)`；苏稽 indoor → 文体中心一楼，outdoor → 田径场；海棠 → 北校区操场。未设校区的旧场次回退到场次自身地点。
- 学生性别取 `fitness.students.sex`；缺失时项目场次不能提交（返回 `INVALID_ARGUMENT`）。

## 2. 数据模型（迁移 `0025_project_booking.sql`）

- `fitness.booking_projects(code, name, sex, category, score_code, sort_order)`：项目目录（10 行，迁移内写入）。
- `fitness.session_items(session_id, item_code, capacity)`：场次项目名额；**某场次有行即按项目预约，没有行即旧整场场次**。
- `fitness.booking_items(booking_id, item_code)`：预约单的项目明细，主键 `(booking_id, item_code)`。
- 唯一约束调整：删除 `bookings_active_student_round_uq`，新增
  `bookings_active_student_session_uq (student_id, round_id, session_id) WHERE status IN ('reserved','checked_in')`。
  - 同一学生同一轮次可有多条有效预约（不同场次、不同项目）；同一时段只允许一条。
  - **同一轮次同一项目**只允许一条有效预约。核心事务持有学生行锁，并检查各轮次尚有效的预约时间。使用半开区间判断重叠，因此结束时间与下一场开始时间相同可以预约。
- 新视图：
  - `fitness.session_item_attendance`：按（场次, 项目）统计 `occupied_count / checked_in_count / remaining / backfill_remaining`，口径与整场视图一致（取消/超时/补位后有效占用）。
  - `fitness.session_attendance`：项目场次取各项目之和，旧场次沿用原整场口径；`capacity` 对项目场次等于各项目容量之和。
- 新表均启用 RLS：`fitness_runtime` 获得 `booking_projects` 只读、`session_items` / `booking_items` 读写权限，`anon` / `authenticated` 无权限。

## 3. 预约规则

### 3.1 学生提交（`appointment/createBooking`）

入参：`{ slotId, requestId, itemCodes?: string[] }`（`itemCodes` 长度 1—10、不重复）。

- **项目场次**：必须传 `itemCodes`；否则 `INVALID_ARGUMENT`。
  - 校验：目录存在、面向本性别、本场次已配置该项目（否则 `INVALID_ARGUMENT`）；`assertEligible` 继续校验学院/年级/校区（跨校区 `FORBIDDEN`）。
  - 同一时段已有有效预约 → `DUPLICATE_BOOKING`；本轮已预约其中任一项目 → `DUPLICATE_BOOKING`（消息带项目名）。
  - 逐项目校验名额：常规截止前 `remaining`，截止后按补位 `backfill_remaining`。
  - **任一项目满额 → 整个事务失败**：`error.code = 'ITEM_FULL'`，`error.details = { itemCodes, itemNames }`，`message` 含项目名与「请预约下一场」；不写入任何预约或项目明细。
  - 全部通过后：同一事务插入 `bookings` 一行 + `booking_items` 多行 + 事件 + 幂等结果；名额在 `lockSessions` 串行化后复核，并发抢最后一个名额只成功一个。
  - 本轮存在有效旧整场预约时不能再约项目场次（`DUPLICATE_BOOKING`）。
- **旧整场场次**：不传 `itemCodes` 时完全保持原行为（每轮一条有效预约、整场容量、补位）；传了 `itemCodes` 则 `INVALID_ARGUMENT`。

### 3.2 取消 / 超时 / 放弃 / 停办 / 免测

- 取消、超时、放弃、管理员取消、场次停办、免测认定均按**整单**处理；占用与包位由 `booking_items` 关联 `booking_lifecycle` 实时计算，整单取消后全部项目名额立即释放。
- 取消次数仍按学生每轮统计（`cancel_reason='student'` 的预约条数），与项目多少无关。
- 超时取消（`booking_lifecycle`）与补位口径在项目视图逐项复用：`backfill_remaining` 为该项目的释放数减已用补位数。
- 免测认定（整轮）取消该轮全部有效预约，释放其全部项目名额；无需额外逻辑。

### 3.3 改约（`appointment/rescheduleBooking`）

- 整单改约，**项目集合固定不变**，目标场次必须开放全部原项目且每个项目都有名额（常规 `remaining` / 截止后 `backfill_remaining`）。
- 目标场次是旧整场、未开放某项目、某项目满额、同轮其他有效预约占用同一时段 → 分别返回 `SESSION_UNAVAILABLE` / `DUPLICATE_BOOKING` / `ITEM_FULL` 等错误，**原预约保持不变**。
- 改约成功才更新 `session_id` 并重签凭证；原场次的项目名额随即释放。

## 4. 接口变化

| 接口 | 变化 |
| --- | --- |
| `appointment/getSlot`、`getSlots`、`getSlotBrowser` | 项目场次的 `items[]` 返回**本人性别**可见项目：`code,name,category,venue,capacity,remaining`；`remaining` 为本人可见项目合计（截止后为补位余量合计）；旧整场仍无 `items` 字段。`getSlotBrowser.items[].activeBookingId`：项目场次仅当本时段已有有效预约时返回；旧整场沿用原同轮规则。日历摘要按本人性别可见项目计算。 |
| `appointment/createBooking` | 新增 `itemCodes`；新错误码 `ITEM_FULL`（`details.itemCodes/itemNames`）；`IDEMPOTENCY_CONFLICT` 指纹包含 `itemCodes`。 |
| `appointment/getBooking`、`getBookings`、`getBookingPage` | `Booking.items[]`：`{code,name,category?,venue}`；旧整场无此字段。 |
| `admin/getSession`、`getSessions`、`getSessionPage`、`saveSession` | `AdminSession.items[]`：`{code,name,category,venue,capacity,occupied,remaining}`；`saveSession` 入参新增 `items: [{itemCode, capacity}]`。 |
| `admin/saveSession` | 有 `items` → 项目场次，`capacity` 由服务端按各项目之和写回（入参 `capacity` 被忽略）；`items` 为空/不传 → 旧整场，`capacity` 必须 1—1000。 |
| `admin/getBookingPage`、`admin/getBookings`、`checkin/findCredential`、`checkin/changeBooking` | 返回的 `AdminBooking.items[]` 带项目与场地。 |
| 学校消息（预约成功/改约/取消等 `booking-event` 通知） | 消息正文追加「预约项目：肺活量（文体中心一楼）、50米跑（田径场）。」 |

> 完整 schema 见 `testing/openapi/openapi.json`（由 `build_spec.py` 生成）与 `docs/backend-contracts.md`。

## 5. 电脑端场次配置（`admin-web/src/views/Sessions.vue`）

- 场次表单新增「按项目预约」开关。关闭时与旧版一致：只填整场「预约容量」，保存后 `items` 传空数组。
- 开启后按所选校区展示项目：
  - 苏稽校区：室内项目 · 文体中心一楼 / 室外项目 · 田径场 两组，共 10 项；
  - 海棠校区：全部项目 · 北校区操场 一组。
- 每项可填 1—1000 名额，留空表示本场次不开放该项目；总容量自动求和，合计不超过 1000。
- 编辑已有项目场次：显示每个项目已占用人数；名额不能低于已占用、不能取消有占用的项目（后端返回 `CONFLICT` 并在表单显示）；保存后重新打开数值一致。
- 已有整场预约的旧场次不能改为按项目预约，已有项目预约的场次不能改回整场（`CONFLICT`，会提示新建场次）。
- 列表「预约 / 容量」列在项目场次下显示「N 个项目」，旧场次显示「整场」。
- 选校区自动带出场地改为 `campusVenue(campus)`：苏稽「文体中心一楼 / 田径场」、海棠「北校区操场」。

## 6. 小程序交互

### 6.1 项目入口与时段页

- 「体测预约」请求整场时段和项目目录。学生点进单个项目后，独立按日期、上午/下午和分页查询该项目的测试时段及名额。
- 管理员使用既有场次配置设置时间和项目名额。一个项目有多个测试时间时，在对应时段分别配置该项目。
- 已经预约同轮同项目或有时段冲突时，显示原因，点击入口弹出拦截提示，确认后可查看原预约。提交阶段若检测到冲突，也会弹出同样的提示。其他不重叠时段可直接预约其项目。
- 历史整场和多项目预约保留原凭证、名单及取消方式；改约时仍固定原项目，目标时段同时满足各项目名额和时间约束。
- 补测入口沿用项目时间页，只查询对应报告所在轮次的补测时段。存在有效目标项目补测预约时，须先取消该单。

### 6.2 确认页 `pages/booking-confirm`

- 展示所选项目名称与各自场地；改约时展示原预约项目。
- 提交新预约带 `itemCodes`；改约沿用原项目（不带 `itemCodes`）。
- 后端 `ITEM_FULL` → 弹窗「以下项目名额已满：肺活量、50米跑。请预约下一场。」（`error.details.itemNames`），不产生部分预约；可返回选场次重选。

### 6.3 详情 / 列表 / 消息

- 预约详情、预约凭证下方展示「预约项目」卡片（项目 + 场地）；我的预约卡片展示「预约项目：肺活量（文体中心一楼）、50米跑（田径场）」。
- 学校消息正文带预约项目与场地（见上）。
- 旧整场预约没有 `items`，展示与改版前一致。

## 7. 迁移与兼容

> 合并最新 `origin/develop`（已含 PR #80 `fix/issue-75-booking-list`、#81 `fix/issue-75-project-usage-stats`、#82 `fix/issue-72-campus-cancel`、#83 `feat/issue-78-miniprogram-typography`、#84 `feat/issue-73-campus-venues`）后：上游 `0023_booking_item_project.sql`、`0024_campus_venues.sql` 保留并先执行（`0023` 给 `bookings` 增加可空占位列 `item_code`、CHECK 仅 8 个计分项并重建 `booking_lifecycle` / `session_attendance` 视图；`0024` 只修旧整场地点文本，不改预约数据）；本分支 #74 迁移顺延为 `0025_project_booking.sql`、#75 为 `0026_checkin_exceptions.sql`、#76 为 `0027_retest.sql`。`0025_project_booking.sql` 把 `bookings_item_code_check` 放宽到 10 个预约项目（含身高、体重），新增 `booking_projects` / `session_items` / `booking_items` / `session_item_attendance` 并基于 `booking_items` 重建 `session_attendance`；`bookings.item_code` 仅作旧占位数据兼容保留，新预约只写 `booking_items`。`0025_project_booking.sql` 把 `bookings_item_code_check` 放宽到 10 个预约项目（含身高、体重），新增 `booking_projects` / `session_items` / `booking_items` / `session_item_attendance` 并基于 `booking_items` 重建 `session_attendance`；`bookings.item_code` 仅作旧占位数据兼容保留，新预约只写 `booking_items`。
>
> 兼容回退：`admin/getBookingPage` 的项目筛选同时匹配 `booking_items` 与旧 `b.item_code`（`whole` 只匹配两者都为空的旧整场预约）；`adminBooking` 对单项/旧占位记录同时返回兼容字段 `itemCode/itemName`（多项目预约以 `items` 为准）；电脑端预约查询在 `items` 为空但有 `itemCode` 时按项目名展示/导出，学院账号隐藏「预约码」列与导出列。学校账号 `getBookingPage` 支持按 `campus` 筛选（严格匹配场次校区）；学院账号固定本院+本院校区，旧场次无校区时按学生校区限制；签到员按绑定校区并兼容旧空校区场次。

1. 先依次执行 `database/migrations/0023_booking_item_project.sql`、`0024_campus_venues.sql`（若目标库尚无这些版本，来自 origin/develop），再执行 `database/migrations/0025_project_booking.sql`（新增表/视图、替换唯一索引、放宽旧占位列 CHECK；不修改历史预约与场次数据）。
2. 再发布 `admin` / `appointment` / `checkin`（后端 `dist` 编译产物）。迁移必须先于函数：新函数依赖 `booking_projects`、`session_items`、`booking_items` 与两个视图。
3. 再发布电脑端与小程序。
4. 回滚：旧版函数只读取 `bookings` 旧列，**不读新表也可运行**；但旧函数会按 `bookings_active_student_round_uq` 约束名/语义工作，故回滚代码前应确认已把唯一索引换回 `bookings_active_student_round_uq`（迁移需配套回滚 SQL；当前未提供自动 down 迁移）。
5. 兼容：旧整场场次、旧整场预约、旧客户端（不传 `itemCodes`）在旧整场场次上行为不变；项目场次需要新版客户端。
6. **本次未部署、未迁移云端**。

## 8. 测试

- `cloudfunctions/tests/project-booking.test.cjs`（PGlite + 真实迁移 + 后端网关）：
  - 项目目录按性别/校区返回与场地；苏稽 5+3 / 6+2，海棠全部北校区操场；跨校区场次不可见；
  - 多项目一单占各自名额、取消按项目释放、详情/列表/消息带项目与场地；
  - 任一项目满额整单失败（`ITEM_FULL` details），不产生部分预约，改选单项成功；
  - 同轮不同场次可约不同项目；同项目、同时段重复被拒；幂等重放与改内容冲突；
  - 异性/未知/未开放项目与跨校区场次被拒；
  - 旧整场兼容（无 items、每轮唯一、与项目预约互不混用）；
  - 管理员保存项目名额（总容量求和、占用校验、旧场次保护）；
  - 改约失败保留原预约、改约成功释放原场次名额；
  - 8 个学生并发抢最后 1 个项目名额只成功 1 次（与多项目整单原子）；
  - 超时未签到后项目名额转入补位。
- `tests/project-booking-pages.cjs`：小程序场次页分组/全选/单项/多选、确认页 items 提交与 `ITEM_FULL` 弹窗、详情与列表项目展示。
- 既有测试：`npm test`（cloudfunctions）111 通过 / 1 个既有时区相关失败（`miniprogram-sql-flow`，改动前基线同样失败）；前端 `node scripts/check.cjs` 全绿；`admin-web npm run check` 通过。

一级与项目预约共用预约详情页，展示预约编号、身份和凭证状态。一级仅在起止时间内显示可核验的二维码。一级可原子改约同轮次同校区场次，失败保留原预约；已有项目预约时先处理项目预约，已入场后禁止取消和改约。
