# 补考全链路（#76）

> 状态：**已确认口径并落地后端、电脑端与小程序**。依赖 #74 按项目预约（`session_items` / `booking_items` / `session_item_attendance`）与 #75 运营统计。迁移 `0027_retest.sql` 先于函数发布；本次只做本地改动与验证，未部署云端。

## 1. 已确认规则（学院 2026-12-24 口径 + 业务确认）

1. **资格不按成绩卡**：所有人都有补考机会（不分分数、不再要求「单项<60」）。`ineligible` 只用于确实无法参加补考的情形：整份免测成绩、历史成绩未关联轮次。
2. **补考只在专门的补测时段开放**：补测场次由电脑端场次表单的「补测场次」开关确定（`sessions.is_retest`）；其他时间段 / 普通场次不出现补考选项，也不能把补测报告带进普通场次预约。`getSlotBrowser({retestReportId})` 只返回补测场次；不传 `retestReportId` 只返回普通场次。
3. **可报项目**：补测场次里开启的、本人性别适用的全部项目（不限于已有成绩的项目），按 #74 的 `session_items` 逐项占名额。
4. **不限次数**：同一轮次、同一项目可多次预约不同补测场次；不返回 `attemptsUsed/attemptsLimit`（前端自动隐藏次数）。仅保留「同一时段唯一」：同一补测场次由 `bookings_active_student_session_uq` 保证，不同补测场次但时间区间重叠也会被拒绝（与普通预约同一口径，但补测只与补测互相判重，不被普通预约挡）；补测选项目页不按普通预约已约项目置灰。
5. **轮次归属**：补测场次挂**原成绩所在轮次**（`round_id`）；补测预约必须指向本人已发布原成绩，且该报告 `round_id` 与场次一致。
6. **与原预约共存**：补测预约与原普通预约可共存（同轮同项目也可各有一条）；普通预约的「同轮同项目唯一 / 旧整场唯一」只统计普通预约（`retest_report_id IS NULL`），不被补测预约挡住。补测预约占补测场次的项目名额，可取消（释放名额）；**补测预约不支持改约**（取消后重约），普通预约也不能改到补测场次。
7. **成绩覆盖**：补测成绩沿用成绩导入（`previewImport` / `confirmImport` 的 `kind:'retest'`）录入；**发布时**逐项覆盖同一学生同轮次最近一份已发布原成绩，按评分标准重新计总分/等级；发布后原成绩即新值，统计、学院报表、学生成绩列表/详情都读同一份权威报告。补测批次本身不生成独立成绩（发布后删除临时报告），不进入成绩列表/统计。补测导入仅填写实测项目，未填写项目保留原值和人工核分。
8. **自动写修订历史**：每次覆盖写一条 `report_revisions`：`source='retest'`、`reason='补测覆盖（<补测批次名>）'`、`actor_id=发布人`、`occurred_at=发布时间`、`before_report` / `after_report` 全量快照（含每项值/分/状态与总分等级）。`getReportRevisions` 返回 `source:'retest'`；学院/学校可在「成绩覆盖记录」分页查询前后值、操作人、时间、原因。
9. **不可撤回**：补测批次发布后不可撤回（`setPublished(...false)` 返回 `CONFLICT`）；更正走既有成绩修订（`reviseReport`）或重新导入补测并发布（再写一条覆盖修订）。

## 2. 数据模型（迁移 `database/migrations/0027_retest.sql`）

- `fitness.sessions.is_retest boolean NOT NULL DEFAULT false`；索引 `sessions_retest_round_idx(round_id) WHERE is_retest`。
- `fitness.bookings.retest_report_id uuid REFERENCES fitness.fitness_reports(id)`；索引 `bookings_retest_report_idx`。
- `fitness.result_batches.kind` 的 CHECK 扩为 `('import','exempt','retest')`（原 CHECK 名 `result_batches_kind_check` 先 DROP 再 ADD）。
- `fitness.report_revisions.source text NOT NULL DEFAULT 'revise' CHECK (source IN ('revise','retest'))`；索引 `report_revisions_retest_idx (occurred_at DESC, id) WHERE source='retest'`。
- `schema_migrations` 记录 `0027_retest`。

既有数据默认 `is_retest=false`、`source='revise'`，行为不变（旧整场/普通项目场次/普通导入/人工修订保持原样）。

## 3. 接口与实现

### 3.1 资格五态（后端权威下发 `FitnessReport.retest`）

`cloudfunctions/backend/retest.ts` 的 `retestForReport` / `attachRetest`：按报告所在轮次（`result_batches.round_id`）实时算，不新增大表。

