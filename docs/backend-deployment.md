# CloudBase 后端接入与运行

> 2026-11-30 本地新增 `0008_college_rbac` 迁移、学院数据范围及学校授权接口；发布顺序和权限契约见 [学校与学院权限隔离](rbac-school-college.md)。本次未对真实环境执行迁移或部署。

更新：2026-11-26。本轮只修改本地代码、执行本地 PGlite 测试与构建；未部署、迁移或初始化云端资源。

## 已确定采用方案 B

2026-11-27 决策：CloudBase 标准规格 PostgreSQL（DEDICATED，1 Core / 2 GiB / 20 GB）+ Node.js pg.Pool。不实施共享实例 RPC 改造，保留现有业务逻辑、参数化 SQL、同连接事务、幂等、权限及版本化迁移。

本次只读复查仍为 SHARED、云函数0个；目标配置不表示云端已升级。升级由用户在控制台操作。其余云端写入必须逐阶段确认。具体顺序、网络/连接预算和监控见 [方案 B 发布执行说明](plan-b-deployment.md)。

本地配置模板默认 DEDICATED，实际升级完成前不得运行迁移或部署。连接配置明确拒绝 SHARED、无效连接池、公网 IP 及云端关闭 TLS 校验。域名是否只解析到内网须从目标 VPC 验证。不得通过修改标志绕过云端形态核验。

## 本地验证

三个工程分开安装依赖。cloudfunctions 运行 npm test、npm run build；admin-web 运行 npm run build、npm test。浏览器可指定 PLAYWRIGHT_CHROMIUM_EXECUTABLE。根目录检查可执行：

```powershell
npm run check -- E:/Github/school_pro/wechat_pro/admin-web/node_modules/typescript/lib/typescript.js
```

测试使用独立 PGlite 和认证替身，不读取 DATABASE_URL。通过不代表真机或云端多连接并发已验证。

## 身份与接口

五个函数为 auth、appointment、checkin、fitness、admin，入口 index.main。小程序经 wx.cloud.callFunction，Web 经 HTTPS POST 同名路由。请求为 {action,args,accessToken?}；Web 推荐 Authorization: Bearer。响应为 {success:true,data} 或 {success:false,error:{code,message}}。

密码、登录令牌、刷新及退出由 CloudBase Auth 管理；应用不签发会话、不接受旧 sessionToken、不读写 password_credentials/account_sessions。平台 UID 映射 fitness.accounts，student_bindings 决定学生身份，admin_roles 决定管理员与签到权限。所有业务请求重新核验平台身份和本地启停状态。平台退出/改密是否撤销其他设备需真实联调，不能用测试替身结论代替。

用户名密码登录后，非 HTTP 云调用可从可信 SDK 上下文记录微信关联；须配置 WECHAT_APP_ID 并匹配 appId。客户端 userInfo 不能指定身份。没有微信免密登录、公开注册、短信或邮箱登录入口。

## 数据库与迁移

database/migrations 是权威迁移来源；fitness.schema_migrations 保存项目版本和校验和。脚本使用 session advisory lock 串行执行，事务内记录版本与 SHA-256 校验和，换行统一为 LF。已执行文件不允许修改。迁移角色与运行角色分离。通过 CloudBase 管理插件执行增量迁移时，平台会附加执行历史及 cloudbase/migrations 文件；这些只作为平台执行记录，必须同步维护项目版本和权威 SQL 的校验和，不能替代项目迁移校验。0006 对应的平台执行版本为 20261129170006。

新库可用 migrate.cjs 初始化。旧库缺校验和会停止，必须先人工核对结构、版本和原始 SQL，再显式传 --adopt-existing 建立基线；该参数不证明旧结构正确。已有历史校验和不一致仍会停止，不会覆盖。不要用 schema.sql 绕过执行器建立正式迁移历史。

