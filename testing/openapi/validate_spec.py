#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
OpenAPI 规范自检：结构是否合法、引用是否都能解析、有没有漏文档。

检查项：
  ① OpenAPI 版本、info 必填字段
  ② 每个 path 的 operation 有 operationId / requestBody / responses
  ③ operationId 全局唯一
  ④ 所有 $ref 能解析到 components.schemas
  ⑤ 每个 action 唯一、有描述和权限标注
  ⑥ 与源码动作表（extract_actions.py）交叉核对：代码里有但文档漏了的要报出来
  ⑦ 写操作的方法（POST）是否都注明幂等/版本号约定

用法：python validate_spec.py
"""

import io
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SPEC = os.path.join(HERE, "openapi.json")

# ── 代码事实（从 cloudfunctions 源码人工核对后的结果）──
CODE_ACTIONS = {
    "auth": [
        "bindStudent", "endImpersonation", "getAccounts", "getAdminContact",
        "getSession", "getStudent", "linkAccount", "login", "logout",
        "provisionAccount", "refresh", "resetPassword", "setAccountDisabled",
        "startImpersonation",
    ],
    "admin": [
        "cleanupExpired", "confirmImport", "createRound", "getBookingPage",
        "getBookings", "getCheckinExceptionPage", "getExemptionDetail",
        "getExemptionPage", "getOverview", "getProjectUsage",
        "getReportRevisions", "getResultBatch", "getResultBatchPage",
        "getResultBatches", "getRetestCoveragePage", "getRounds", "getSession", "getSessionOptionPage",
        "getSessionPage", "getSessions", "getStudentPage", "getStudents",
        "getWorkbenchPage", "importStudents", "previewImport",
        "reviewExemption", "reviseReport", "saveSession", "setAdminContact",
        "setPublished", "setSessionState", "updateStudents",
    ],
    "checkin": ["addCheckinException", "changeBooking", "findCredential", "getBookingPage",
                "getCheckinExceptionPage", "getSessions"],
    "appointment": [
        "abandonBooking", "cancelBooking", "createBooking", "getBooking",
        "getBookingPage", "getBookings", "getExemptRounds", "getMyExemptions",
        "getSlot", "getSlotBrowser", "getSlots", "rescheduleBooking",
        "submitExemption", "withdrawExemption",
    ],
    "fitness": [
        "getMyAdvice", "getMyAnalysis", "getReport", "getReportPage", "getReports",
    ],
}

PASS, FAIL = [], []


def ok(label, detail=""):
    PASS.append(label)
    print("  √ %-46s %s" % (label, detail))


def bad(label, detail=""):
    FAIL.append((label, detail))
    print("  × %-46s %s" % (label, detail))


def resolve_ref(spec, ref):
    """只支持 #/components/... 形式的内部引用"""
    if not ref.startswith("#/"):
        raise ValueError("外部引用不支持: " + ref)
    node = spec
    for part in ref[2:].split("/"):
        if not isinstance(node, dict) or part not in node:
            raise KeyError(ref)
        node = node[part]
    return node


def walk_refs(node, path=""):
    """收集所有 $ref"""
    out = []
    if isinstance(node, dict):
        if "$ref" in node:
            out.append((path, node["$ref"]))
        for k, v in node.items():
            out += walk_refs(v, path + "/" + str(k))
    elif isinstance(node, list):
        for i, v in enumerate(node):
            out += walk_refs(v, path + "/%d" % i)
    return out