| status | 条件 | `reasonText` 示例 | 前端 |
| --- | --- | --- | --- |
| `pending` | 本轮补测场次存在尚未结束的有效补测预约（`reserved`/`checked_in`），直到该场次 `end_at` | 已预约补测，请按预约时间到场（带 `pendingBookingId`） | 可查看已有预约，也可浏览同轮其他补测场次 |
| `eligible` | 本轮有该学生可见的补测场次且当前可约（`state='open'`、已到开放时间、名额/补位剩>0） | 本次体测可申请补测，请在补测时段内预约 | 显示可预约入口 |
| `no_session` | 本轮补测场次尚不可约（未到开放时间、已满、暂停或未安排） | 补测场次暂无可预约名额…/本轮暂未安排补测场次 | 说明卡片（不可点） |
| `closed` | 本轮补测场次已全部结束 | 本轮补测已结束 | 隐藏入口 |
| `ineligible` | `source='exempt'`（免测）或报告未关联轮次（历史批次） | 免测成绩不参加补考 / 该成绩未关联体测轮次… | 说明卡片（不可点） |

- 可见补测场次沿用 `sessionEligibility`（学院/年级/校区）与 `booking_projects.sex` 过滤；名额口径与 `getSlotBrowser` 一致（`remaining`/`backfill_remaining`）。
- 下发点：`fitness/getReport`、`fitness/getReports`、`fitness/getReportPage`（列表摘要也带 `retest`，前端选中后 `getReport` 详情同样带）。
- 不返回次数；未传/旧数据无 `retest` 时前端按隐藏处理。

### 3.2 小程序预约链路（`miniprogram/pages/booking-projects/booking-projects.ts` → `booking-confirm.ts`）

- 仍由成绩页补考入口写 `globalData.retestReportId` → 场次页透传 `retestReportId` → 点补测场次进二级选项目页（URL 带 `&retest=1&reportId=…`）→ 选项目后去确认页；确认页提示「当前为补测预约」。
- 「查看其他补测场次」沿用当前成绩进入场次页。已有有效预约的场次显示「查看预约」，其他补测场次可进入二级选项目页；补测不按普通预约已约项目置灰，但补测预约之间仍按同一时段（含时间重叠）唯一。
- 确认页 `submit()`：仅当**补测语境且非改约**（`!bookingId && retest && retestReportId`）时在 `createBooking` 入参带 `retestReportId`；普通预约与改约不带。成功后清 `globalData.retestReportId`；取消/重新预约/改约等上下文清理沿用前置提交。
- 补测预约详情（预约详情页 `booking.retest===true`）显示「补测预约」说明卡片；`actions.reschedule=false`（不提供改约按钮）。
- 补测预约与原预约一样占用项目名额、可签到；`booking.retest` 由 `booking()` 映射（`retest_report_id IS NOT NULL`）。

### 3.3 场次标记（`admin/saveSession`、`AdminSession`）

- `SessionInput.isRetest?: boolean`；`saveSession` 校验 boolean，`isRetest:true` 必须 `projectMode`（有 `items`），否则 `INVALID_ARGUMENT`。
- 已有预约的场次不能更改 `isRetest` 标记（`CONFLICT`：已有预约的场次不能更改补测标记，请新建场次）。
- `AdminSession.isRetest`、`TestSlot.isRetest`、`Booking.retest` 由列表/详情/场次浏览下发。
- `appointment/getSlots`（兼容旧整场列表）排除补测场次；`appointment/getSlot`（按 id）不过滤（补测场次可正常查详情）。
- 名单/签到/项目名额统计照常把补测场次当作真实场次统计（占用、签到、项目名额/签到率）；不另做「补测人数」报表。

### 3.4 补测预约校验（`cloudfunctions/core/appointment.ts`）

- `createBooking` 新增可选 `retestReportId`（`core/validation.ts` 白名单 identifier 校验，已进幂等 fingerprint）。
- 补测场次（`isRetest`）：
  - 必须带 `retestReportId`，否则 `INVALID_ARGUMENT`「补考仅限补测场次，请从成绩页的补考入口预约」；
  - `getRetestReport(actor.studentId, reportId)` 校验归属、已发布、`kind<>'retest'`；不存在 → `INVALID_ARGUMENT`（原成绩不存在或尚未发布）；`source='exempt'` → `EXEMPT_STATE_CONFLICT`；`report.roundId !== target.roundId` → `SESSION_UNAVAILABLE`；
  - 必须为项目模式场次；项目须在 `session_items` 开放、性别适用；不检查「本轮已预约同项目」（与原预约可共存，仅受同场次唯一约束 → `DUPLICATE_BOOKING`）；项目名额沿用 `projectAvailable`（满 → `ITEM_FULL`，整单失败）；
  - 写入 `bookings.retest_report_id`。
