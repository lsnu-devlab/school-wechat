# 本地开发与账号

当前小程序配置默认连接 CloudBase。要在微信开发者工具的桌面模拟器中联调本地后端，先将 `miniprogram/config/backend.ts` 中的 `useLocalInDevtools` 设为 `true`，再启动本地服务并重新编译小程序。桌面开发版会连接 `http://127.0.0.1:5200`，使用本地 PGlite PostgreSQL 引擎及测试数据。

## 启动

在项目根目录执行：

```powershell
npm run dev:local
```

脚本先编译后端，再启动回环地址服务，并在忽略的 project.private.config.json 中设置 urlCheck=false，供开发者工具访问本机 HTTP。重新编译小程序后使用下列本地账号。本地与云端 Token、代入状态和待确认操作请求号各自保存。已启用本地模式的客户端在服务断开时会提示启动命令。

## 账号

以下账号密码仅用于本机夹具，不代表线上账号。密码统一为 `123456`。

| 账号 | 入口 | 用途 |
| --- | --- | --- |
| student | 学生 | 有示例预约和已发布成绩的学生 |
| teacher | 教师 | 现场工作台、预约名单与签到 |
| admin | 教师或本地 Web | 学校管理员 |
| super | 标题“校园体测”连续点击三次 | 超管，选择学生或教师视图 |

其他学生账号使用夹具中的学号，例如 `2026001002`，密码同为 `123456`。首个学生使用 student 账号。角色权限仍在本地后端检查，不接受任意字符串充当所有角色。不是在云端创建这些账号，也不会把开发者微信关联到本地学生。

初始数据来自 tests/fixtures。本地 SQL 在内存中，服务重启会恢复夹具，账号新增、成绩修订、预约等本机操作不会同步云端。登录限次逻辑照常运行，若本地输错三次可重启本地服务恢复。

2026-12-01 S07 联调：当前 Web `http://127.0.0.1:5173` 与开发者工具统一连接 `5200`，可以跨端验证通知。Web 的忽略文件 `.env.development.local` 保存此本地配置。学校可用 `admin / 123456` 或原 `admin-test / private-test-password`；当前内存中恢复了 `college-test / College-test-123!`，所属人工智能与机器人学院，支持学院收件箱。已通过正式接口在本机写入两条学生通知和一条学院通知，学生登录 `student / 123456` 即可查看；这些后加账号和通知在后端重启后需要重新创建。刷新 Web 后需重新登录。

## 环境边界

### Web 出现“未知管理操作”时

先检查浏览器请求实际连接的端口。早期 Web 页面服务使用 5190，`dev:local` 默认使用 5200，两者是独立进程和内存数据；重启其中一个不会更新另一个。源码已经存在某接口而运行服务返回“未知管理操作”时，应核对该端口是否仍运行旧后端。后端重新编译后还须重启相应 Node 进程，仅刷新页面或重启 Vite 不会更新已加载的后端模块。

2026-12-01 已修复本地测试服务的迁移遗漏：浏览器回归与本地开发统一加载完整迁移链，免测表不再仅在 `SPORTS_LOCAL_DEV=1` 时创建。Web 的 5190 旧进程已更新并核验 `getExemptionPage` 返回成功空列表。内存数据服务重启后需要重新登录；空申请列表是正常状态，不表示请求失败。

- miniprogram/config/backend.ts 的 useLocalInDevtools=true 仅在 platform=devtools 且 envVersion=develop 时启用；体验版、正式版及真机继续走原 CloudBase 路径。
- 如需在开发者工具联调云端，将 useLocalInDevtools 改为 false 后重新编译。不要把本地账号当作线上账号。
- 五组业务接口统一走同一传输层；本地启动不初始化 wx.cloud。不开放本地服务到局域网，不开启数据库公网访问。
- 本地暂不支持免测附件上传，会明确报错并阻止调用云存储。可查看申请页、列表、轮次和已有信息；附件功能仍需单独联调。
- 本地 Web 可在 PowerShell 中设置 `$env:VITE_CLOUD_FUNCTION_BASE_URL='http://127.0.0.1:5200'`，随后运行 `npm --prefix admin-web run dev`，默认来源 http://127.0.0.1:5173 已纳入本地 CORS。不要执行生产构建或静态托管部署来切换本地开发。
- 本次没有部署云函数、执行云端 SQL 或修改线上账号。

## 验证与当前运行

2026-12-01 已在 Windows 本机后台启动，日志位于忽略目录 .local-tools/local-dev.stdout.log、local-dev.stderr.log，启动器 PID 记录于 local-dev.pid。以后重新开机执行上述启动命令即可。命令行前台启动时可用 Ctrl+C 结束。

`node scripts/verify-local-dev.cjs` 在验证进程内启用本地模式，通过正式小程序 Service 验证学生登录、分页预约、成绩、教师签到工作台和角色隔离。可直接用此命令验证本地服务，微信开发者工具的环境选择由小程序配置决定。

## 补考资格本地预览（#53）

本地演示补考界面时，`miniprogram/config/backend.ts` 的 `useLocalInDevtools=true` 仅用于开发者工具。后端编译产物存在后，可在 `cloudfunctions` 目录显式启动：

```powershell
$env:SPORTS_LOCAL_DEV='1'
$env:TEST_SQL_PORT='5200'
$env:SPORTS_RETEST_STATE='eligible'
node tests/support/web-server.cjs
```

`SPORTS_RETEST_STATE` 可取 `eligible`、`pending`、`ineligible`、`no_session`、`closed` 或 `rotate`，修改后需重启本地服务；每次重启会清空内存预约和演示状态，需要重新登录。需同时设置 `SPORTS_LOCAL_DEV=1` 和有效的 `SPORTS_RETEST_STATE` 才会注入演示数据：预约成功后会按后端契约把对应报告切成 `pending`、`attemptsUsed=1` 并返回真实 `pendingBookingId`；退出补测或打开普通场次不会清掉已预约结果。正式云环境和云端构建不加载该包装。详细契约见 `docs/backend-contracts.md`。

状态机实现在 `cloudfunctions/tests/support/local-retest.cjs`（`createLocalRetestPreview({enabled, forcedState})`，`web-server.cjs` 在显式指定有效预览状态时才启用），纯逻辑回归在 `cloudfunctions/tests/local-retest-preview.test.cjs`（可预约→选补测场次→预约成功转待补测→取消回到可预约；普通预约/退出补测/其他令牌互不影响；单态与 rotate 五态；`enabled=false` 不装饰）。正式云函数与正式页面不引用该模块。

提交前把 `useLocalInDevtools` 改回 `false`，不要把 `project.config.json`、`project.private.config.json` 与仅本地演示脚本混入 #53 的正式提交。

## 正式补考后端（#76）上线后

`SPORTS_LOCAL_DEV=1` 的演示包装（`local-retest.cjs`）只用于没有真实后端时演示界面。正式后端已实现补考全链路（见 [retest.md](retest.md)）：`FitnessReport.retest` 由云函数实时下发真实资格；本地演示模式仍会用演示数据覆盖 `retest` 字段，仅限开发预览。使用 `npm run dev:local` 联调真实补测资格时请保持 `SPORTS_RETEST_STATE` 未设置，在电脑端把场次勾选为「补测场次」并按项目设置名额，补测成绩从「成绩导入 → 成绩类型：补测成绩」录入并发布。