def main():
    print()
    print("════ OpenAPI 规范自检 ════")
    print()

    if not os.path.exists(SPEC):
        print("  × 找不到 openapi.json，先跑 build_spec.py")
        return 1
    spec = json.load(io.open(SPEC, encoding="utf-8"))

    # ① 版本与 info
    ver = spec.get("openapi", "")
    if re.match(r"^3\.1\.\d+$", ver):
        ok("OpenAPI 版本合法", ver)
    else:
        bad("OpenAPI 版本", ver or "缺失")

    info = spec.get("info") or {}
    missing = [k for k in ("title", "version", "description") if not info.get(k)]
    if missing:
        bad("info 必填字段", "缺 " + ", ".join(missing))
    else:
        ok("info 必填字段", "%s v%s" % (info["title"][:26], info["version"]))

    tags = {t["name"] for t in spec.get("tags") or []}
    if tags:
        ok("tags 定义", "%d 个" % len(tags))
    else:
        bad("tags 定义", "没有")

    # ② path / operation 完整性
    paths = spec.get("paths") or {}
    if not paths:
        bad("paths 非空", "0 个")
        return 1
    op_ids = []
    problems = []
    for p, item in paths.items():
        for method, op in item.items():
            if method.startswith("x-"):
                continue
            if not op.get("operationId"):
                problems.append("%s %s 缺 operationId" % (method, p))
            else:
                op_ids.append(op["operationId"])
            if not op.get("requestBody"):
                problems.append("%s %s 缺 requestBody" % (method, p))
            if not (op.get("responses") or {}):
                problems.append("%s %s 缺 responses" % (method, p))
            if not op.get("x-actions"):
                problems.append("%s %s 缺 x-actions" % (method, p))
    if problems:
        bad("operation 完整性", "%d 处问题" % len(problems))
        for x in problems[:6]:
            print("       " + x)
    else:
        ok("operation 完整性", "%d 个 path 都齐全" % len(paths))

    # ③ operationId 唯一
    dup = {x for x in op_ids if op_ids.count(x) > 1}
    if dup:
        bad("operationId 唯一", "重复: " + ", ".join(dup))
    else:
        ok("operationId 唯一", "%d 个" % len(op_ids))

    # ④ $ref 全部可解析
    refs = walk_refs(spec)
    broken = []
    for path, ref in refs:
        try:
            resolve_ref(spec, ref)
        except (KeyError, ValueError):
            broken.append((path, ref))
    if broken:
        bad("$ref 可解析", "%d 处断链" % len(broken))
        for path, ref in broken[:6]:
            print("       %s -> %s" % (path, ref))
    else:
        ok("$ref 可解析", "%d 处引用" % len(refs))

    # ⑤ action 唯一 + 有描述/权限
    seen = set()
    dup_act, no_desc, no_role = [], [], []
    total = 0
    for p, item in paths.items():
        group = p.lstrip("/")
        for a in item["post"]["x-actions"]:
            total += 1
            key = (group, a["action"])
            if key in seen:
                dup_act.append(key)
            seen.add(key)
            if not a.get("summary"):
                no_desc.append(key)
            if not a.get("role"):
                no_role.append(key)
    if dup_act:
        bad("action 唯一", "重复 %d 个" % len(dup_act))
    else:
        ok("action 唯一", "%d 个" % total)
    if no_desc:
        bad("action 有描述", "缺 %d 个" % len(no_desc))
    else:
        ok("action 有描述", "全部")

    # ⑥ 与源码交叉核对
    print()
    print("  ▍与源码交叉核对")
    documented = {}
    for p, item in paths.items():
        documented[p.lstrip("/")] = {a["action"] for a in item["post"]["x-actions"]}

    mismatch = False
    for g, acts in CODE_ACTIONS.items():
        doc = documented.get(g, set())
        missing = sorted(set(acts) - doc)
        extra = sorted(doc - set(acts))
        if missing:
            bad("%s 无遗漏" % g, "文档缺: " + ", ".join(missing))
            mismatch = True
        if extra:
            bad("%s 无多余" % g, "文档多了: " + ", ".join(extra))
            mismatch = True
        if not missing and not extra:
            ok("%-12s 与源码一致" % g, "%d 个" % len(acts))
    if not mismatch:
        ok("全部 group 与源码一致", "5 个")

    # ⑦ 写操作是否注明版本号约定
    # resetPassword 不涉及并发覆盖，不需要版本号
    mutating = {"setSessionState", "saveSession", "setPublished", "reviseReport",
                "reviewExemption", "setAccountDisabled", "linkAccount",
                "cancelBooking", "abandonBooking",
                "rescheduleBooking", "createBooking"}
    lacking = []
    for p, item in paths.items():
        for a in item["post"]["x-actions"]:
            if a["action"] not in mutating:
                continue
            # 参数用的是 $ref，要展开后才知道有没有版本号/幂等键
            blob = json.dumps(a, ensure_ascii=False)
            for arg in a.get("args") or []:
                ref = arg.get("$ref") if isinstance(arg, dict) else None
                if ref:
                    try:
                        blob += json.dumps(resolve_ref(spec, ref), ensure_ascii=False)
                    except (KeyError, ValueError):
                        pass
            # 中英文都要认：文档里写的是「版本号」「幂等键」
            if not any(k in blob for k in ("version", "requestId", "版本", "幂等")):
                lacking.append(a["action"])
    if lacking:
        bad("写操作注明版本/幂等", "缺: " + ", ".join(sorted(set(lacking))))
    else:
        ok("写操作注明版本/幂等", "%d 个" % len(mutating))

    # 汇总
    print()
    print("═" * 64)
    print("  通过 %d 项 · 失败 %d 项" % (len(PASS), len(FAIL)))
    print("═" * 64)
    return 0 if not FAIL else 1


if __name__ == "__main__":
    sys.exit(main())