- 普通场次带 `retestReportId` → `INVALID_ARGUMENT`「该场次不是补测场次，不能按补考预约」；普通场次的同轮同项目/旧整场互斥改为只看普通预约（`!retestReportId`）。
- `rescheduleBooking`：对补测预约（`booking.retestReportId`）→ `BOOKING_STATE_CONFLICT`「补测预约不支持改约，请取消后重新预约」；目标是补测场次 → `SESSION_UNAVAILABLE`「补测场次仅从成绩页补考入口预约」。
- 取消、签到、爽约、超时释放、名额补位沿用既有逻辑；取消补测预约释放名额。

### 3.5 补测成绩导入与覆盖

- `admin/previewImport(csv, metadata)`：`metadata.kind` 可选 `'import'|'retest'`（默认 `import`）。`retest` 时逐行额外校验「该轮次有已发布原成绩（`kind<>'retest'`）」，否则该行报错「该轮次没有已发布原成绩，不能导入补测成绩」。
- `admin/confirmImport(token)`：按 `metadata.kind` 写 `result_batches.kind`。
- `admin/setPublished(id, true, version)`：`kind='retest'` 时调用 `cloudfunctions/backend/revisions.ts` 的 `coverWithRetest`：
  1. 取该批次所有补测报告，逐人找同一学生、同一轮次、已发布、`kind<>'retest'` 的最近原成绩（按批次 `test_date DESC, updated_at DESC, id DESC`）；找不到或原成绩为免测 → `CONFLICT`（整批事务回滚）。
  2. 用补测报告各项目的 `measured_value/status` 覆盖原报告 `report_items`，被覆盖项采用本次补测核分或按新测量值评分；`evaluateReport` 重新计各项分与总分/等级；`fitness_reports.version+1, updated_at=clock_timestamp()`。
  3. 写 `report_revisions(source='retest', reason='补测覆盖（批次名）', actor_id=发布人, occurred_at=now(), before/after 全量 FitnessReport)`。
  4. 删除补测批次的临时 `report_items`/`fitness_reports`（原始补测数据保留在 `after_report`），草稿修订历史保留在原报告下并标注来源，原报告成为唯一的正式成绩。
  5. 写 `admin_events('publish_retest')`；原批次增加版本并生成归档快照，旧快照继续保留。补测批次不生成独立归档，不重复发送发布通知或健康预警。
- 补测批次发布后不可撤回；未发布前原成绩不变。
- 幂等/并发：发布在事务 + 乐观版本下进行；覆盖记录与修订在同一事务内写入，条数一致。

### 3.6 成绩覆盖记录（电脑端）

- `admin/getRetestCoveragePage({page,pageSize,date?,project?,search?,college?})` → `RetestCoveragePage`（见 `shared/administration.ts`）：
  - `items[]`：`id/reportId/occurredAt/actor/reason/batchName(被覆盖原成绩批次)/student{id,name,studentNo,college,className}/date(覆盖日期,上海)/testDate/totalBefore/totalAfter/gradeBefore/gradeAfter/changed[{code,name,beforeValue,afterValue,beforeScore,afterScore,beforeStatus,afterStatus}]`；
  - `filters.dates` 为实际覆盖日期（降序）、`filters.projects` 为实际发生变化的项目（按项目目录顺序）；`total` 为同筛选全量条数，分页 `LIMIT/OFFSET`；
  - 学院账号需 `reports.view`，固定本院且本校区学生范围；传其他 `college` → `FORBIDDEN`；无权限 → `FORBIDDEN`。学校管理员看全部。
- 电脑端新增页面「成绩覆盖记录」（`admin-web/src/views/RetestCoverage.vue`，菜单「成绩与统计」组，学校/有 `reports.view` 的学院可见）：关键词、覆盖日期、变更项目筛选；列覆盖时间/批次、学生、学院班级、变更项目前后值（含分数）、总分前后与等级、操作人、原因；服务端分页；选项来自 `filters`。
- `admin/getReportRevisions` 的修订记录对 `source='retest'` 也返回 `source`，与覆盖记录可相互对照。

### 3.7 电脑端其他改动

