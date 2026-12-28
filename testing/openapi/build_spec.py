#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
生成 OpenAPI 3.1 规范 + 人读接口清单。

事实来源：cloudfunctions/backend/index.ts 的 dispatch 分支
         cloudfunctions/backend/admin.ts 的 switch(action)
         cloudfunctions/backend/exemptions.ts

产物：
    openapi.json      机器可读（可导入 Postman / Swagger UI / Apifox）
    接口清单.md        人读表格（给队友看）

用法：python build_spec.py
"""

import io
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))

# ══════════════════════════════════════════════════════════════
#  action 表（group, action, 描述, args schema, 返回 schema, 权限, 示例 args）
#  args schema: 列表，每项是 JSON Schema（可为 {"$ref": "..."} 或 {"type": "string"}）
#  权限: '' = 登录即可 / 'admin' / 'super' / 'staff' / 'student' / 'public'
# ══════════════════════════════════════════════════════════════
R = lambda name: {"$ref": "#/components/schemas/" + name}
S = lambda t="string", **kw: {"type": t, **kw}
OBJ = lambda: {"type": "object"}

ACTIONS = []


def add(group, action, desc, args=None, ret=None, role="", sample=None):
    ACTIONS.append({
        "group": group, "action": action, "desc": desc,
        "args": args or [], "ret": ret, "role": role,
        "sample": sample if sample is not None else [],
    })


# ───────────────────── auth ─────────────────────
add("auth", "login", "账号密码登录。返回 accessToken / refreshToken / expiresAt / roles",
    [S(description="登录账号"), S(description="密码")],
    R("AuthSession"), "public", ["admin", "admin123"])
add("auth", "refresh", "用 refreshToken 换新令牌",
    [S(description="refreshToken")], R("AuthSession"), "public", ["<refreshToken>"])
add("auth", "logout", "使当前 accessToken 失效",
    [], S("null"), "login", [])
add("auth", "getSession", "取当前身份：角色列表 + 绑定的学生",
    [], R("SessionView"), "login", [])
add("auth", "getStudent", "取当前账号绑定的学生；未绑定报 NOT_FOUND",
    [], R("Student"), "student", [])
add("auth", "bindStudent", "学生自助绑定。真实后端已禁用（FORBIDDEN），改由管理员关联",
    [R("BindingInput")], R("Student"), "student",
    [{"studentNo": "20260100", "name": "王佳欣"}])
add("auth", "getAdminContact", "取体测中心联系方式（设置表 admin_contact）",
    [], R("AdminContact"), "login", [])
add("auth", "getAccounts", "分页查账号列表",
    [R("AccountPageQuery")], R("AccountPage"), "admin",
    [{"page": 1, "pageSize": 20}])
add("auth", "provisionAccount", "新建账号（可带角色/绑定学生）",
    [R("ProvisionInput")], R("SchoolAccount"), "super",
    [{"username": "newstaff", "password": "123456", "role": "checkin_staff"}])
add("auth", "resetPassword", "重置某账号密码",
    [S(format="uuid", description="账号 id"), S(description="新密码，至少 6 位")],
    R("SchoolAccount"), "super", ["<accountId>", "654321"])
add("auth", "linkAccount", "把平台 uid 关联到账号（幂等，带版本号防并发）",
    [R("LinkAccountInput")], R("SchoolAccount"), "super",
    [{"accountId": "<accountId>", "uid": "uid-1", "version": 1}])
add("auth", "setAccountDisabled", "启用/停用账号",
    [S(format="uuid", description="账号 id"), S("boolean", description="是否停用"),
     S("integer", description="当前版本号（乐观锁）")],
    R("SchoolAccount"), "super", ["<accountId>", True, 1])
add("auth", "startImpersonation", "超级管理员代入某账号查看",
    [S(format="uuid", description="目标账号 id")], R("ImpersonationView"), "super",
    ["<accountId>"])
add("auth", "endImpersonation", "结束代入",
    [S(description="代入 id")], S("null"), "login", ["<impersonationId>"])

# ───────────────────── admin ─────────────────────
add("admin", "getOverview", "工作概览：当日预约/签到/待发布批次 + 场次列表 + 学院分布",
    [], R("Overview"), "admin", [])
add("admin", "getSessions", "全部场次",
    [], {"type": "array", "items": R("AdminSession")}, "admin", [])
add("admin", "getSession", "单个场次",
    [S(format="uuid", description="场次 id")], R("AdminSession"), "admin", ["<sessionId>"])
add("admin", "saveSession", "新建或修改场次（带 id 为修改，需版本号）",
    [R("SessionInput"), S(format="uuid", description="场次 id（新建时不传）"),
     S("integer", description="版本号（修改时必传）")],
    R("AdminSession"), "admin",
    [{"title": "契约测试场次", "date": "2026-12-20", "startTime": "09:00",
      "endTime": "11:00", "location": "测试场地", "capacity": 50, "state": "open",
      "bookingDeadline": "2026-12-19", "checkInDeadline": "2026-12-20"}])
add("admin", "setSessionState", "改场次状态 open/paused/closed",
    [S(format="uuid"), S(enum=["open", "paused", "closed"]),
     S("integer", description="当前版本号（乐观锁，不匹配返回 CONFLICT）")],
    R("AdminSession"), "admin", ["<sessionId>", "paused", 1])
add("admin", "getSessionPage", "分页查场次（可按状态/日期/关键词）",
    [R("SessionPageQuery")], R("SessionPage"), "admin", [{"page": 1, "pageSize": 10}])
add("admin", "getBookings", "预约记录列表（可按场次过滤）",
    [S(format="uuid", description="场次 id（可选）")],
    {"type": "array", "items": R("AdminBooking")}, "admin", [])
add("admin", "getBookingPage", "分页查预约（可按场次/关键词/到场状态/项目；学院账号固定本院本校区且不返回预约码；学校账号可按校区筛选）",
    [R("BookingPageQuery")], R("BookingPage"), "admin",
    [{"page": 1, "pageSize": 10}])
add("admin", "getProjectUsage", "项目名额与签到统计（按日期×校区×项目；学校看全部，学院仅本院校区且面向本学院的场次）",
    [R("ProjectUsageQuery")], R("ProjectUsageResult"), "admin",
    [{"page": 1, "pageSize": 20}])
add("admin", "getCheckinExceptionPage", "签到异常记录分页（学校看全部，签到员只看负责校区）",
    [R("CheckinExceptionPageQuery")], R("CheckinExceptionPage"), "staff",
    [{"page": 1, "pageSize": 20}])
add("admin", "getStudents", "全部学生",
    [], {"type": "array", "items": R("AdminStudent")}, "admin", [])
add("admin", "getStudentPage", "分页查学生（可按学院/关键词）",
    [R("StudentPageQuery")], R("StudentPage"), "admin", [{"page": 1, "pageSize": 10}])
add("admin", "updateStudents", "批量改学生的学院/班级",
    [{"type": "array", "items": S("string", format="uuid")},
     {"type": "object", "properties": {"college": S(), "className": S()}}],
    {"type": "array", "items": R("AdminStudent")}, "admin",
    [["<studentId>"], {"college": "信息学院", "className": "计科2401"}])
add("admin", "importStudents", "CSV 批量导入学生名单，返回新增条数",
    [S(description="CSV 文本，含表头")], S("integer"), "admin",
    ["学号,姓名\n20269901,新生甲"])
add("admin", "getResultBatches", "全部成绩批次（含每条记录）",
    [], {"type": "array", "items": R("ResultBatch")}, "admin", [])
add("admin", "getResultBatch", "单个成绩批次",
    [S(format="uuid")], R("ResultBatch"), "admin", ["<batchId>"])
add("admin", "getResultBatchPage", "分页查批次（可按发布状态）",
    [R("BatchPageQuery")], R("BatchPage"), "admin", [{"page": 1, "pageSize": 10}])
add("admin", "setPublished", "发布/取消发布成绩批次（学生端立即可见）",
    [S(format="uuid"), S("boolean"),
     S("integer", description="当前版本号（乐观锁）")], R("ResultBatch"), "admin",
    ["<batchId>", True, 1])
add("admin", "previewImport", "预览成绩导入：逐行校验，返回 token 供确认",
    [S(description="CSV 文本"), R("ImportMeta")], R("ImportPreview"), "admin",
    ["学号,姓名\n20260100,王佳欣", {"name": "5月体测", "academicYear": "2026—2027", "date": "2026-05-30", "roundId": "<roundId>"}])
add("admin", "confirmImport", "确认导入预览结果，落库成批次",
    [S(description="previewImport 返回的 token")], R("ResultBatch"), "admin", ["<importToken>"])
add("admin", "reviseReport", "复核改分（写入 revisions 审计，批次版本 +1）",
    [R("ReportRevisionInput")], R("ResultBatch"), "admin",
    [{"reportId": "<reportId>", "batchVersion": 1, "reason": "复核",
      "items": [{"id": "sprint", "status": "measured", "value": 7.5,
                 "review": {"score": 95, "bonus": 0}}]}])
add("admin", "getReportRevisions", "某份成绩的复核历史（含补测发布自动写入的 source=retest 覆盖修订）",
    [S(format="uuid", description="reportId")],
    {"type": "array", "items": R("ReportRevision")}, "admin", ["<reportId>"])
add("admin", "getRetestCoveragePage", "成绩覆盖记录（#76）：补测成绩发布自动写入的修订分页，可按覆盖日期/变更项目/关键词筛选；学院账号固定本院",
    [R("RetestCoverageQuery")], R("RetestCoveragePage"), "admin",
    [{"page": 1, "pageSize": 20, "project": "vital"}])
add("admin", "getRounds", "体测轮次列表",
    [], {"type": "array", "items": R("Round")}, "admin", [])
add("admin", "createRound", "新建轮次（sequence 只能是 1 或 2）",
    [{"type": "object", "required": ["name", "sequence"], "properties": {
        "name": S(), "academicYear": S(), "sequence": S("integer", enum=[1, 2])}}],
    R("Round"), "admin", [{"name": "本学年第二次体测", "academicYear": "2026—2027", "sequence": 2}])
add("admin", "cleanupExpired", "清理过期的导入任务/幂等记录",
    [{"type": "object", "properties": {"limit": S("integer")}}],
    R("CleanupCounts"), "admin", [{"limit": 100}])
add("admin", "getSessionOptionPage", "签到员用的场次下拉（分页）",
    [R("PageQuery")], R("SimplePage"), "staff", [{"page": 1, "pageSize": 20}])
add("admin", "getWorkbenchPage", "按项目分类查询签到工作台，服务端分页",
    [{"allOf": [R("PageQuery"), {"type": "object", "properties": {"group": S(enum=["all", "pullup", "sprint", "endurance", "indoor"])}}]}],
    R("WorkbenchPage"), "staff", [{"page": 1, "pageSize": 20, "group": "indoor"}])
add("admin", "getExemptionPage", "免测申请分页（学院查看本院，学校查看已送审申请）",
    [R("ExemptPageQuery")], R("ExemptPage"), "admin",
    [{"page": 1, "pageSize": 10, "status": "pending"}])
add("admin", "getExemptionDetail", "免测申请详情（含附件临时链接）",
    [S(format="uuid")], R("ExemptApplication"), "admin", ["<applicationId>"])
add("admin", "reviewExemption", "学院初审或学校复审（学校通过后该轮次记 60 分）",
    [R("ExemptReviewInput")], R("ExemptApplication"), "admin",
    [{"id": "<applicationId>", "approve": True, "reason": "材料齐全", "version": 1}])
add("admin", "setAdminContact", "写入体测中心联系方式",
    [R("AdminContact")], R("AdminContact"), "admin",
    [{"name": "王老师", "phone": "0833-2270000", "wechat": "lsnutice",
      "email": "tice@example.edu.cn", "office": "体育学院 203", "hours": "工作日"}])

# ───────────────────── checkin ─────────────────────
add("checkin", "findCredential", "按学号/凭证找人及其预约",
    [S(description="学号或凭证")], R("AdminBooking"), "staff", ["20260100"])
add("checkin", "changeBooking", "签到 / 取消预约",
    [S(format="uuid", description="预约 id"),
     S(enum=["checkin", "cancel"]), S("integer", description="版本号")],
    R("AdminBooking"), "staff", ["<bookingId>", "checkin", 1])
add("checkin", "getSessions", "签到员可见场次（同 admin/getSessions）",
    [], {"type": "array", "items": R("AdminSession")}, "staff", [])
add("checkin", "getBookingPage", "签到员分页查预约（同 admin/getBookingPage）",
    [R("BookingPageQuery")], R("BookingPage"), "staff", [{"page": 1, "pageSize": 10}])
add("checkin", "addCheckinException", "登记签到异常（只留记录，不改变签到状态；教师限负责校区）",
    [R("CheckinExceptionInput")], R("CheckinExceptionSaved"), "staff",
    [{"bookingId": "<bookingId>", "reason": "学生迟到 10 分钟"}])
add("checkin", "getCheckinExceptionPage", "签到异常记录分页（签到员限负责校区，可按场次过滤）",
    [R("CheckinExceptionPageQuery")], R("CheckinExceptionPage"), "staff",
    [{"page": 1, "pageSize": 20}])

# ───────────────────── appointment ─────────────────────
add("appointment", "getSlots", "可预约场次列表（只返回未结束的）",
    [], {"type": "array", "items": R("TestSlot")}, "student", [])
add("appointment", "getSlot", "单个场次详情",
    [S(format="uuid")], R("TestSlot"), "student", ["<slotId>"])
add("appointment", "getSlotBrowser", "按日期浏览场次（学生端选场次用）；不传 retestReportId 只看到普通场次，传 retestReportId 只看到原成绩所在轮次的补测场次（#76）",
    [R("SlotBrowserQuery")], R("SlotBrowserResult"), "student",
    [{"date": "2026-05-30", "page": 1, "pageSize": 20}])
add("appointment", "getBookings", "我的预约（status=active 只看有效）",
    [{"type": "object", "properties": {
        "status": S(enum=["active"]), "slotId": S(format="uuid")}}],
    {"type": "array", "items": R("Booking")}, "student", [])
add("appointment", "getBooking", "单条预约详情",
    [S(format="uuid")], R("Booking"), "student", ["<bookingId>"])
add("appointment", "getBookingPage", "我的预约分页（学生口径，不是管理端结构）",
    [R("BookingPageQuery")], R("MyBookingPage"), "student", [{"page": 1, "pageSize": 10}])
add("appointment", "createBooking", "预约场次（带 requestId 幂等）",
    [R("BookingInput")], R("Booking"), "student",
    [{"slotId": "<slotId>", "requestId": "req-1"}])
add("appointment", "rescheduleBooking", "改约到别的场次",
    [R("BookingChange")], R("Booking"), "student",
    [{"slotId": "<slotId>", "bookingId": "<bookingId>", "requestId": "req-2"}])
add("appointment", "cancelBooking", "取消预约（学生主动）",
    [S(format="uuid"), R("MutationContext")], R("Booking"), "student",
    ["<bookingId>", {"requestId": "req-3"}])
add("appointment", "abandonBooking", "退约（计入缺考口径）",
    [S(format="uuid"), R("MutationContext")], R("Booking"), "student",
    ["<bookingId>", {"requestId": "req-4"}])
add("appointment", "getExemptRounds", "可申请免测的轮次（含是否已有成绩/申请）",
    [], {"type": "array", "items": R("ExemptRoundOption")}, "student", [])
add("appointment", "getMyExemptions", "我的免测申请",
    [], {"type": "array", "items": R("ExemptApplication")}, "student", [])
add("appointment", "submitExemption", "提交整次免测申请或修改被驳回的申请（可保留原附件）",
    [R("ExemptSubmitInput")], R("ExemptApplication"), "student",
    [{"roundId": "<roundId>", "reasonCode": "injury", "reasonText": "膝关节损伤",
      "attachments": [{"fileId": "cloud://a.pdf", "fileName": "诊断.pdf",
                       "mime": "application/pdf", "sizeBytes": 1024}]}])
add("appointment", "withdrawExemption", "撤回待学院审核的免测申请",
    [R("ExemptWithdrawInput")], R("ExemptApplication"), "student",
    [{"id": "<applicationId>", "version": 1}])

# ───────────────────── fitness ─────────────────────
add("fitness", "getReports", "我的成绩列表（可按学年过滤）",
    [{"type": "object", "properties": {"academicYear": S()}}],
    {"type": "array", "items": R("FitnessReport")}, "student", [])
add("fitness", "getReport", "单份成绩",
    [S(format="uuid", description="reportId")], R("FitnessReport"), "student", ["<reportId>"])
add("fitness", "getReportPage", "我的成绩分页（学生查自己的，按日期倒序）",
    [R("PageQuery")], R("MyReportPage"), "student", [{"page": 1, "pageSize": 20}])
add("fitness", "getMyAnalysis", "我的数据分析：五维、同龄对照、项目趋势",
    [S(format="uuid", description="reportId")], R("MyAnalysis"), "student", ["<reportId>"])
add("fitness", "getMyAdvice", "我的运动建议：短板、四周训练计划、动作库",
    [S(format="uuid", description="reportId")], R("MyAdvice"), "student", ["<reportId>"])


# ══════════════════════════════════════════════════════════════
#  components.schemas
# ══════════════════════════════════════════════════════════════
# 后台、消息和档案接口。分页参数使用与客户端一致的对象。
def fields(properties, *required):
    schema = {"type": "object", "properties": properties}
    if required:
        schema["required"] = list(required)
    return schema


def page_fields(properties, *required):
    return {"allOf": [R("PageQuery"), fields(properties, *required)]}


uuid = S(format="uuid")
int_value = S("integer")
page_example = {"page": 1, "pageSize": 20}
example_id = "00000000-0000-4000-8000-000000000001"
versioned = {"id": uuid, "version": int_value}
id_arg = fields({"id": uuid}, "id")
report_arg = fields({"reportId": uuid, "week": int_value}, "reportId", "week")
org_filters = {name: S() for name in ("college", "className", "major", "academicYear")}
score_filters = {
    **org_filters, "batchId": uuid, "studentId": uuid, "sex": S(),
    "collegeYear": int_value, "published": S(), "itemCode": S(),
    "sort": S(), "direction": S(), "flag": S(),
    **{key: S("number") for key in ("minScore", "maxScore", "minItemScore", "maxItemScore", "difference")},
}
for action, summary, query in [
    ("getStudentClassPage", "学生名单班级分页", page_fields({"college": S()})),
    ("getStudentScoreClassPage", "按成绩权限查询班级分页", page_fields({"college": S()})),
    ("getStudentScoreBatchPage", "按成绩权限查询批次分页", page_fields({"college": S()})),
    ("getStudentScorePage", "成绩明细筛选分页", page_fields(score_filters)),
    ("exportStudentScorePage", "按导出权限查询一页成绩明细", page_fields(score_filters)),
    ("getCollegeClassPage", "查询本院班级分页", R("PageQuery")),
    ("getCollegeReportPage", "查询本院成绩分页", page_fields(org_filters)),
    ("exportCollegeReportPage", "按本院导出权限查询一页成绩", page_fields(org_filters)),
]:
    add("admin", action, summary, [query], R("SimplePage"), "admin", [page_example])
add("admin", "getStudentScoreDetail", "查询成绩及其批次信息",
    [page_fields({"id": uuid}, "id")], fields({"row": OBJ(), "batch": R("ResultBatch")}, "row", "batch"),
    "admin", [{"id": example_id, **page_example}])
add("admin", "getCollegeOverview", "查询本院概览", [], OBJ(), "admin")
for action, summary in [
    ("getStatistics", "按筛选维度分页统计体测成绩"),
    ("exportStatistics", "按导出权限查询体测统计"),
]:
    query = {**org_filters, **{key: S() for key in ("itemCode", "sex", "campus", "group", "chartSex", "chartGradeGroup")},
             **{key: int_value for key in ("year", "grade", "page", "pageSize", "chartPage", "chartPageSize")},
             "includeCharts": S("boolean")}
    add("admin", action, summary, [fields(query)], OBJ(), "admin", [page_example])
add("admin", "getColleges", "查询学院目录", [], S("array", items=OBJ()), "admin")
add("admin", "saveCollege", "新增或修改学院，修改时传版本号",
    [fields({**versioned, "name": S()}, "name")], OBJ(), "admin", [{"name": "体育学院"}])
add("admin", "setExemptWindow", "更新轮次免测窗口，校验版本号",
    [fields({**versioned, **{key: S(format="date-time") for key in ("opens", "closes", "reviewUntil")}},
            "id", "version", "opens", "closes", "reviewUntil")], OBJ(), "admin",
    [{"id": example_id, "version": 1, "opens": "2026-05-01T00:00:00+08:00",
      "closes": "2026-05-10T00:00:00+08:00", "reviewUntil": "2026-05-15T00:00:00+08:00"}])

emergency_fields = {"sessionIds": S("array", items=uuid, minItems=1, maxItems=1000),
                    "reason": S(minLength=1, maxLength=200), "campus": S()}
emergency_result = fields({"token": S(), "sessionCount": int_value, "bookingCount": int_value,
                           "studentCount": int_value}, "token", "sessionCount", "bookingCount", "studentCount")
emergency_sample = {"sessionIds": [example_id], "reason": "场地临时停用"}
add("admin", "previewEmergencyCancellation", "预览停办影响并返回快照令牌",
    [fields(emergency_fields, "sessionIds", "reason")], emergency_result, "admin", [emergency_sample])
add("admin", "confirmEmergencyCancellation", "校验预览令牌，按 requestId 幂等停办场次、取消待签到预约并通知学生",
    [fields({**emergency_fields, "requestId": uuid, "token": S(maxLength=64)},
            "sessionIds", "reason", "requestId", "token")], emergency_result, "admin",
    [{**emergency_sample, "requestId": example_id, "token": "<预览返回的 token>"}])

archive_filters = {key: S() for key in ("year", "college", "className", "search")}
for group in ("admin", "fitness"):
    for action, summary, query, sample, role in [
        ("getArchivePage", "按身份范围分页查询最新档案", page_fields(archive_filters), page_example, "login"),
        ("exportArchivePage", "按导出权限分页查询档案及原始快照", page_fields(archive_filters), page_example, "admin"),
        ("getArchiveVersionPage", "按报告 ID 分页查询归档版本", page_fields({"reportId": uuid}, "reportId"),
         {**page_example, "reportId": example_id}, "login"),
        ("getArchiveChangePage", "按报告 ID 分页查询修订及归档历史", page_fields({"reportId": uuid}, "reportId"),
         {**page_example, "reportId": example_id}, "login"),
    ]:
        add(group, action, summary, [query], R("SimplePage"), role, [sample])
    add(group, "getArchiveDetail", "按档案记录 ID 查询快照", [id_arg], OBJ(), "login", [{"id": example_id}])
    add(group, "archiveAcademicYear", "学校管理员生成学年归档，已有批次版本幂等跳过",
        [fields({"year": S()}, "year")], fields({"releases": int_value, "batches": int_value}, "releases", "batches"),
        "admin", [{"year": "2026—2027"}])

for group, action, summary, role in [
    ("auth", "getAccessLogPage", "查询访问审计记录", "super"),
    ("auth", "getAccountStudentPage", "查询可关联账号的学生名单", "super"),
    ("auth", "getMyFeedbackPage", "分页查询本人的反馈", "student"),
    ("auth", "getFeedbackPage", "分页查询学生反馈", "admin"),
    ("auth", "getMessagePage", "分页查询本人收到的消息", "login"),
    ("auth", "getNotificationPage", "分页查询有管理权限的通知", "admin"),
    ("admin", "getAutomationEventPage", "分页查询自动通知事件", "super"),
    ("admin", "getHealthAlertPage", "分页查询可见范围内的健康预警", "admin"),
]:
    add(group, action, summary, [R("PageQuery")], R("SimplePage"), role, [page_example])
for action, summary, role in [
    ("getMyFeedbackDetail", "查看本人反馈详情", "student"),
    ("getFeedbackDetail", "查看反馈详情", "admin"),
    ("getMessage", "查看消息详情并按当前身份更新阅读状态", "login"),
]:
    add("auth", action, summary, [uuid], OBJ(), role, [example_id])
for action, summary in [
    ("getNotificationTargetPage", "分页预览通知接收对象"),
    ("getNotificationReceipts", "分页查询通知送达及阅读记录"),
]:
    add("auth", action, summary, [page_fields({"id": uuid}, "id")], R("SimplePage"), "admin",
        [{**page_example, "id": example_id}])
add("auth", "getFeedbackQuota", "查询本人当日反馈额度", [], OBJ(), "student")
add("auth", "submitFeedback", "提交学生反馈，按 requestId 去重",
    [fields({"requestId": S(), "category": S(), "description": S(), "context": S()},
            "requestId", "category", "description")], OBJ(), "student")
add("auth", "handleFeedback", "按版本处理反馈，办结时填写回复",
    [fields({**versioned, "status": S(), "reply": S()}, "id", "version", "status")], OBJ(), "admin")
add("auth", "saveNotification", "保存通知草稿，更新时校验版本",
    [fields({**versioned, "title": S(), "body": S(), "category": S(), "audience": S(),
             "collegeIds": S("array", items=uuid), "target": OBJ()},
            "title", "body", "category", "audience", "collegeIds")], OBJ(), "admin")
add("auth", "publishNotification", "按版本发布通知并生成送达记录",
    [fields(versioned, "id", "version")], OBJ(), "admin")
add("auth", "setAccountAccess", "按账号版本更新管理范围和授权",
    [fields({"accountId": uuid, "version": int_value, "role": {"type": ["string", "null"],
              "enum": ["administrator", "college_administrator", "checkin_staff", None]}, "college": S(),
             "campus": S(), "permissions": S("array", items=S())}, "accountId", "version", "role")],
    OBJ(), "super")
for action, summary in [
    ("getAiSettings", "读取 AI 设置及密钥配置状态"),
    ("getAutomationSettings", "读取自动化规则和预警阈值"),
    ("runSystemChecks", "立即运行系统检测任务"),
]:
    add("admin", action, summary, [], OBJ(), "super")
model_fields = {"provider": S(enum=["ollama", "openai-compatible"]), "model": S(), "endpoint": S(),
                "secretRef": S(pattern="^FITNESS_LLM_[A-Z0-9_]+$"), "timeoutSeconds": S("integer", minimum=5, maximum=180)}
add("admin", "testModelConnection", "按服务端白名单验证指定模型的连通性",
    [fields(model_fields, *model_fields)], OBJ(), "super")
ai_fields = {**model_fields, "version": int_value, "enabled": S("boolean"), "template": S(),
             "delayHours": int_value, "maxRetries": int_value}
add("admin", "saveAiSettings", "按版本保存 AI 模型配置",
    [fields(ai_fields, *ai_fields)], OBJ(), "super")
automation_fields = {key: int_value for key in ("version", "failedScore", "declineDelta", "exemptMin", "exemptPercent", "exemptDays")}
rule_fields = {key: S("boolean") for key in ("booking", "results", "advice", "review", "warning", "feedback")}
automation_fields["rules"] = fields(rule_fields, *rule_fields)
add("admin", "saveAutomationSettings", "按版本保存自动化规则和预警阈值",
    [fields(automation_fields, *automation_fields)], OBJ(), "super")
add("admin", "addAlertFollowup", "新增健康预警跟进记录，previousId 对应最新跟进",
    [fields({"id": uuid, "previousId": {"anyOf": [uuid, S("null")]},
             "status": S(enum=["processing", "resolved"]), "note": S(minLength=2, maxLength=2000)},
            "id", "status", "note")], OBJ(), "admin")
add("admin", "getAlertFollowupPage", "按预警 ID 分页查询健康预警跟进记录",
    [page_fields({"id": uuid}, "id")], R("SimplePage"), "admin", [{**page_example, "id": example_id}])
add("fitness", "getAdviceStatus", "查询报告的运动处方状态", [uuid], OBJ(), "student", [example_id])
add("fitness", "getMyComparison", "查询本人同类群体对比", [uuid, S(), int_value], OBJ(), "student", [example_id, "grade", 1])
add("fitness", "getAdviceWeekLog", "查询个人处方周日志", [report_arg], OBJ(), "student",
    [{"reportId": example_id, "week": 1}])
week_log_fields = {"reportId": uuid, "week": int_value, "planId": uuid, "completed": S("boolean"),
                   "note": S(maxLength=1000), "version": S("integer", minimum=0)}
add("fitness", "saveAdviceWeekLog", "按处方及日志版本保存本人周日志",
    [fields(week_log_fields, *week_log_fields)], OBJ(), "student")

# 签到操作也实际经 admin.dispatch 暴露，沿用现场签到组的参数和返回结构。
for entry in ACTIONS[:]:
    if entry["group"] == "checkin" and entry["action"] in {"findCredential", "changeBooking", "addCheckinException"}:
        ACTIONS.append({**entry, "group": "admin"})


window_input = {
    "id": uuid, "version": int_value, "title": S(), "roundId": uuid, "campus": S(),
    "startAt": S(), "endAt": S(), "bookingDeadline": S(),
    "capacity": S("integer", minimum=1, maximum=1000), "state": S(enum=["open", "closed"]),
}
window_output = fields({**window_input, "remaining": int_value, "reserved": S("boolean"), "blockedWindowId": uuid,
                        "canReserve": S("boolean"), "canCancel": S("boolean")}, *window_input)
for group, role in [("admin", "admin"), ("appointment", "student")]:
    query = page_fields({"view": S(enum=["available", "reserved", "all", "schedule"]),
                         "date": S(format="date"), "month": S(pattern=r"^\d{4}-\d{2}$"),
                         "period": S(enum=["all", "am", "pm"])}) if group == "appointment" else R("PageQuery")
    add(group, "getBookingWindowPage", "分页查询一级大场次", [query],
        fields({"items": S("array", items=window_output), "total": int_value,
                **({"date": S(format="date"), "page": int_value,
                    "calendar": S("array", items=fields({"date": S(format="date"), "status": S(enum=["open", "full", "closed"]),
                        "remaining": int_value, "reserved": S("boolean")}, "date", "status", "remaining", "reserved")),
                    "months": fields({"first": S(), "last": S()})} if group == "appointment" else {})}, "items", "total"),
        role, [page_example])
add("admin", "saveBookingWindow", "设置一级场次时间和总名额，编辑时校验版本号",
    [fields(window_input, "title", "roundId", "campus", "startAt", "endAt", "bookingDeadline", "capacity", "state")],
    window_output, "admin")
add("appointment", "getNextBooking", "首页当前或最近一场预约摘要", [],
    {"anyOf": [fields({"id": uuid, "kind": S(enum=["window", "project"]), "title": S(), "location": S(),
                        "date": S(format="date"), "time": S(), "ongoing": S("boolean"), "signed": S("boolean")}), S("null")]}, "student")
add("admin", "getWindowAdmissions", "一级入场名单，按校区、姓名、学号或预约短码分页查询",
    [page_fields({"campus": S(), "search": S()})],
    fields({"items": S("array", items=OBJ()), "total": int_value, "page": int_value, "pageSize": int_value}, "items", "total"), "admin")
add("appointment", "getWindowAdmission", "查询本人一级入场凭证，旧预约首次查询时生成", [uuid],
    fields({"credential": S(), "usable": S("boolean"), "checkedIn": S("boolean")}, "credential", "usable", "checkedIn"), "student")
add("appointment", "rescheduleBookingWindow", "原子改约一级场次，有项目预约时先处理项目", [fields({"id": uuid, "targetId": uuid}, "id", "targetId")], window_output, "student")
add("appointment", "reserveBookingWindow", "先预约一级场次，占用一个总名额",
    [id_arg], window_output, "student")
add("appointment", "cancelBookingWindow", "无有效子项目预约时，取消一级预约并释放总名额",
    [id_arg], window_output, "student")


def schemas():
    string = {"type": "string"}
    num_or_null = {"type": ["number", "null"]}

    sch = {
        # ── 通用 ──
        "ApiSuccess": {
            "type": "object", "required": ["success", "data"],
            "properties": {"success": {"const": True}, "data": {}},
        },
        "ApiError": {
            "type": "object", "required": ["success", "error"],
            "properties": {
                "success": {"const": False},
                "error": {
                    "type": "object", "required": ["code", "message"],
                    "properties": {"code": string, "message": string},
                },
            },
        },
        "PageQuery": {
            "type": "object", "required": ["page", "pageSize"],
            "properties": {"page": {"type": "integer", "minimum": 1},
                           "pageSize": {"type": "integer", "minimum": 1},
                           "search": string},
        },
        "SlotBrowserQuery": fields({
            "page": S("integer", minimum=1, maximum=100000),
            "pageSize": S("integer", minimum=1, maximum=100),
            "date": S(format="date"), "month": S(pattern=r"^\d{4}-(0[1-9]|1[0-2])$"),
            "period": S(enum=["all", "am", "pm"], default="all"),
            "bookingId": S(format="uuid", description="改约时传入原预约 ID"),
            "retestReportId": S(format="uuid", description="补测时传入本人的原始成绩 ID，与 bookingId 互斥"),
            "itemCode": S(description="按单个项目筛选时段及余量，与 wholeOnly 互斥；改约时必须属于原预约项目"),
            "wholeOnly": S("boolean", description="只返回整场时段，同时提供可选项目目录"),
            "windowId": S(format="uuid", description="本人已预约的一级场次 ID，仅查询此场次的子时段"),
            "projectsOnly": S("boolean", description="使用 windowId 查询项目及其时段数量，与 itemCode 互斥"),
        }, "page", "pageSize"),
        "SlotBrowserResult": fields({
            "projectName": S(description="筛选指定项目时返回其名称"),
            "originalSlotId": uuid,
            "items": S("array", items={"allOf": [R("TestSlot"), fields({
                "activeBookingId": S(), "blockedBookingId": S(), "blockReason": S(), "title": S(), "roundName": S(),
            }, "activeBookingId")]}),
            "projectOptions": S("array", items=fields({
                "code": S(), "name": S(), "category": S(enum=["indoor", "outdoor"]), "slotCount": int_value,
            }, "code", "name", "category")),
            "calendar": S("array", items=fields({"date": S(format="date"), "remaining": int_value,
                                                "status": S(enum=["open", "full", "paused", "closed"])})),
            "months": fields({"first": S(), "last": S()}, "first", "last"),
            "date": S(format="date"), "page": int_value, "pageSize": int_value, "total": int_value,
            "booking": {"anyOf": [R("Booking"), S("null")]},
            "bookingId": S(),
        }, "items", "calendar", "months", "date", "page", "pageSize", "total", "booking", "bookingId"),
        "SimplePage": {
            "type": "object", "required": ["items", "total"],
            "properties": {"items": {"type": "array", "items": {}},
                           "total": {"type": "integer"}},
        },
        # ── 身份 ──
        "AuthSession": {
            "type": "object",
            "required": ["accessToken", "refreshToken", "expiresAt", "roles"],
            "properties": {"accessToken": string, "refreshToken": string,
                           "expiresAt": {"type": "integer"},
                           "roles": {"type": "array", "items": string},
                           "student": {"type": "boolean"}},
        },
        "SessionView": {
            "type": "object", "required": ["roles"],
            "properties": {"roles": {"type": "array", "items": string},
                           "student": {"oneOf": [{"$ref": "#/components/schemas/Student"},
                                                 {"type": "null"}]},
                           "username": string},
        },
        "Student": {
            "type": "object", "required": ["id", "name", "studentNo"],
            "properties": {"id": string, "name": string, "studentNo": string,
                           "college": string, "className": string},
        },
        "AdminStudent": {
            "allOf": [{"$ref": "#/components/schemas/Student"}],
            "properties": {"sex": {"enum": ["male", "female"]},
                           "collegeYear": {"enum": [1, 2, 3, 4]}},
        },
        "BindingInput": {
            "type": "object", "required": ["studentNo", "name"],
            "properties": {"studentNo": string, "name": string},
        },
        "AdminContact": {
            "type": "object",
            "properties": {"name": string, "phone": string, "wechat": string,
                           "email": string, "office": string, "hours": string},
        },
        "AccountPageQuery": {
            "type": "object", "required": ["page", "pageSize"],
            "properties": {"page": {"type": "integer"}, "pageSize": {"type": "integer"},
                           "search": string},
        },
        "SchoolAccount": {
            "type": "object", "required": ["id", "username", "roles"],
            "properties": {
                "id": string, "username": string,
                "uid": {"type": ["string", "null"]},
                "disabled": {"type": "boolean"},
                "version": {"type": "integer"},
                "studentId": {"type": ["string", "null"]},
                "studentNo": {"type": ["string", "null"]},
                "studentName": {"type": ["string", "null"]},
                "roles": {"type": "array", "items": string},
            },
        },
        "AccountPage": {
            "type": "object", "required": ["items", "total"],
            "properties": {"items": {"type": "array",
                                     "items": {"$ref": "#/components/schemas/SchoolAccount"}},
                           "total": {"type": "integer"},
                           "page": {"type": "integer"},
                           "pageSize": {"type": "integer"}},
        },
        "ProvisionInput": {
            "type": "object", "required": ["username", "password"],
            "properties": {"username": string, "password": string,
                           "studentId": string, "role": string},
        },
        "LinkAccountInput": {
            "type": "object", "required": ["accountId", "uid", "version"],
            "properties": {"accountId": string, "uid": string,
                           "version": {"type": "integer", "description": "当前版本号（乐观锁）"}},
        },
        "ImpersonationView": {
            "type": "object", "required": ["id", "username", "roles"],
            "properties": {"id": string, "username": string,
                           "roles": {"type": "array", "items": string},
                           "student": {"type": "boolean"},
                           "expiresAt": {"type": "integer"}},
        },
        # ── 场次 ──
        "SessionItemInput": {
            "type": "object", "required": ["itemCode", "capacity"],
            "properties": {
                "itemCode": {"enum": ["height", "weight", "vital", "jump", "reach",
                                      "situp", "pullup", "sprint", "run800", "run1000"]},
                "capacity": {"type": "integer", "minimum": 1, "maximum": 1000,
                             "description": "该项目的独立名额；各项目合计不超过 1000"},
            },
        },
        "AdminSessionItem": {
            "type": "object", "required": ["code", "name", "category", "venue", "capacity", "occupied", "remaining"],
            "properties": {
                "code": string, "name": string,
                "category": {"enum": ["indoor", "outdoor"]},
                "venue": string,
                "capacity": {"type": "integer"}, "occupied": {"type": "integer"},
                "remaining": {"type": "integer"},
            },
        },
        "SessionInput": {
            "type": "object", "required": ["title", "date", "startTime", "endTime",
                                           "location", "capacity", "state"],
            "properties": {
                "roundId": string, "title": string, "date": {"type": "string", "format": "date"},
                "startTime": string, "endTime": string, "location": string,
                "capacity": {"type": "integer"},
                "state": {"enum": ["open", "paused", "closed"]},
                "cancelUntil": string, "bookingDeadline": string, "checkInDeadline": string,
                "items": {"type": "array", "items": {"$ref": "#/components/schemas/SessionItemInput"},
                          "description": "场次项目名额；不传或空数组表示旧整场场次"},
                "isRetest": {"type": "boolean",
                             "description": "补测场次（#76）：仅专门补测时段开放补考预约，须按项目设置名额；其他场次不开放补考选项。已有预约的场次不能更改该标记"},
            },
        },
        "WorkbenchPage": fields({"items": S("array", items=R("AdminSession")), "total": int_value,
            "page": int_value, "pageSize": int_value, "day": S(format="date"),
            "counts": fields({"booked": int_value, "checkedIn": int_value}, "booked", "checkedIn")},
            "items", "total", "day", "counts"),
        "AdminSession": {
            "allOf": [{"$ref": "#/components/schemas/SessionInput"}],
            "properties": {
                "id": string, "version": {"type": "integer"},
                "booked": {"type": "integer"}, "checkedIn": {"type": "integer"},
                "entered": {"type": "integer"}, "completed": {"type": "integer"},
                "items": {"type": "array", "items": {"$ref": "#/components/schemas/AdminSessionItem"},
                          "description": "已配置项目名额时的各项目容量与占用（只读视图）"},
                "isRetest": {"type": "boolean", "description": "补测场次标记（#76）"},
            },
        },
        "SessionPageQuery": {
            "allOf": [{"$ref": "#/components/schemas/PageQuery"}],
            "properties": {"state": string, "date": string},
        },
        "SessionPage": {
            "type": "object", "required": ["items", "total"],
            "properties": {"items": {"type": "array",
                                     "items": {"$ref": "#/components/schemas/AdminSession"}},
                           "total": {"type": "integer"}},
        },
        # ── 预约 ──
        "BookingItem": {
            "type": "object", "required": ["code", "name", "venue"],
            "properties": {
                "code": string, "name": string,
                "category": {"enum": ["indoor", "outdoor"]},
                "venue": string,
            },
        },
        "AdminBooking": {
            "type": "object", "required": ["id", "sessionId", "student", "status"],
            "properties": {
                "id": string, "sessionId": string,
                "student": {"$ref": "#/components/schemas/AdminStudent"},
                "credential": string, "status": string,
                "version": {"type": "integer"}, "checkedInAt": string,
                "items": {"type": "array", "items": {"$ref": "#/components/schemas/BookingItem"}},
                "itemCode": string, "itemName": string,
            },
        },
        "BookingPageQuery": {
            "allOf": [{"$ref": "#/components/schemas/PageQuery"}],
            "properties": {"sessionId": string,
                           "attendance": {"enum": ["all", "pending", "signed"]},
                           "itemCode": {"type": "string",
                                        "description": "项目编码（如 vital）、whole=仅旧整场预约、all=全部"},
                           "college": {"type": "string",
                                       "description": "仅学院账号：传别的学院会被拒绝并记审计"},
                           "campus": {"type": "string",
                                      "description": "学校账号按校区筛选（苏稽校区/海棠校区）；学院/签到员范围由账号固定"}},
        },
        "BookingPage": {
            "type": "object", "required": ["items", "total"],
            "properties": {
                "items": {"type": "array",
                          "items": {"$ref": "#/components/schemas/AdminBooking"}},
                "total": {"type": "integer"},
                "page": {"type": "integer"}, "pageSize": {"type": "integer"},
                "sessions": {"type": "array",
                             "items": {"$ref": "#/components/schemas/AdminSession"}},
            },
        },
        "ProjectUsageQuery": {
            "type": "object",
            "properties": {"date": {"type": "string", "format": "date"},
                           "project": {"type": "string", "description": "项目编码或 all"},
                           "campus": string,
                           "page": {"type": "integer"}, "pageSize": {"type": "integer"}},
        },
        "ProjectUsageRow": {
            "type": "object",
            "required": ["key", "date", "campus", "project", "projectName",
                         "quota", "occupied", "remaining", "checkedIn", "checkInRate"],
            "properties": {
                "key": string, "date": string, "campus": string,
                "project": string, "projectName": string,
                "quota": {"type": "integer"}, "occupied": {"type": "integer"},
                "remaining": {"type": "integer"}, "checkedIn": {"type": "integer"},
                "checkInRate": num_or_null,
            },
        },
        "ProjectUsageSummary": {
            "type": "object",
            "required": ["quota", "occupied", "remaining", "checkedIn", "checkInRate"],
            "properties": {
                "quota": {"type": "integer"}, "occupied": {"type": "integer"},
                "remaining": {"type": "integer"}, "checkedIn": {"type": "integer"},
                "checkInRate": num_or_null,
            },
        },
        "ProjectUsageResult": {
            "type": "object", "required": ["rows", "total", "page", "pageSize", "summary", "filters"],
            "properties": {
                "rows": {"type": "array", "items": {"$ref": "#/components/schemas/ProjectUsageRow"}},
                "total": {"type": "integer"}, "page": {"type": "integer"},
                "pageSize": {"type": "integer"},
                "summary": {"$ref": "#/components/schemas/ProjectUsageSummary"},
                "filters": {"type": "object", "properties": {
                    "dates": {"type": "array", "items": string},
                    "projects": {"type": "array", "items": {"type": "object",
                        "properties": {"code": string, "name": string}}},
                }},
            },
        },
        "CheckinExceptionInput": {
            "type": "object", "required": ["bookingId", "reason"],
            "properties": {"bookingId": string,
                           "reason": {"type": "string", "description": "异常原因，2—200 字"}},
        },
        "CheckinExceptionSaved": {
            "type": "object", "required": ["id", "bookingId", "sessionId", "reason", "createdAt"],
            "properties": {"id": string, "bookingId": string, "sessionId": string,
                           "reason": string, "createdAt": string},
        },
        "CheckinException": {
            "type": "object",
            "required": ["id", "bookingId", "sessionId", "reason", "createdAt", "student", "handledBy", "session"],
            "properties": {
                "id": string, "bookingId": string, "sessionId": string,
                "reason": string, "createdAt": string, "handledBy": string,
                "student": {"type": "object", "properties": {
                    "name": string, "studentNo": string, "college": string, "className": string}},
                "session": {"type": "object", "properties": {"title": string, "date": string}},
            },
        },
        "CheckinExceptionPageQuery": {
            "allOf": [{"$ref": "#/components/schemas/PageQuery"}],
            "properties": {"sessionId": string},
        },
        "CheckinExceptionPage": {
            "type": "object", "required": ["items", "total", "page", "pageSize"],
            "properties": {
                "items": {"type": "array", "items": {"$ref": "#/components/schemas/CheckinException"}},
                "total": {"type": "integer"}, "page": {"type": "integer"},
                "pageSize": {"type": "integer"},
            },
        },
        "MyReportPage": {
            "type": "object", "required": ["items", "total", "page", "pageSize"],
            "properties": {
                "items": {"type": "array",
                          "items": {"$ref": "#/components/schemas/FitnessReport"}},
                "total": {"type": "integer"},
                "page": {"type": "integer"}, "pageSize": {"type": "integer"},
            },
        },
        "MyBookingPage": {
            "type": "object", "required": ["items", "total"],
            "properties": {
                "items": {"type": "array",
                          "items": {"$ref": "#/components/schemas/Booking"}},
                "total": {"type": "integer"},
                "page": {"type": "integer"}, "pageSize": {"type": "integer"},
            },
        },
        "SlotItem": {
            "type": "object", "required": ["code", "name", "category", "venue", "capacity", "remaining"],
            "properties": {
                "code": string, "name": string,
                "category": {"enum": ["indoor", "outdoor"]},
                "venue": string, "capacity": {"type": "integer"},
                "remaining": {"type": "integer"},
            },
        },
        "TestSlot": {
            "type": "object", "required": ["id", "date", "time", "remaining", "status"],
            "properties": {
                "id": string, "startAt": string, "endAt": string,
                "cancelUntil": string, "roundId": string,
                "date": string, "time": string, "location": string,
                "remaining": {"type": "integer"}, "capacity": {"type": "integer"},
                "status": {"enum": ["open", "full", "closed", "paused"]},
                "statusText": string, "bookingDeadline": string, "checkInDeadline": string,
                "items": {"type": "array", "items": {"$ref": "#/components/schemas/SlotItem"},
                          "description": "项目场次返回本人性别可预约的项目及各自场地；旧整场场次没有此字段"},
            },
        },
        "Booking": {
            "type": "object", "required": ["id", "slotId", "status"],
            "properties": {
                "id": string, "slotId": string, "roundName": string,
                "date": string, "time": string, "location": string,
                "status": string, "statusText": string, "credential": string,
                "notice": string,
                "items": {"type": "array", "items": {"$ref": "#/components/schemas/BookingItem"},
                          "description": "本次预约项目及各自场地；旧整场预约没有此字段"},
                "actions": {"type": "object", "properties": {
                    "cancel": {"type": "boolean"}, "reschedule": {"type": "boolean"},
                    "abandon": {"type": "boolean"}}},
            },
        },
        "MutationContext": {
            "type": "object", "required": ["requestId"],
            "properties": {"requestId": string_ref_required()},
        },
        "BookingInput": {
            "type": "object", "required": ["slotId", "requestId"],
            "properties": {"slotId": string, "requestId": string_ref_required(),
                           "itemCodes": {"type": "array", "items": {"enum": ["height", "weight", "vital", "jump", "reach",
                                                                                 "situp", "pullup", "sprint", "run800", "run1000"]},
                                         "minItems": 1, "maxItems": 10,
                                         "description": "项目场次必填：本人所选项目（按性别过滤）；旧整场场次不传"},
                           "retestReportId": {"type": "string", "format": "uuid",
                               "description": "补测预约（#76）：补测场次必填，指向本人已发布的原成绩报告（成绩页补考入口带入）；普通场次不可传。补测预约不限次数、与原预约可共存，不支持改约"}},
        },
        "BookingChange": {
            "type": "object", "required": ["slotId", "bookingId", "requestId"],
            "properties": {"slotId": string, "bookingId": string, "requestId": string_ref_required()},
        },
        # ── 学生分页 ──
        "StudentPageQuery": {
            "allOf": [{"$ref": "#/components/schemas/PageQuery"}],
            "properties": {"college": string},
        },
        "StudentPage": {
            "type": "object", "required": ["items", "total"],
            "properties": {
                "items": {"type": "array",
                          "items": {"$ref": "#/components/schemas/AdminStudent"}},
                "total": {"type": "integer"},
                "colleges": {"type": "array", "items": string},
            },
        },
        # ── 成绩 ──
        "TestItem": {
            "type": "object", "required": ["id", "name", "status"],
            "properties": {
                "id": string, "name": string, "unit": string,
                "value": num_or_null, "score": num_or_null,
                "status": {"enum": ["measured", "missing", "exempt", "pending"]},
                "statusText": string,
                "scoreSource": {"enum": ["school_review"]},
                "reviewReason": string, "reviewBonus": {"type": "number"},
            },
        },
        "FitnessReport": {
            "type": "object", "required": ["id", "grade", "items"],
            "properties": {
                "id": string, "academicYear": string, "batch": string,
                "date": string, "totalScore": num_or_null, "grade": string,
                "updatedAt": string,
                "source": {"enum": ["import", "exempt"]},
                "scoringVersion": string,
                "sex": {"enum": ["male", "female"]},
                "collegeYear": {"enum": [1, 2, 3, 4]},
                "items": {"type": "array",
                          "items": {"$ref": "#/components/schemas/TestItem"}},
                "retest": {"$ref": "#/components/schemas/RetestEligibility"},
            },
        },
        "RetestEligibility": {
            "type": "object", "required": ["status", "reasonText"],
            "properties": {
                "status": {"enum": ["eligible", "pending", "no_session", "closed", "ineligible"],
                           "description": "补考资格五态（#76）：eligible 可预约；pending 待补测；no_session 暂无可约补测场次；closed 本轮补测已结束（隐藏入口）；ineligible 不参加补考（免测/未挂轮次）。不按成绩卡资格"},
                "reasonText": string,
                "pendingBookingId": {"type": "string", "format": "uuid",
                                     "description": "pending 时对应的有效补测预约 id"},
            },
        },
        "ResultRecord": {
            "type": "object", "required": ["student", "report"],
            "properties": {
                "student": {"$ref": "#/components/schemas/AdminStudent"},
                "report": {"$ref": "#/components/schemas/FitnessReport"},
            },
        },
        "ResultBatch": {
            "type": "object", "required": ["id", "name", "published", "records"],
            "properties": {
                "id": string, "name": string, "academicYear": string, "date": string,
                "published": {"type": "boolean"}, "version": {"type": "integer"},
                "records": {"type": "array",
                            "items": {"$ref": "#/components/schemas/ResultRecord"}},
                "recordCount": {"type": "integer"},
                "kind": {"enum": ["import", "exempt", "retest"],
                         "description": "批次类型（#76）：retest=补测成绩，发布时覆盖同一学生同轮次原成绩并自动写修订历史，补测批次本身不进入学生成绩/统计"},
            },
        },
        "BatchPageQuery": {
            "allOf": [{"$ref": "#/components/schemas/PageQuery"}],
            "properties": {"published": {"type": "boolean"}},
        },
        "BatchPage": {
            "type": "object", "required": ["items", "total"],
            "properties": {
                "items": {"type": "array",
                          "items": {"$ref": "#/components/schemas/ResultBatch"}},
                "total": {"type": "integer"},
            },
        },
        "ImportMeta": {
            "type": "object", "required": ["name", "academicYear", "date"],
            "properties": {"roundId": string, "name": string,
                           "academicYear": string,
                           "date": {"type": "string", "format": "date"},
                           "kind": {"enum": ["import", "retest"],
                                    "description": "成绩类型（#76）：import 普通成绩（默认）；retest 补测成绩——预览时校验该轮次有已发布原成绩，发布时覆盖原成绩并写修订历史"}},
        },
        "ImportRow": {
            "type": "object", "required": ["line", "studentNo", "name", "errors"],
            "properties": {
                "line": {"type": "integer"}, "studentNo": string, "name": string,
                "errors": {"type": "array", "items": string},
                "record": {"oneOf": [{"$ref": "#/components/schemas/ResultRecord"},
                                     {"type": "null"}]},
            },
        },
        "ImportPreview": {
            "type": "object", "required": ["token", "rows", "valid", "invalid"],
            "properties": {
                "token": string,
                "rows": {"type": "array",
                         "items": {"$ref": "#/components/schemas/ImportRow"}},
                "valid": {"type": "integer"}, "invalid": {"type": "integer"},
            },
        },
        "ReportRevisionInput": {
            "type": "object", "required": ["reportId", "batchVersion", "reason", "items"],
            "properties": {
                "reportId": string, "batchVersion": {"type": "integer"}, "reason": string,
                "items": {"type": "array", "items": {
                    "type": "object", "required": ["id", "status"],
                    "properties": {
                        "id": string,
                        "status": {"enum": ["measured", "missing", "exempt", "pending"]},
                        "value": num_or_null,
                        "review": {"type": "object", "properties": {
                            "score": {"type": "number"}, "bonus": {"type": "number"}}},
                    },
                }},
            },
        },
        "ReportRevision": {
            "type": "object", "required": ["id", "reportId", "reason"],
            "properties": {
                "id": string, "reportId": string, "actorId": string, "reason": string,
                "occurredAt": string,
                "before": {"$ref": "#/components/schemas/FitnessReport"},
                "after": {"$ref": "#/components/schemas/FitnessReport"},
                "source": {"enum": ["revise", "retest"],
                           "description": "修订来源（#76）：revise 人工修订；retest 补测成绩发布自动覆盖"},
            },
        },
        "RetestCoverageQuery": {
            "allOf": [{"$ref": "#/components/schemas/PageQuery"}],
            "properties": {"date": {"type": "string", "format": "date"},
                           "project": string, "search": string, "college": string},
        },
        "RetestCoverageChange": {
            "type": "object", "required": ["code", "name"],
            "properties": {"code": string, "name": string,
                           "beforeValue": num_or_null, "afterValue": num_or_null,
                           "beforeScore": num_or_null, "afterScore": num_or_null,
                           "beforeStatus": string, "afterStatus": string},
        },
        "RetestCoverageRow": {
            "type": "object", "required": ["id", "reportId", "occurredAt", "actor", "reason", "student", "changed"],
            "properties": {
                "id": string, "reportId": string, "occurredAt": string, "actor": string,
                "reason": string, "batchName": string,
                "student": {"type": "object", "properties": {"id": string, "name": string, "studentNo": string,
                                                             "college": string, "className": string}},
                "date": {"type": "string", "format": "date"}, "testDate": string,
                "totalBefore": num_or_null, "totalAfter": num_or_null,
                "gradeBefore": string, "gradeAfter": string,
                "changed": {"type": "array", "items": {"$ref": "#/components/schemas/RetestCoverageChange"}},
            },
        },
        "RetestCoveragePage": {
            "type": "object", "required": ["items", "total", "page", "pageSize", "filters"],
            "properties": {
                "items": {"type": "array", "items": {"$ref": "#/components/schemas/RetestCoverageRow"}},
                "total": {"type": "integer"}, "page": {"type": "integer"}, "pageSize": {"type": "integer"},
                "filters": {"type": "object", "properties": {
                    "dates": {"type": "array", "items": string},
                    "projects": {"type": "array", "items": {"type": "object",
                        "properties": {"code": string, "name": string}}},
                }},
            },
        },
        "Round": {
            "type": "object", "required": ["id", "name", "sequence"],
            "properties": {"id": string, "name": string, "academicYear": string,
                           "sequence": {"enum": [1, 2]}},
        },
        "CleanupCounts": {
            "type": "object",
            "properties": {"importJobs": {"type": "integer"},
                           "importRows": {"type": "integer"},
                           "idempotencyRequests": {"type": "integer"}},
        },
        "Overview": {
            "type": "object",
            "required": ["day", "booked", "login", "pending", "pendingBatches"],
            "properties": {
                "day": string, "booked": {"type": "integer"},
                "signed": {"type": "integer"}, "pending": {"type": "integer"},
                "pendingBatches": {"type": "integer"},
                "sessions": {"type": "array",
                             "items": {"$ref": "#/components/schemas/AdminSession"}},
                "colleges": {"type": "array", "items": {
                    "type": "object", "properties": {
                        "name": string, "count": {"type": "integer"}}}},
            },
        },
        # ── 免测 ──
        "ExemptRoundOption": {
            "type": "object", "required": ["roundId", "roundName"],
            "properties": {
                "roundId": string, "roundName": string, "academicYear": string,
                "sequence": {"enum": [1, 2]}, "grade": {"type": "integer"},
                "hasReport": {"type": "boolean"},
                "reviewWindowOpen": {"type": "boolean"},
                "existingStatus": {"type": ["string", "null"]},
            },
        },
        "ExemptAttachment": {
            "type": "object", "required": ["id", "fileName", "mime"],
            "properties": {
                "id": string, "fileName": string,
                "mime": {"enum": ["application/pdf", "image/jpeg", "image/png"]},
                "sizeBytes": {"type": "integer"}, "kind": {"enum": ["pdf", "image"]},
                "url": string,
            },
        },
        "ExemptApplication": {
            "type": "object", "required": ["id", "studentNo", "status"],
            "properties": {
                "id": string, "studentId": string, "studentNo": string,
                "studentName": string, "college": string, "className": string,
                "roundId": string, "roundName": string, "academicYear": string,
                "reasonCode": {"enum": ["injury", "disability", "physiological", "other"]},
                "reasonText": string,
                "status": {"enum": ["pending", "pending_school", "approved", "rejected", "withdrawn"]},
                "statusText": string, "reviewReason": string, "collegeReviewReason": string, "reviewerName": string,
                "reviewedAt": {"type": ["string", "null"]}, "submittedAt": string,
                "version": {"type": "integer"},
                "attachments": {"type": "array",
                                "items": {"$ref": "#/components/schemas/ExemptAttachment"}},
            },
        },
        "ExemptPageQuery": {
            "allOf": [{"$ref": "#/components/schemas/PageQuery"}],
            "properties": {"status": {"enum": ["pending", "pending_school", "approved", "rejected", "withdrawn", "all"]}},
        },
        "ExemptPage": {
            "type": "object", "required": ["items", "total", "pendingTotal"],
            "properties": {
                "items": {"type": "array",
                          "items": {"$ref": "#/components/schemas/ExemptApplication"}},
                "total": {"type": "integer"}, "page": {"type": "integer"},
                "pageSize": {"type": "integer"}, "pendingTotal": {"type": "integer"},
            },
        },
        "ExemptSubmitInput": {
            "type": "object", "required": ["roundId", "reasonCode", "reasonText", "attachments"],
            "properties": {
                "roundId": string,
                "reasonCode": {"enum": ["injury", "disability", "physiological", "other"]},
                "reasonText": string,
                "attachments": {"type": "array", "items": {"type": "object"}},
                "previousApplicationId": S(format="uuid", description="本人最近一次被驳回的同轮次申请"),
                "retainedAttachmentIds": {"type": "array", "items": S(format="uuid")},
            },
        },
        "ExemptWithdrawInput": {
            "type": "object", "required": ["id", "version"],
            "properties": {"id": string,
                           "version": {"type": "integer", "description": "当前版本号（乐观锁）"}},
        },
        "ExemptReviewInput": {
            "type": "object", "required": ["id", "approve", "reason", "version"],
            "properties": {"id": string, "approve": {"type": "boolean"},
                           "reason": string,
                           "version": {"type": "integer", "description": "当前版本号（乐观锁）"}},
        },
        # ── 分析 ──
        "AnalysisItem": {
            "type": "object", "required": ["name", "status", "score", "tier"],
            "properties": {
                "name": string,
                "status": {"enum": ["measured", "missing", "exempt", "pending"]},
                "statusText": string, "valueText": string,
                "score": num_or_null, "tier": string,
            },
        },
        "DimensionScore": {
            "type": "object", "required": ["name", "mine"],
            "properties": {"name": string, "mine": {"type": "number"},
                           "peer": num_or_null},
        },
        "HistoryPoint": {
            "type": "object", "required": ["date"],
            "properties": {"date": string, "score": num_or_null, "grade": string},
        },
        "ItemTrend": {
            "type": "object", "required": ["name", "points"],
            "properties": {"name": string,
                           "points": {"type": "array",
                                      "items": {"$ref": "#/components/schemas/HistoryPoint"}}},
        },
        "MyAnalysis": {
            "type": "object",
            "required": ["date", "grade", "totalScore", "dimensions", "items",
                         "history", "itemTrends"],
            "properties": {
                "date": string, "batch": string, "sex": {"enum": ["男", "女"]},
                "collegeYear": {"type": ["integer", "null"]},
                "totalScore": num_or_null, "grade": string,
                "beatPercent": num_or_null,
                "dimensions": {"type": "array",
                               "items": {"$ref": "#/components/schemas/DimensionScore"}},
                "items": {"type": "array",
                          "items": {"$ref": "#/components/schemas/AnalysisItem"}},
                "history": {"type": "array",
                            "items": {"$ref": "#/components/schemas/HistoryPoint"}},
                "itemTrends": {"type": "array",
                               "items": {"$ref": "#/components/schemas/ItemTrend"}},
            },
        },
        "ShortItem": {
            "type": "object", "required": ["item", "score", "severity"],
            "properties": {"item": string, "value": num_or_null,
                           "score": {"type": "number"}, "severity": string,
                           "peerAvg": num_or_null},
        },
        "PlanDay": {
            "type": "object", "required": ["week", "day", "item", "actions"],
            "properties": {
                "week": {"type": "integer"}, "day": {"type": "integer"},
                "item": string, "severity": string,
                "minutes": {"type": "integer"}, "setsAdd": {"type": "integer"},
                "actions": {"type": "array", "items": string},
                "tip": string, "note": string,
            },
        },
        "PlanWeek": {
            "type": "object", "required": ["week", "stage", "days"],
            "properties": {
                "week": {"type": "integer"}, "stage": string, "stageNote": string,
                "setsAdd": {"type": "integer"},
                "days": {"type": "array",
                         "items": {"$ref": "#/components/schemas/PlanDay"}},
            },
        },
        "MyAdvice": {
            "type": "object", "required": ["focus", "shorts", "weaks", "weeks"],
            "properties": {
                "status": {"enum": ["ready", "incomplete", "exempt"]},
                "focus": {"type": "array", "items": string},
                "shorts": {"type": "array",
                           "items": {"$ref": "#/components/schemas/ShortItem"}},
                "weaks": {"type": "array",
                          "items": {"$ref": "#/components/schemas/ShortItem"}},
                "weeks": {"type": "array",
                          "items": {"$ref": "#/components/schemas/PlanWeek"}},
                "note": string, "disclaimer": string,
            },
        },
    }
    return sch


# ══════════════════════════════════════════════════════════════
#  组装
# ══════════════════════════════════════════════════════════════
GROUPS = ["auth", "admin", "checkin", "appointment", "fitness"]

GROUP_INFO = {
    "auth": ("身份与账号", "登录、令牌刷新、账号管理、代入查看"),
    "admin": ("管理端", "场次、预约、学生、成绩导入发布、复核改分、免测审核、轮次"),
    "checkin": ("现场签到", "按凭证找人、签到/取消、场次与预约查询"),
    "appointment": ("学生预约", "场次浏览、预约/改约/取消/退约、免测申请"),
    "fitness": ("成绩与建议", "学生本人成绩、数据分析、运动建议"),
}


def build():
    components = schemas()

    # 每个 group 一个 path：POST /{group}
    paths = {}
    for g in GROUPS:
        acts = [a for a in ACTIONS if a["group"] == g]
        if not acts:
            continue
        title, _ = GROUP_INFO[g]
        x_actions = []
        for a in acts:
            item = {
                "action": a["action"],
                "summary": a["desc"],
                "role": a["role"] or "login",
                "args": a["args"],
            }
            if a["ret"] is not None:
                item["returns"] = a["ret"]
            if a["sample"]:
                item["sample"] = a["sample"]
            x_actions.append(item)

        paths["/" + g] = {
            "post": {
                "tags": [title],
                "summary": f"{title}（{len(acts)} 个 action）",
                "description": (
                    f"{GROUP_INFO[g][1]}\n\n"
                    f"请求体 `action` 取值见 `x-actions`；`args` 是位置参数数组。\n\n"
                    f"响应统一为 `{{success:true,data}}` 或 `{{success:false,error}}`，"
                    f"**HTTP 状态码恒为 200**（鉴权失败也是 200，错误码在 body 里）。"
                ),
                "operationId": g + "_dispatch",
                "security": [{"bearerAuth": []}] if g != "auth" else [],
                "requestBody": {
                    "required": True,
                    "content": {"application/json": {"schema": {
                        "type": "object",
                        "required": ["action"],
                        "properties": {
                            "action": {"type": "string",
                                       "enum": [a["action"] for a in acts]},
                            "args": {"type": "array", "items": {}},
                            "accessToken": string_ref(),
                            "impersonationId": string_ref(),
                        },
                    }}},
                },
                "responses": {
                    "200": {
                        "description": "统一信封（成功或业务错误都是 200）",
                        "content": {"application/json": {"schema": {
                            "oneOf": [
                                {"$ref": "#/components/schemas/ApiSuccess"},
                                {"$ref": "#/components/schemas/ApiError"},
                            ],
                        }}},
                    },
                },
                "x-actions": x_actions,
            },
        }

    spec = {
        "openapi": "3.1.0",
        "info": {
            "title": "学生体质健康管理系统 · 云函数 HTTP 接口",
            "version": "1.0.0",
            "description": (
                "由 `cloudfunctions/backend/index.ts` 的 dispatch 分支整理而来。\n\n"
                "**调用方式**：`POST /{function}`，body 为 `{action, args}`，"
                "header 带 `authorization: Bearer <accessToken>`。\n\n"
                "**信封约定**：成功 `{success:true,data}`；失败 "
                "`{success:false,error:{code,message}}`。HTTP 状态码恒为 200。\n\n"
                "**错误码**：`UNAUTHENTICATED`（未登录/令牌失效）、"
                "`FORBIDDEN`（无权限）、`NOT_FOUND`、`CONFLICT`（版本冲突/状态不允许）、"
                "`INVALID_ARGUMENT`、`BACKEND_NOT_CONFIGURED`。\n\n"
                "**版本号**：写操作多数要求传当前 `version`，不匹配返回 `CONFLICT`，"
                "用于乐观锁防并发覆盖。"
            ),
        },
        "servers": [
            {"url": "http://127.0.0.1:8787", "description": "本地 mock（E:\\C++\\mock-backend）"},
            {"url": "https://<你的云函数域名>", "description": "线上（部署后填）"},
        ],
        "tags": [{"name": GROUP_INFO[g][0], "description": GROUP_INFO[g][1]} for g in GROUPS],
        "components": {
            "securitySchemes": {
                "bearerAuth": {"type": "http", "scheme": "bearer",
                               "bearerFormat": "opaque"},
            },
            "schemas": components,
        },
        "paths": paths,
    }
    return spec


def string_ref():
    return {"type": "string"}


def string_ref_required():
    """幂等用的 requestId"""
    return {"type": "string", "description": "幂等键，同一次操作重放不会重复扣减"}


def render_markdown(spec):
    lines = []
    lines.append("# 云函数接口清单")
    lines.append("")
    lines.append("> 本文件由 `openapi/build_spec.py` 自动生成，不要手改。")
    lines.append("")
    lines.append("调用方式是 `POST /{function}`，body 传 `{action, args}`，"
                 "header 带 `authorization: Bearer <accessToken>`。")
    lines.append("")
    lines.append("响应统一信封：成功 `{success:true, data}`，"
                 "失败 `{success:false, error:{code,message}}`；"
                 "**HTTP 状态码恒为 200**。")
    lines.append("")
    lines.append("---")
    lines.append("")
    total = 0
    for g in GROUPS:
        acts = [a for a in ACTIONS if a["group"] == g]
        if not acts:
            continue
        total += len(acts)
        title, sub = GROUP_INFO[g]
        lines.append("## %s `POST /%s`（%d 个 action）" % (title, g, len(acts)))
        lines.append("")
        lines.append(sub)
        lines.append("")
        lines.append("| action | 说明 | args | 权限 |")
        lines.append("| --- | --- | --- | --- |")
        for a in acts:
            args = "、".join(_arg_text(x) for x in a["args"]) or "—"
            role = {"": "登录", "public": "无需登录", "login": "登录",
                    "admin": "管理员", "super": "超级管理员",
                    "staff": "签到员", "student": "学生"}.get(a["role"], a["role"])
            lines.append("| `%s` | %s | %s | %s |"
                         % (a["action"], a["desc"].replace("|", "\\|"), args, role))
        lines.append("")
    lines.append("---")
    lines.append("")
    lines.append("合计 **%d** 个 action。" % total)
    lines.append("")
    return "\n".join(lines)


def _arg_text(sch):
    if "$ref" in sch:
        return "`%s`" % sch["$ref"].split("/")[-1]
    t = sch.get("type")
    if isinstance(t, list):
        t = "/".join(t)
    extra = ""
    if "enum" in sch:
        extra = " (" + "\\|".join(str(x) for x in sch["enum"]) + ")"
    return "`%s`%s" % (t or "any", extra)


def main():
    spec = build()
    out_json = os.path.join(HERE, "openapi.json")
    with io.open(out_json, "w", encoding="utf-8", newline="\n") as fp:
        json.dump(spec, fp, ensure_ascii=False, indent=2)

    out_md = os.path.join(HERE, "接口清单.md")
    with io.open(out_md, "w", encoding="utf-8", newline="\n") as fp:
        fp.write(render_markdown(spec))

    n_act = len(ACTIONS)
    n_sch = len(spec["components"]["schemas"])
    print("  √ openapi.json    %.1f KB · %d 个 path · %d 个 action · %d 个 schema"
          % (os.path.getsize(out_json) / 1024, len(spec["paths"]), n_act, n_sch))
    print("  √ 接口清单.md      %.1f KB" % (os.path.getsize(out_md) / 1024))


if __name__ == "__main__":
    main()