0005_backend_permissions 撤销 PUBLIC、已存在 anon/authenticated 对 fitness 的访问。运维若预先建立 fitness_runtime 权限组，则授予业务 DML，排除迁移、历史密码和会话表。SQL 不创建登录角色、不设置密码；部署前必须核验实际运行账号是该组成员、不是表所有者或超级用户。后续新表必须通过增量迁移显式授权。

0006_super_administrator 扩展应用角色并限制仅一个 super_administrator，不授予任何数据库超级用户权限。当前 lsnu_admin 同时拥有 administrator 和 super_administrator，普通预录入口不能创建超管，普通管理员也不能维护超管账号。2026-11-29 已经用户授权，将唯一的开发者微信测试关联从 lsnu_demo01 转到 lsnu_admin；此微信应从教师入口登录，学生联调需使用另一微信，不要自动转回。

生产私网打包必须显式传入 `--ca-file Tencent-SSL/TencentDB-PG-SSL-CA/ca.pem` 并确认包内存在 `certs/ca.pem`；普通本地测试打包不会自动携带 CA。更新后必须实际验证登录，不能只核对函数 Active 和环境变量。

业务仅通过云函数访问，客户端没有直接读写业务表的权限。所有业务表开启 RLS，仅给预先存在的 fitness_runtime 权限组放行业务表策略，迁移及旧凭据表不放行；不采用客户端 RLS CRUD 路线。若未来开放 SDK 直读，须单独设计 RLS，不能直接追加通用授权。

## 幂等与凭证

预约采用幂等键→学生→场次 ID 升序→预约锁顺序，锁后重新统计容量。业务、审计和加密幂等结果同事务提交。取消只释放一次；改约原子换场次、轮换凭证；放弃不释放。40001/40P01 整笔最多三次尝试。

`0020_booking_cancellation` 增加签到超时与自主取消限次。常规预约的签到截止为场次开始后 15 分钟，最晚为场次结束时间。截止仍未签到的预约立即失效，学生可重新预约。每名学生每轮可自主取消 3 次，确认免测和工作人员取消不扣减次数。常规预约截止后，截止后释放的名额可在开放且未结束的场次补位。补位从场次开始和补位成功两者中较晚的时间起计算签到期限，最晚为场次结束时间。

`0023_booking_item_project` 为预约增加可空 `item_code`，当前允许肺活量、50米跑、坐位体前屈、立定跳远、引体向上、仰卧起坐、800米跑和1000米跑八个项目编码（完整项目目录和名额规则由后续项目预约任务扩展）；旧整场预约保持空值。迁移会重建预约生命周期和场次出勤视图，保留既有权限撤销及运行组读取授权。部署时先应用迁移，再发布 `admin` 云函数和电脑管理端；小程序接口兼容可选项目字段，无需强制升级。（合并 #74–#76 后：`0023` 之后先执行上游 `0024_campus_venues.sql`，再执行 `0025_project_booking.sql` 把该 `item_code` CHECK 放宽到 10 个预约项目并接续多项目名额模型；旧 `item_code` 仅作兼容保留；见 [project-booking.md](project-booking.md)。）

发布时先应用 `0020_booking_cancellation`，再更新 `appointment`、`checkin`、`admin` 和现有私有系统任务 `sports-system-worker`。在 `cloudfunctions` 运行 `npm run build -- --system-worker` 可同时打包业务函数和私有任务，正式部署时按现有流程带上公开 CA。系统任务按现有调度周期将超时状态和审计事件写入数据库，每次最多处理 1000 条。后台积压期间，预约状态、签到校验和剩余名额仍按数据库时间生效。可在本地由 `npm run dev:local` 启动并验证，也可在测试环境复用 `cloudfunctions/scripts/system-worker.cjs` 执行一次。

启用系统自动通知中的「预约」规则后，系统任务会把每笔签到超时取消作为一条未读消息送达预约学生。学生打开首页「学校消息」可查看提醒并进入预约页。重复执行任务时同一预约只生成一条提醒，每次最多处理 100 条。

