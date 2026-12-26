# OpenAPI 规范与契约测试

用 OpenAPI 3.1 记录云函数 HTTP 接口，并通过源码覆盖检查和集成测试验证。

---

## 文件

| 文件 | 说明 |
| --- | --- |
| `openapi.json` | OpenAPI 3.1 规范，含 5 个云函数入口 |
| `接口清单.md` | 人读表格（自动生成，给队友看） |
| `build_spec.py` | 生成器：改完这里重新生成上面两个 |
| `validate_spec.py` | 规范结构、生成产物和源码动作覆盖检查 |
| `contract_test.py` | 旧版 mock 契约测试 |
| `extract_actions.py` | 辅助：从源码扫 group→action 全集，用来核对有没有漏文档 |

---

## 接口长什么样

云函数不是 REST 风格，是 **RPC 风格**：

```
POST /{function}
authorization: Bearer <accessToken>
content-type: application/json

{ "action": "getSessions", "args": [] }
```

`function` 有 5 个：`auth` / `admin` / `checkin` / `appointment` / `fitness`。

响应统一信封：

```jsonc
{ "success": true, "data": ... }
// 或
{ "success": false, "error": { "code": "FORBIDDEN", "message": "没有操作权限" } }
```

**HTTP 状态码恒为 200** —— 业务错误也放 body 里。这是 `backend/runtime.ts`
的 `http()` 决定的，前端也依赖这个行为。

每个云函数的 action 清单放在 operation 的
`x-actions` 扩展字段里（OpenAPI 没有更好的表达 RPC action 的方式）。

```jsonc
"x-actions": [
  {
    "action": "getSessions",
    "summary": "全部场次",
    "role": "admin",
    "args": [],                              // 位置参数的类型定义
    "returns": { "$ref": "#/components/schemas/AdminSession" },  // 返回 schema
    "sample": []                             // 契约测试用的样例参数
  }
]
```

`sample` 里的 `<sessionId>` 这类占位符，契约测试会自动换成真实 id。

---

## 怎么用

### 导入到工具里看

直接导入 `openapi.json`：

- **Apifox / Postman** → Import → OpenAPI 3.x
- **Swagger Editor** → https://editor.swagger.io 粘贴
- **VS Code** → 装 OpenAPI (Swagger) Editor 插件

因为 `servers` 里配了 `http://127.0.0.1:8787`，导入后可以直接对着本地 mock 发请求。

### 重建

改完 `build_spec.py` 里的 `ACTIONS` 表后：

```powershell
python extract_actions.py
python build_spec.py
python validate_spec.py
```

会同时重新生成 `openapi.json` 和 `接口清单.md`。

---

## 测试

### ① 规范自检（不调接口，纯结构）

```powershell
python validate_spec.py
```

CI 核对 OpenAPI 结构、引用、动作权限和版本约定，并检查生成产物是否与定义一致。
`validate_spec.py` 从后端路由分支提取 action，与 `x-actions` 双向比较。新增、改名或删除 action 时，需要同步更新定义、动作清单和生成产物。
补测数据库集成测试会把 `getSlotBrowser` 的 OpenAPI 示例直接发给后端，校验请求及分页返回。

### ② 契约测试（真调接口 + 校验 schema）

```powershell
python contract_test.py
```

流程：

```
1. 登录 4 个角色拿到令牌
2. 抓出常用 id（场次、学生、批次、报告、轮次、免测申请、预约、账号…）
3. 按规范逐个 action 调用，样例参数里的占位符替换成真实 id
4. 校验：
   a. HTTP 必须是 200
   b. 响应必须是标准信封（success + data，或 success + error{code,message}）
   c. 成功时 data 必须符合规范声明的 schema（类型、必填字段、枚举、嵌套数组…）
5. 再跑 7 个负面场景
```

此脚本依赖旧版独立 mock 服务，适用于该 mock 支持的接口。当前 CI 使用云函数 SQL 集成测试验证真实后端。

包含的负面场景：

```
✓ 无令牌调 admin/getSessions          → UNAUTHENTICATED
✓ 错令牌调 admin/getSessions          → UNAUTHENTICATED
✓ 学生调 admin/getStudents            → FORBIDDEN
✓ 签到员调 admin/getExemptionPage     → FORBIDDEN
✓ 普通管理员建账号                     → FORBIDDEN
✓ 学生调 getMyAnalysis 不传 reportId   → INVALID_ARGUMENT
✓ 乐观锁：错版本号                     → CONFLICT
```

连续跑 3 次结果一致，可重复。

---

## 这个测试能抓到什么

不是"接口能通"就完事，是**接口有没有按约定返回**：

| 场景 | 会被抓到 |
| --- | --- |
| 返回少了个必填字段 | ✅ |
| 字段类型变了（number → string） | ✅ |
| 枚举值拼错（`open` → `opened`） | ✅ |
| 新增必填字段但没更新文档 | ✅（schema 缺字段会报） |
| 加了新 action 忘了写文档 | ✅（交叉核对会报） |
| 错误码没按约定返回 | ✅（负面场景） |
| HTTP 状态码不再是 200 | ✅（信封约定） |

抓不到的：业务逻辑算错、并发问题、真实数据库约束。那些要靠云上的集成测试。

---

## 已知边界

1. **样例参数是硬编码的** —— mock 数据变了可能需要对一下 `sample`
2. **`sample` 里的真实 id** 靠 bootstrap 抓，抓不到会退回占位符原文，接口返回参数错误也算"契约内行为"
3. **契约测试会改数据**（改密码、审核、发布…），跑完想干净就重启 mock
   - 已经做了自愈：`resetPassword` 改完会还原密码，所以能连续跑
4. **不覆盖微信登录 / 上传附件** —— 依赖云环境，mock 模拟不了

---

## 覆盖情况

```
group           action 数   文档   契约测试
auth               14       ✅      ✅
admin              29       ✅      ✅
checkin             4       ✅      ✅
appointment        14       ✅      ✅
fitness             5       ✅      ✅
─────────────────────────────────────────
合计               66       ✅      ✅
```

进度端点（`checkin/getSessions`、`checkin/getBookingPage`）在代码里复用
`admin.dispatch`，文档里单独列出来了，因为签到员用的就是这个口径。