- **场次管理**（`Sessions.vue`）：表单新增「补测场次」开关（须同时开启按项目预约并填项目名额）；编辑回填；列表场次名称旁显示「补测」标签并提示「仅补测时段开放补考预约」；无项目时保存被前端拦截，后端同样校验。
- **成绩导入**（`ImportResults.vue`）：表单新增「成绩类型」开关（关闭为普通成绩，开启为补测成绩），随 `ImportMeta.kind` 提交；说明文案区分两种类型。
- **批次管理**（`BatchManager.vue`）：`kind='retest'` 显示「补测」标签；未发布批次可核验和发布，已发布补测批次隐藏撤回按钮，对话框说明发布后覆盖原成绩并自动写覆盖记录；已发布后 `recordCount` 显示已覆盖。
- 统计/学院报表/学生成绩明细：全部读 `fitness_reports`（原报告已更新为新值）与 `b.published AND b.kind<>'retest'` 的既有口径；补测批次没有独立报告，不会重复计入。

## 4. 测试

- `cloudfunctions/tests/retest.test.cjs`（PGlite 集成，5 个用例）：
  1. 场次补测标记保存/读取/列表可见；补测必须按项目；已有预约场次不能改标记（双向）。
  2. 资格五态：无场次 `no_session`（列表摘要/详情一致）→ 有场次 `eligible`（不按成绩卡，三人均 eligible）→ 预约 `pending`（含已签到）→ 场次结束 `closed`；免测/未挂轮次 `ineligible`；不下发次数。
  3. 普通/补测场次互斥（slotBrowser/getSlots）、原成绩归属/存在/未发布/跨轮次/性别/未开放项目拒绝、普通场次带 `retestReportId` 拒绝。
  4. 与原预约共存（同项目）、不限次数、项目名额 `ITEM_FULL` 整单失败、取消释放名额、补测不可改约、普通不能改到补测、requestId 重放幂等、并发抢补测名额只成功一人。
  5. 补测成绩导入 → 发布覆盖原成绩（值/总分/等级）、补测批次临时报告移除、修订历史 before/after/操作人/时间/原因/`source`、覆盖记录前后值/筛选/分页/条数=修订条数、学院范围与权限、不可撤回、无原成绩不能导入补测。
- 统计口径：用例 5 额外断言 `admin/getStatistics` 按覆盖后的原报告计 3 人（不因补测批次重复计入）。
- `admin-web/browser-tests/retest.spec.ts`（Playwright，2 个用例）：场次表单「补测场次」开关回填/保存/列表「补测」标签与无项目拦截；补测成绩发布后「成绩覆盖记录」页前后值、操作人、原因、项目筛选与空状态，批次管理的补测标签与不可撤回。
- `tests/retest-entry.cjs`（根目录）：补测确认页提交带 `retestReportId`（普通/改约不带）、成功后清上下文、预约详情页补测标识；原有五态翻译/上下文清理回归。
- `testing/openapi/build_spec.py` / `validate_spec.py`：同步 `isRetest`、`retestReportId`、`ImportMeta.kind`、`ResultBatch.kind`、`ReportRevision.source`、`FitnessReport.retest`（`RetestEligibility`）与 `admin/getRetestCoveragePage`。
- 全量回归：`cloudfunctions` `npm test` 135/135；根 `scripts/check.cjs`、`scripts/ci-extra-tests.cjs` 通过；`admin-web` `npm run check` / `npm run build` 通过；OpenAPI 15/15；`admin-web` 既有 `admin.spec.ts` 33 passed / 3 failed（3 个失败均为 Node 24 下 `exceljs` `module is not linked` 环境问题，与改动无关）；新增 `retest.spec.ts` 2 passed。

## 5. 迁移与发布顺序

1. 按迁移顺序执行至 `0028_attendance_corrections.sql`。该迁移恢复场次视图授权并修正项目预约的名额释放规则。
2. 发布云函数与小程序/管理端构建；补测场次需管理员在电脑端场次表单勾选「补测场次」并按项目设置名额。
3. 补测成绩通过「成绩导入 → 成绩类型：补测成绩」录入并发布；发布即覆盖并写覆盖记录。
4. 本次未部署、未 push、未创建 PR；与上游旧 PR #80/#81/#82/#84 不共用实现，如合并需按其分支重新对齐。

## 6. 已知边界

- 同一学生同一轮次只覆盖最近一份已发布原成绩；若同轮有多份普通成绩（历史异常），只覆盖最新一份。
- 补测批次线上导入日期不能晚于今天（沿用现有 `previewImport` 规则）；测试日期即录入日期。
- 免测申请流程、成绩修订既有逻辑未改；补测覆盖后仍可人工修订（`source='revise'`）。
- 本地 `SPORTS_LOCAL_DEV=1` 的演示状态机（`local-retest.cjs`）仅用于无真实后端时演示界面；正式后端已下发真实 `retest`，演示包装仅在本地开发时覆盖显示，不参与正式验收。