`0024_campus_venues` 修正苏稽校区场地口径：`fitness.sessions` 中 `campus='苏稽校区'` 且 `location='田径场'` 的旧整场记录统一更新为「文体中心一楼 / 田径场」，不改时间、容量、状态或预约数据；海棠校区不受影响。该迁移只修正旧整场文本，不能判断旧场次原室内外项目，后续项目预约按「校区 + 项目类别」解析具体场地。部署时先应用迁移，再发布电脑端。编号 `0023_booking_item_project` 预留给当前打开的项目名单 PR，避免与校区迁移重号。

CREDENTIAL_KEY 是32字节十六进制密钥，需备份。预约凭证与完整幂等响应均用 AES-256-GCM 加密；不得随意更换密钥。旧明文幂等响应默认拒绝重放，切换前必须在维护窗口备份后运行 scripts/encrypt-idempotency.cjs，脚本可重复运行，只处理未加密行；不要删除幂等记录来绕过迁移。客户端按平台 UID 和操作保留未确认请求号，确认成功后清理。

## 运行配置与发布顺序

只在核验协议入口后设置 DATABASE_URL、PG_TENANT_TYPE、TLS/CA；所有函数设置 SCHOOL_SCOPE、CREDENTIAL_KEY、TCB_ENV。小程序调用另配置 WECHAT_APP_ID。平台账号管理优先使用函数角色临时凭据。CORS_MODE=gateway，由网关安全域名配置 Web 正式来源，函数不重复返回来源头；仅直接本地 HTTP 调用才使用 CORS_MODE=direct 和 ALLOWED_ORIGIN。网关允许登录/刷新及预检请求到达函数。所有非 OPTIONS 请求只接受 POST。

发布顺序：用户控制台升级并只读核验→本地回归→数据库备份/迁移/权限验证→首个管理员→历史幂等加密→五函数→HTTP 路由/CORS→Web→小程序体验版→真实并发与真机验收。所有写云操作须另获用户授权。

构建产物在 cloudfunctions/dist/{auth,appointment,checkin,fitness,admin}；上传前安装生产依赖，不上传 .env、tests 或本地数据库。设置实例数/连接池额度、日志与备份。默认 PG_POOL_MAX=2，超时参数与每个函数的扩容上限须按发布计划复核。异常日志只记录枚举错误码与请求号/耗时，不打印 SQL、令牌、密码、凭证、headers 或环境变量。

Web 账号管理已接预录、UID 关联、密码重置及启停；场次支持创建与选择轮次，取消/改约截止独立配置且不能晚于开始。原调用未提供 cancelUntil 时沿用 bookingDeadline。成绩列表按批次分页，点击详情/导出时加载单批；学生/场次列表分页，概览使用聚合接口。成绩修订须先撤回发布，保留修订原因与前后快照。

待验收：标准规格内网协议入口、真实平台账户管理权限、令牌策略、微信真机上下文、多连接超卖/死锁/提交响应丢失、网关认证及托管路径。当前没有任何云端部署完成的声明。

## 补考全链路迁移（#76，本地实现、未部署）

- 迁移顺序（合并最新 origin/develop 后）：`0023_booking_item_project.sql`（上游 #80，已有则跳过）→ `0024_campus_venues.sql`（上游 #84 校区场地口径）→ `0025_project_booking.sql`（#74 多项目预约）→ `0026_checkin_exceptions.sql`（#75 签到异常）→ `0027_retest.sql`（#76 补考）。新增 `0027_retest.sql`：`fitness.sessions.is_retest`、`fitness.bookings.retest_report_id`、`result_batches.kind` CHECK 扩为 `('import','exempt','retest')`、`report_revisions.source`（默认 `'revise'`）及对应索引；默认值保持普通场次/普通修订行为不变，可先执行迁移再发布函数。发布顺序：
- 补测成绩发布时在同一事务内覆盖原成绩并写 `report_revisions(source='retest')`；补测批次不可撤回。部署前请备份 `fitness.result_batches`/`fitness_reports`/`fitness.report_items`/`fitness.report_revisions` 以便核对覆盖记录。
