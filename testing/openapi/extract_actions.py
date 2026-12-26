#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""从云函数路由分支提取公开 action，用于检查 OpenAPI 覆盖率。"""

import json
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
BACKEND = HERE.parents[1] / "cloudfunctions" / "backend"
NAME = r"'([a-zA-Z]\w*)'"
ACTION_LIST = r"\[('\w+'(?:,\s*'\w+')*)\]\.includes\(action\)"


def actions_in(source):
    names = set(re.findall(r"(?:case\s+|action\s*===\s*)" + NAME, source))
    for values in re.findall(ACTION_LIST, source):
        names.update(re.findall(NAME, values))
    return names


def extract_actions():
    source = (BACKEND / "index.ts").read_text(encoding="utf-8")
    auth_head, dispatch = source.split("if(group==='auth'){", 1)
    auth, admin, appointment, fitness = re.split(
        r"}else if\(group==='(?:admin'\|\|group==='checkin|appointment|fitness)'\)\{",
        dispatch,
    )
    out = {
        "auth": actions_in(auth),
        "admin": actions_in((BACKEND / "admin.ts").read_text(encoding="utf-8")),
        "checkin": set(),
        "appointment": actions_in(appointment),
        "fitness": actions_in(fitness.split("}else bad('未知云函数')", 1)[0]),
    }
    # 顶层路由和签到子集。按每个 group 的条件分别提取，避免把共用分派函数的操作归错组。
    for line in (auth_head + admin).splitlines():
        for group, condition in re.findall(
            r"group==='(\w+)'&&(!?\['\w+'(?:,\s*'\w+')*\]\.includes\(action\)|action==='\w+')",
            line,
        ):
            out[group].update(actions_in(condition))
        shared_groups = re.search(r"\[('\w+',\s*'\w+')\]\.includes\(group\)&&", line)
        if shared_groups:
            for group in re.findall(NAME, shared_groups[1]):
                out[group].update(actions_in(line[shared_groups.end():]))
    return {group: sorted(actions) for group, actions in out.items()}


if __name__ == "__main__":
    (HERE / "actions.json").write_text(
        json.dumps(extract_actions(), ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
