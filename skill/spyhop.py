#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""spyhop（鲸瞰工作台）薄版命令行——/spyhop skill 的工具（PLAN §11.10 / D21、§13.1-1 / D22、§13.1-5 / D24、§13.1-10 / D30-1、0.2.0 P6）。

只读工具：全部走鲸瞰工作台内核的既有 HTTP API（GET、只读的 project/open 与只读零写入的
diff/affected），从不写仓。写类子命令按拍板面共四只（M3 R3a 派单流转 claim / submit 走引擎
显式写端点 POST /api/task/claim·submit 同一套守卫：写白名单/写锁/写前快照/事件追加；M3 R6b
会话采收 harvest 走 POST /api/inbox/submit 候选通道——只送候选进收件箱等人审，AI 不直写库；
0.2.0 P6 干活进度上报 progress 走 POST /api/events/progress——只往事件流记一条「改了哪些
文件+一句状态」的过程记录，不是完工证据）；spec 需求起草候选仍由宿主 agent 按 SKILL.md
起草指引自行 POST（脚本不代发）。标准库实现、零第三方依赖；Windows 下用 `python -X utf8` 运行。

用法：
    python -X utf8 spyhop.py status [--project 路径]
    python -X utf8 spyhop.py where_is <文件相对路径> [--project 路径]
    python -X utf8 spyhop.py context_pack <任务 id 或功能 id/名> [--project 路径]
    python -X utf8 spyhop.py research <需求文本或文档路径> [--project 路径]
    python -X utf8 spyhop.py open <功能 id/名 或 文件> [--project 路径]
    python -X utf8 spyhop.py claim <任务 id> [--claimant 标识] [--project 路径]
    python -X utf8 spyhop.py submit <任务 id> --evidence <清单文件> [--claimant 标识]
                                    [--timeout 秒] [--project 路径]
    python -X utf8 spyhop.py harvest <采收清单文件> [--title 候选标题] [--by 标识]
                                     [--project 路径]
    python -X utf8 spyhop.py progress <一句状态> [--files 文件1,文件2] [--task 任务 id]
                                      [--actor 标识] [--project 路径]

证据清单文件（submit 的 --evidence，纯文本，D31 三字段一组；# 开头是注释、空行分隔）：
    cmd: cargo test
    exit: 0
    note: 会话日志 line 12

采收清单文件（harvest 的参数，纯文本，D30-1 逐条目；# 开头是注释、空行分隔条目，
每条 kind: 开头定类型，字段一行一个；多值字段（mounts/planned/files/docs）用英文逗号分隔）：
    kind: decision
    title: 断供判定以批次号为唯一去重键
    mounts: feature:F1
    body: 断供窗口内只认批次号第一次出现，后续幂等丢弃。

    kind: pit
    title: 批次文件名大小写不敏感导致去重漏判
    state: 未修
    mounts: file:lib/radar.mjs
    why: 同名不同大小写漏判。
    how: 去重键 lower-case 后比对。

    kind: todo
    title: 给批次去重补一条体检命令
    type: 修复
    planned: F1
    files: lib/radar.mjs

进度上报（progress 的位置参数 = 一句状态；--files 逗号分隔可省、--task 关联工单可省、
--actor 署名可省缺省 agent）：
    python -X utf8 spyhop.py progress "去重逻辑改完了，开始补断言" --files lib/radar.mjs --task t1

公共选项：
    --url URL      内核地址（缺省按发现顺序：环境变量 ARCHMAP_KERNEL_URL →
                   $ARCHMAP_HOME/config.json 的 kernel_url → http://127.0.0.1:8791）
    --project 路径 项目根（缺省 = 当前工作目录；必须是绝对路径）

退出码：0 成功（含 submit 判定为「没全过」——那是引擎的如实结论，不是脚本错误）；
2 参数、清单格式或连接失败（附启动引导）。
"""
from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

TIMEOUT = 10  # 单请求超时（秒）；loopback 本地服务足够


# ---- 内核地址发现与只读 HTTP ----

def kernel_url(explicit: str | None) -> str:
    """发现顺序同 dsh 插件（PLAN D7）：env → $ARCHMAP_HOME/config.json → 缺省 8791。"""
    if explicit:
        return explicit.rstrip("/")
    env = os.environ.get("ARCHMAP_KERNEL_URL", "").strip()
    if env:
        return env.rstrip("/")
    home = os.environ.get("ARCHMAP_HOME", "").strip() or str(
        Path(os.environ.get("APPDATA", "")) / "archmap")
    cfg = Path(home) / "config.json"
    try:
        url = json.loads(cfg.read_text(encoding="utf-8")).get("kernel_url", "")
        if url:
            return str(url).rstrip("/")
    except (OSError, ValueError):
        pass
    return "http://127.0.0.1:8791"


class Api:
    """内核只读客户端。project/open 按契约从不写仓（写仓纪律 §3），属只读可用。"""

    def __init__(self, base: str) -> None:
        self.base = base

    def get(self, path: str) -> dict:
        req = urllib.request.Request(self.base + path, method="GET")
        return self._call(req)

    def post_open(self, project: str) -> dict:
        """POST /api/project/open——注册只读会话（open 本身从不写目标仓，契约 §3）。"""
        body = json.dumps({"path": project}).encode("utf-8")
        req = urllib.request.Request(
            self.base + "/api/project/open", data=body, method="POST",
            headers={"Content-Type": "application/json"})
        return self._call(req)

    def post_diff(self, project: str) -> dict:
        """POST /api/diff/affected——契约明示「只读零写入端点」（不进写白名单闸门），
        research 用它取当前工作区改动的受影响面（引用改动集的文件/功能）。任何失败由调用方兜底（如实标注）。"""
        body = json.dumps({"project": project}).encode("utf-8")
        req = urllib.request.Request(
            self.base + "/api/diff/affected", data=body, method="POST",
            headers={"Content-Type": "application/json"})
        return self._call(req)

    def post(self, path: str, body: dict) -> dict:
        """JSON POST（claim/submit 写类子命令用）：引擎显式写端点，错误经 _call 抛出。"""
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        req = urllib.request.Request(
            self.base + path, data=data, method="POST",
            headers={"Content-Type": "application/json"})
        return self._call(req)

    def _call(self, req: urllib.request.Request) -> dict:
        try:
            with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            try:
                err = json.loads(e.read().decode("utf-8")).get("error", {})
            except (ValueError, OSError):
                err = {}
            raise SystemExit(error_text(f"内核返回错误：{err.get('code', e.code)}——{err.get('message', '')}")) from e
        except (urllib.error.URLError, TimeoutError, OSError) as e:
            raise SystemExit(error_text(
                "连不上鲸瞰工作台的本地服务（{}：{}）。\n"
                "先启动鲸瞰工作台桌面版（Spyhop.exe）或独立内核 archmapd；"
                "服务不在缺省地址时用 --url 指明，或设环境变量 ARCHMAP_KERNEL_URL。".format(
                    type(e).__name__, e))) from e


def error_text(msg: str) -> str:
    return msg


def die(msg: str) -> "SystemExit":
    raise SystemExit(error_text(msg))


# ---- 输出助手（纯文本形态）----

def line(label: str, value: object = "") -> str:
    return f"{label}：{value}" if value != "" else f"{label}："


def section(title: str) -> str:
    return f"\n## {title}"


# ---- 公共参数解析 ----

def parse_args(argv: list[str], tool: str, file_arg: bool) -> tuple[str, str, str | None]:
    args = list(argv)
    url = None
    project = os.getcwd()
    positional: list[str] = []
    while args:
        a = args.pop(0)
        if a == "--url":
            url = args.pop(0) if args else None
            if not url:
                die("--url 缺少值")
        elif a == "--project":
            project = args.pop(0) if args else None
            if not project:
                die("--project 缺少值")
        elif a in ("-h", "--help"):
            print(__doc__)
            raise SystemExit(0)
        else:
            positional.append(a)
    if file_arg:
        if not positional:
            die(f"用法：spyhop.py {tool} <目标> [--project 路径]（目标必填）")
        return url or "", project, positional[0]
    return url or "", project, None


def open_project(api: Api, project: str) -> dict:
    if not Path(project).is_absolute():
        raise SystemExit(error_text(f"--project 必须是绝对路径（内核按项目根注册会话）：{project}"))
    opened = api.post_open(project)
    return opened


def pick_project_body(opened: dict) -> str:
    return str(opened.get("project") or "")


# ---- 工具 1：status 项目健康概览 ----

def cmd_status(api: Api, project: str, _: str | None) -> None:
    opened = open_project(api, project)
    key = pick_project_body(opened)
    q = urllib.parse.urlencode({"project": key})
    graph = api.get(f"/api/graph?{q}&layers=feature&detail=dir")
    features = graph.get("features", [])
    checks = api.get(f"/api/checks?{q}")
    inbox = api.get(f"/api/inbox?{q}")
    pits = api.get(f"/api/pits?{q}")
    mode = opened.get("mode", "readonly")
    out: list[str] = [f"鲸瞰工作台 · 项目健康概览：{Path(key).name}"]
    out.append(line("项目路径", key))
    out.append(line("项目档案", "已初始化（可读写档案）" if mode == "initialized" else "只读打开（还没有 .archmap/ 档案）"))
    out.append(line("功能数", len(features)))
    # 体检状态汇总（GET /api/checks 的 features[] 三态）。
    states = {"pass": 0, "stale": 0, "fail": 0}
    for f in checks.get("features", []):
        s = str(f.get("state", ""))
        if s in states:
            states[s] += 1
    configured = len(checks.get("features", []))
    if configured:
        out.append(line(
            "体检状态",
            f"通过 {states['pass']} · 待复检 {states['stale']} · 失败 {states['fail']}（共配置 {configured} 条体检命令）"))
        for f in checks.get("features", []):
            mark = {"pass": "[通过]", "stale": "[待复检]", "fail": "[失败]"}.get(str(f.get("state")), "[?]")
            out.append(f"  {mark} {f.get('feature')} {f.get('name')}")
    else:
        out.append(line("体检状态", "没有功能配置体检命令"))
    unc = graph.get("uncommitted")
    if unc is None:
        out.append(line("未提交", "——（非 git 仓，或 git 不可用）"))
    elif isinstance(unc, int) and unc > 0:
        out.append(line("未提交", f"{unc} 项改动还没有 git 提交（鲸瞰工作台不会自动提交，记得自行提交）"))
    else:
        out.append(line("未提交", "0 项（工作区干净）"))
    count = inbox.get("count", {})
    out.append(line("待分诊", f"{count.get('total', 0)} 项（候选 {count.get('candidates', 0)} · 待分诊任务 {count.get('triage', 0)}）"))
    unfixed = [p for p in pits.get("pits", []) if p.get("state") == "未修"]
    out.append(line("未修坑", f"{len(unfixed)} 条（坑库共 {len(pits.get('pits', []))} 条）"))
    for p in unfixed[:5]:
        out.append(f"  [未修] {p.get('id')} {p.get('title')}")
    if len(unfixed) > 5:
        out.append(f"  …还有 {len(unfixed) - 5} 条未修坑")
    print("\n".join(out))


# ---- 图数据助手（where_is / context_pack 共用）----

def graph_of(api: Api, key: str) -> dict:
    q = urllib.parse.urlencode({"project": key})
    return api.get(f"/api/graph?{q}&layers=feature,code&detail=file")


def edges_downstream(graph: dict, start_file: str) -> dict[str, int]:
    """改它会影响谁（与界面「影响」同语义，D34 方向反转定稿）：沿引用边**反向** BFS——
    import 边 from→to 表示 from 引用 to，改 to 波及 from；所以受影响面 = 沿「谁引用了我」
    一路上溯（直接或间接引用方）。只算静态引用边（import/mod；与内核 diff/界面亮灯同口径
    ——inject 是宿主注入补边且两端恒为 file→module，不参与文件间传播；动态调用不在推导
    范围），mount 边（功能→文件）不参与传播。
    返回 node key → 层数（1 = 直接引用方）。"""
    rev: dict[str, list[str]] = {}
    for e in graph.get("edges", []):
        kind = e.get("kind")
        if kind in ("import", "mod"):
            rev.setdefault(str(e.get("to")), []).append(str(e.get("from")))
    out: dict[str, int] = {}
    queue = [f"file:{start_file}"]
    out[f"file:{start_file}"] = 0
    depth = 0
    while queue:
        depth += 1
        nxt: list[str] = []
        for node in queue:
            for frm in rev.get(node, []):
                if frm not in out:
                    out[frm] = depth
                    nxt.append(frm)
        queue = nxt
    return out


def features_of(graph: dict) -> list[dict]:
    return list(graph.get("features", []))


# ---- 工具 2：where_is 文件定位与波及 ----

def cmd_where_is(api: Api, project: str, target: str | None) -> None:
    opened = open_project(api, project)
    key = pick_project_body(opened)
    graph = graph_of(api, key)
    rel = (target or "").replace("\\", "/")
    node_keys = {n.get("key") for n in graph.get("nodes", [])}
    if f"file:{rel}" not in node_keys:
        print(f"「{rel}」不在项目图里：它可能不存在、被剪枝排除，或是项目外的路径。")
        print("提示：用相对项目根的路径（如 lib/a.mjs）；图里没有的文件不参与波及推导。")
        return
    mounted_by = [f for f in features_of(graph) if rel in [x.replace("\\", "/") for x in f.get("files", [])]]
    print(f"鲸瞰工作台 · 文件定位：{rel}（项目 {Path(key).name}）")
    if mounted_by:
        for f in mounted_by:
            print(line("归属功能", f"{f.get('id')} {f.get('name')}"))
    else:
        print(line("归属功能", "没有（还未框选归属任何功能）"))
    downstream = edges_downstream(graph, rel)
    layers: dict[int, list[str]] = {}
    for node, d in downstream.items():
        if node == f"file:{rel}":
            continue
        if not node.startswith("file:"):
            continue
        layers.setdefault(d, []).append(node[len("file:"):])
    if not layers:
        print(line("波及清单", "没有文件引用它——改这个文件不会沿引用关系波及别的文件"))
    else:
        print(line("波及清单", f"{sum(len(v) for v in layers.values())} 个文件引用了它（直接或间接；层 = 一次引用为一层）"))
        for d in sorted(layers):
            for path in sorted(layers[d]):
                print(f"  {'  ' * (d - 1)}第 {d} 层 ← {path}")
    # 路上的坑：波及范围内文件所挂功能上的未修坑。
    affected_files = {f"file:{rel}"} | {f"file:{p}" for ds in layers.values() for p in ds}
    affected_features = {
        f.get("id"): f.get("name")
        for f in features_of(graph)
        if any(f"file:{x}" in affected_files for x in f.get("files", []))
    }
    pits = api.get(f"/api/pits?{urllib.parse.urlencode({'project': key})}")
    on_path = [
        p for p in pits.get("pits", [])
        if str(p.get("state")) == "未修" and any(
            (str(m).startswith("feature:") and str(m)[len("feature:"):] in affected_features)
            or (str(m) in {x[len('file:'):] for x in affected_files if x.startswith('file:')})
            for m in p.get("mounts", []))
    ]
    if not on_path:
        print(line("路上的坑", "没有未修的坑挡在路上"))
    else:
        print(line("路上的坑", f"{len(on_path)} 条未修坑在波及路径上"))
        for p in on_path:
            print(f"  [未修] {p.get('id')} {p.get('title')}（挂 {'、'.join(p.get('mounts', []))}）")


# ---- 工具 3：context_pack 任务/功能的纯文本上下文包 ----

def cmd_context_pack(api: Api, project: str, target: str | None) -> None:
    opened = open_project(api, project)
    key = pick_project_body(opened)
    q = urllib.parse.urlencode({"project": key})
    graph = graph_of(api, key)
    t = (target or "").strip()
    features = features_of(graph)
    feat = next((f for f in features if f.get("id") == t), None)
    if feat is None:
        feat = next((f for f in features if f.get("name") == t), None)
    if feat is not None:
        _emit_feature_pack(api, key, q, graph, feat)
        return
    tasks = api.get(f"/api/tasks?{q}").get("tasks", [])
    task = next((x for x in tasks if x.get("id") == t), None)
    if task is None:
        raise SystemExit(error_text(
            f"「{t}」既不是功能 id/名称，也不是任务 id——先用 status 看项目里有什么。"))
    _emit_task_pack(api, key, q, graph, task)


def _health_line(api: Api, q: str, feature_id: str) -> str:
    checks = api.get(f"/api/checks?{q}")
    for f in checks.get("features", []):
        if f.get("feature") == feature_id:
            mark = {"pass": "通过", "stale": "待复检（改动后没复检）", "fail": "最近体检失败",
                    "waived": "已豁免（有人看过放行，改动后会重新体检）"}.get(
                str(f.get("state")), str(f.get("state")))
            changed = f.get("changed") or []
            extra = f"；自上次通过以来改动：{'、'.join(changed)}" if changed else ""
            return f"{mark}{extra}"
    return "没配体检命令"


def _emit_feature_pack(api: Api, key: str, q: str, graph: dict, feat: dict) -> None:
    fid = str(feat.get("id"))
    files = [str(x) for x in feat.get("files", [])]
    print(f"鲸瞰工作台 · 上下文包：功能 {fid} {feat.get('name')}（项目 {Path(key).name}）")
    if feat.get("note"):
        print(line("备注", feat.get("note")))
    print(line("挂载文件", "、".join(files) if files else "（未挂文件）"))
    print(line("体检基线", _health_line(api, q, fid)))
    pits = api.get(f"/api/pits?{q}").get("pits", [])
    mine = [p for p in pits if any(
        str(m) in (f"feature:{fid}", fid) for m in p.get("mounts", []))]
    if mine:
        print(section("归属的坑"))
        for p in mine:
            print(f"  [{p.get('state')}] {p.get('id')} {p.get('title')}——{p.get('why') or '（未记现象）'}")
    else:
        print(line("归属的坑", "没有"))
    docs = api.get(f"/api/docs?{q}").get("docs", [])
    linked = [d for d in docs if any(
        str(m) in (f"feature:{fid}", fid) for m in d.get("mounts", []))]
    if linked:
        print(section("相关文档"))
        for d in linked:
            print(f"  {d.get('path')}（{d.get('title') or '无标题'}）")
    else:
        print(line("相关文档", "没有（文档库目录里没有归属本功能的文档）"))


def _emit_task_pack(api: Api, key: str, q: str, graph: dict, task: dict) -> None:
    print(f"鲸瞰工作台 · 上下文包：任务 {task.get('id')} {task.get('title')}（项目 {Path(key).name}）")
    print(line("类型/阶段", f"{task.get('type')} · {task.get('stage')} · 分诊：{task.get('tri')}"))
    print(line("经办", task.get("agent")))
    planned = [str(x) for x in task.get("planned", [])]
    actual = [str(x) for x in task.get("actual", [])]
    print(line("计划影响功能", "、".join(planned) if planned else "（未标）"))
    print(line("实际改动功能", "、".join(actual) if actual else "（未标）"))
    files = [str(x) for x in task.get("files", [])]
    print(line("改动文件", "、".join(files) if files else "（未标）"))
    docs = [str(x) for x in task.get("docs", [])]
    print(line("相关文档", "、".join(docs) if docs else "（未标）"))
    body = str(task.get("body") or "").strip()
    if body:
        print(section("任务正文"))
        print(body)
    names = {f.get("id"): f"{f.get('id')} {f.get('name')}" for f in graph.get("features", [])}
    refs = list(dict.fromkeys(actual + planned))
    if refs:
        print(section("涉及功能的坑与体检基线"))
        for fid in refs:
            print(f"  ◇ {names.get(fid, fid)}")
            print(f"    体检基线：{_health_line(api, q, fid)}")
            pits = api.get(f"/api/pits?{q}").get("pits", [])
            mine = [p for p in pits if any(
                str(m) in (f"feature:{fid}", fid) for m in p.get("mounts", []))]
            if mine:
                for p in mine:
                    print(f"    [{p.get('state')}] {p.get('id')} {p.get('title')}")
            else:
                print("    归属的坑：没有")


# ---- 工具 4：research 需求调研包（M3 R2，D22 ①自动调研；只读零写入）----

def _read_requirement_input(raw: str, project_root: str) -> tuple[str, str]:
    """调研输入：参数是文档路径（绝对路径，或相对项目根且磁盘存在）→ 读文件全文；
    否则原样当需求文本。返回（展示用输入说明，参与匹配的全文）。"""
    t = raw.strip()
    if not t:
        raise SystemExit(error_text("research 需要需求文本或文档路径作为参数"))
    cand: Path | None = None
    p = Path(t)
    if p.is_absolute() and p.is_file():
        cand = p
    else:
        rel = Path(project_root) / t.replace("\\", "/")
        if rel.is_file():
            cand = rel
    if cand is None:
        return f"需求文本（{len(t)} 字）", t
    try:
        content = cand.read_text(encoding="utf-8")
    except (OSError, ValueError) as e:
        raise SystemExit(error_text(f"读不到需求文档「{t}」：{e}")) from e
    return f"需求文档 {t}（{len(content)} 字，全文参与匹配）", content


def _match_objects(text: str, graph: dict, docs: list, pits: list, specs: list) -> dict:
    """确定性匹配：已知对象名/路径/标题在需求文本中的**原样子串出现**（零语义推断，
    与引擎确定性核心同纪律）。返回分组命中的对象清单。"""
    norm = text.replace("\\", "/")
    feats_hit: list[dict] = []
    files_hit: list[str] = []
    for f in graph.get("features", []):
        reasons = []
        if str(f.get("name") or "").strip() and str(f["name"]) in norm:
            reasons.append(f"功能名「{f['name']}」在需求文本中出现")
        if str(f.get("note") or "").strip() and str(f["note"]) in norm:
            reasons.append("功能备注在需求文本中出现")
        for x in f.get("files", []):
            xr = str(x).replace("\\", "/")
            if xr and xr in norm:
                reasons.append(f"归属文件 {xr} 在需求文本中出现")
                if xr not in files_hit:
                    files_hit.append(xr)
        if reasons:
            feats_hit.append({"feat": f, "why": reasons})
    docs_hit = []
    for d in docs:
        reasons = []
        title = str(d.get("title") or "").strip()
        dpath = str(d.get("path") or "").replace("\\", "/")
        if title and title in norm:
            reasons.append(f"标题「{title}」命中")
        if dpath and dpath in norm:
            reasons.append("路径命中")
        hit_ids = {str(x["feat"].get("id")) for x in feats_hit}
        for m in d.get("mounts", []):
            if str(m).startswith("feature:") and str(m)[len("feature:"):] in hit_ids:
                reasons.append(f"归属命中功能 {str(m)[len('feature:'):]}")
                break
        if reasons:
            docs_hit.append({"doc": d, "why": reasons})
    pits_hit = []
    for p in pits:
        reasons = []
        for k in ("title", "why", "how"):
            v = str(p.get(k) or "").strip()
            if v and v in norm:
                reasons.append(f"{ {'title': '标题', 'why': '现象', 'how': '解法'}[k] }命中")
                break
        hit_ids = {str(x["feat"].get("id")) for x in feats_hit}
        hit_files = set(files_hit)
        for m in p.get("mounts", []):
            ms = str(m)
            if ms.startswith("feature:") and ms[len("feature:"):] in hit_ids:
                reasons.append(f"归属功能 {ms[len('feature:'):]}")
                break
            if ms.startswith("file:") and ms[len("file:"):] in hit_files:
                reasons.append(f"归属文件 {ms[len('file:'):]}")
                break
        if reasons:
            pits_hit.append({"pit": p, "why": reasons})
    specs_hit = []
    for s in specs:
        reasons = []
        title = str(s.get("title") or "").strip()
        if title and title in norm:
            reasons.append(f"标题「{title}」命中")
        body = str(s.get("body") or "")
        if body and body.strip() and body in norm:
            reasons.append("正文整段命中")
        if reasons:
            specs_hit.append({"spec": s, "why": reasons})
    return {"features": feats_hit, "files": files_hit, "docs": docs_hit,
            "pits": pits_hit, "specs": specs_hit}


def cmd_research(api: Api, project: str, target: str | None) -> None:
    """需求调研包（D22 ①）：聚合相关文档 / 坑 / 功能体检状态 / 改动波及 / 事件近况 /
    既有需求，全部走既有只读端点现算拼装，纯文本返回给宿主 agent 起草用。零写操作。"""
    opened = open_project(api, project)
    key = pick_project_body(opened)
    q = urllib.parse.urlencode({"project": key})
    input_note, text = _read_requirement_input(target or "", key)
    graph = graph_of(api, key)
    checks = api.get(f"/api/checks?{q}")
    docs = api.get(f"/api/docs?{q}").get("docs", [])
    pits = api.get(f"/api/pits?{q}").get("pits", [])
    specs = api.get(f"/api/specs?{q}").get("specs", [])
    events = api.get(f"/api/events?{q}&since=0").get("events", [])
    health = {str(f.get("feature")): f for f in checks.get("features", [])}
    names = {str(f.get("id")): f"{f.get('id')} {f.get('name')}" for f in graph.get("features", [])}
    hit = _match_objects(text, graph, docs, pits, specs)

    out: list[str] = [f"鲸瞰工作台 · 需求调研包：{Path(key).name}"]
    out.append(line("项目路径", key))
    out.append(line("调研输入", input_note))
    excerpt = " ".join(text.split())
    out.append(line("输入摘要", (excerpt[:300] + "…") if len(excerpt) > 300 else excerpt))
    out.append("匹配口径：以下各节按「已知功能名/文件路径/标题在需求文本中的原样出现」做确定性"
               "匹配，零语义推断；未命中不等于无关，起草时自行判断。")
    # ---- 既有需求（历史类似需求；specs 是引擎管理的需求库）----
    out.append(section("既有需求（相似需求先查重）"))
    if hit["specs"]:
        for x in hit["specs"]:
            s = x["spec"]
            out.append(f"  [{s.get('status') or '无状态'}] {s.get('id')} {s.get('title')}"
                       f"（{'；'.join(x['why'])}）")
    else:
        out.append("  需求库里没有文本命中的既有需求（新需求，或表述不同——逐条看全库："
                   f"共 {len(specs)} 条）。")
    if specs and not hit["specs"]:
        for s in specs[:5]:
            out.append(f"  · [{s.get('status') or '无状态'}] {s.get('id')} {s.get('title')}")
    # ---- 相关文档 ----
    out.append(section("相关文档"))
    if hit["docs"]:
        for x in hit["docs"]:
            d = x["doc"]
            out.append(f"  {d.get('path')}（{d.get('title') or '无标题'}；{'；'.join(x['why'])}）")
    else:
        out.append("  没有文本命中的文档（文档库共 " + str(len(docs)) + " 篇）。")
    # ---- 功能与体检状态 ----
    out.append(section("涉及功能与体检状态"))
    if hit["features"]:
        for x in hit["features"]:
            f = x["feat"]
            fid = str(f.get("id"))
            files = "、".join(str(v) for v in f.get("files", [])) or "（未挂文件）"
            state_line = _health_line(api, q, fid)
            out.append(f"  ◇ {names.get(fid, fid)}（体检：{state_line}；归属文件：{files}）")
            for r in x["why"]:
                out.append(f"    - {r}")
            acc = f.get("acceptance") or []
            if acc:
                for a in acc:
                    cmd = f"，体检命令：{a['check']}" if a.get("check") else "（人工验收）"
                    out.append(f"    - 已有验收条目 {a.get('id')}：{a.get('text')}{cmd}")
            else:
                out.append("    - 该功能还没有验收条目")
    else:
        out.append("  没有命中的既有功能——这可能是全新功能的需求；起草挂载建议时结合下节波及。")
    # ---- 路上的坑 ----
    out.append(section("路上的坑（未修）"))
    if hit["pits"]:
        for x in hit["pits"]:
            p = x["pit"]
            state = p.get("state") or "?"
            mark = "未修" if state == "未修" else state
            out.append(f"  [{mark}] {p.get('id')} {p.get('title')}（{'；'.join(x['why'])}）")
            if p.get("how"):
                out.append(f"    - 既有解法：{p['how']}")
    else:
        unfixed_all = [p for p in pits if p.get("state") == "未修"]
        out.append("  文本没有命中的坑（未修坑全库 " + str(len(unfixed_all)) + " 条）——没有已知的"
                   "坑挡在这条需求路上。")
    # ---- 改动波及（只读零写入端点；失败如实标注不致命）----
    out.append(section("改动波及（当前工作区未提交改动 → 受影响面，只读现算）"))
    try:
        diff = api.post_diff(key)
        changed = diff.get("changed", [])
        aff = diff.get("features", [])
        aff_paths = diff.get("affected", [])
        if not changed:
            out.append("  工作区当前没有未提交的代码改动。")
        else:
            out.append(f"  未提交改动 {len(changed)} 处：{'、'.join(changed[:8])}"
                       + (f" …等 {len(changed)} 处" if len(changed) > 8 else ""))
            if aff:
                out.append("  受影响功能：" + "、".join(
                    f"{x.get('id')} {x.get('name')}（第 {x.get('hop')} 层）" for x in aff))
            else:
                out.append("  沿引用边没有受影响的功能（没有文件引用改动集）。")
            if aff_paths:
                out.append(f"  受影响文件 {len(aff_paths)} 个（前 8）："
                           + "、".join(str(x.get('path')) for x in aff_paths[:8]))
    except SystemExit as e:
        out.append(f"  波及暂不可得（{e}）——如实标注，不影响其余各节。")
    # ---- 事件近况 ----
    out.append(section("近况（最近 8 条事件）"))
    if events:
        for e in events[-8:]:
            at = str(e.get("at", "")).replace("T", " ").replace("Z", "")
            out.append(f"  {at} [{e.get('kind')}] {e.get('sum')}")
    else:
        out.append("  还没有任何事件记录。")
    # ---- 起草指引指针（指引本体在 SKILL.md；候选一律经收件箱人审，绝不直写库）----
    out.append(section("下一步（起草指引摘要，全文见 SKILL.md）"))
    out.append("  1. 按本调研包起草四件：澄清问题清单 → 需求文档正式稿 → 验收标准草稿"
               "（每条标 source=<路径>#<锚点> 指回需求原文，可自动化的条目标体检命令）"
               " → 任务拆解草稿（带 covers 建议与挂载建议）。")
    out.append("  2. 四件打包成一个 spec 类候选：POST /api/inbox/submit（kind=spec，"
               "payload 结构见 SKILL.md），送收件箱等人在界面逐件确认采纳。")
    out.append("  3. 本工具与起草环节都绝不直接写库——采纳是人在鲸瞰工作台收件箱里的动作；"
               "采纳按「失败即停、逐条报告」执行，任何一步失败就停下如实报。")
    print("\n".join(out))


# ---- 工具 5：open 输出拉起命令行 / 页面 URL（只输出，不执行）----

def find_desktop_exe() -> str | None:
    """Spyhop.exe 定位：ARCHMAP_DESKTOP_EXE 覆盖 → 仓库缺省构建位（skill/ 在仓库内时）。"""
    env = os.environ.get("ARCHMAP_DESKTOP_EXE", "").strip()
    if env:
        return env
    repo = Path(__file__).resolve().parent.parent
    cand = repo / "apps" / "desktop" / "src-tauri" / "target" / "release" / "Spyhop.exe"
    return str(cand) if cand.is_file() else None


def cmd_open(api: Api, project: str, target: str | None) -> None:
    opened = open_project(api, project)
    key = pick_project_body(opened)
    graph = graph_of(api, key)
    focus_note = ""
    if target:
        t = target.strip()
        features = features_of(graph)
        feat = next((f for f in features if f.get("id") == t or f.get("name") == t), None)
        if feat is not None:
            focus_note = (
                f"打开后聚焦功能卡「{feat.get('name')}」（{feat.get('id')}）："
                "在画布点这张卡，画布会高亮它能影响到的卡，顶部显示「影响 N 功能 · N 文件 · 最深 N 层」；"
                "抽屉里有体检结论与波及清单。")
        else:
            focus_note = (
                f"打开后在画布找文件卡「{t}」（详细模式下可见）：点卡看详情与「改这个文件会波及谁」。"
                if any(n.get("key") == f"file:{t}" for n in graph.get("nodes", []))
                else "打开后用画布工具条定位目标卡片（概要模式只显示功能卡，详细模式可看目录与文件）。")
    else:
        focus_note = "打开后默认总览页；切画布点功能卡可看波及（亮灯）。"
    exe = find_desktop_exe()
    print("鲸瞰工作台 · 拉起方式（只输出命令行/URL，本工具不代为启动）")
    if exe:
        print(section("独立版（推荐）"))
        print(f'  "{exe}" --project "{key}"')
    else:
        print(section("独立版"))
        print("  未找到 Spyhop.exe：本脚本不在仓库内（已安装到宿主目录）或缺省构建位没有产物。")
        print('  用环境变量 ARCHMAP_DESKTOP_EXE 指明 exe 全路径后重试，例如：')
        print('    set ARCHMAP_DESKTOP_EXE=D:\\coding\\archmap\\apps\\desktop\\src-tauri\\target\\release\\Spyhop.exe')
    dsh_prefix = os.environ.get("ARCHMAP_DSH_URL", "").strip().rstrip("/")
    print(section("dsh 插件页"))
    enc = urllib.parse.quote(key, safe="")
    if dsh_prefix:
        print(f"  {dsh_prefix}/dsh-spyhop/app/?view=canvas&project={enc}")
    else:
        print(f"  <dsh 实例地址>/dsh-spyhop/app/?view=canvas&project={enc}")
        print("  （dsh 页在登录后的 dsh web 实例里；本工具无从得知实例地址——")
        print("   设 ARCHMAP_DSH_URL=<实例地址> 后这里会给出完整 URL，例如 http://127.0.0.1:3181）")
    print(section("聚焦亮灯说明"))
    print(f"  {focus_note}")


# ---- 写类子命令（M3 R3a，D24/D31）：claim 领取任务 / submit 提交完工证据 ----

def parse_write_args(argv: list[str], tool: str) -> dict:
    """claim/submit 专用参数解析：位置参数 = 任务 id；可选 --claimant/--evidence/--timeout
   （submit）与公共 --url/--project。"""
    args = list(argv)
    out: dict = {"url": None, "project": os.getcwd(), "target": None,
                 "claimant": None, "evidence": None, "timeout": None}
    positionals: list[str] = []
    while args:
        a = args.pop(0)
        if a in ("-h", "--help"):
            print(__doc__)
            raise SystemExit(0)
        if a in ("--url", "--project", "--claimant", "--evidence", "--timeout"):
            if not args:
                die(f"{a} 缺少值")
            value = args.pop(0)
            if a == "--url":
                out["url"] = value
            elif a == "--project":
                out["project"] = value
            elif a == "--claimant":
                out["claimant"] = value
            elif a == "--evidence":
                out["evidence"] = value
            else:
                try:
                    out["timeout"] = int(value)
                except ValueError:
                    die(f"--timeout 必须是整数秒：{value}")
        elif a.startswith("-"):
            die(f"未知选项「{a}」——用法见 spyhop.py --help")
        else:
            positionals.append(a)
    if len(positionals) != 1:
        die(f"用法：spyhop.py {tool} <任务 id>"
            + (" --evidence <清单文件>" if tool == "submit" else "")
            + " [--claimant 标识] [--project 路径]（任务 id 必填且只给一个）")
    out["target"] = positionals[0]
    if tool == "submit" and not out["evidence"]:
        die("submit 需要 --evidence <清单文件>（纯文本，每条 cmd/exit/note 三行一组，格式见 --help）")
    return out


def parse_evidence_file(path: str) -> list[dict]:
    """证据清单文件解析（D31 三字段一组，标准库实现）：`cmd:`/`exit:`/`note:` 行任意顺序、
    空行分组、# 注释；每组三字段齐且 exit 为整数，缺一即错（引擎反收据：无命令输出引用的
    声明行不受理，这里提前拦下并给出人话）。"""
    try:
        text = Path(path).read_text(encoding="utf-8")
    except (OSError, ValueError) as e:
        raise SystemExit(error_text(f"读不到证据清单「{path}」：{e}")) from e
    items: list[dict] = []
    cur: dict = {}
    for lineno, raw in enumerate(text.splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        key, sep, value = line.partition(":")
        key = key.strip()
        if not sep or key not in ("cmd", "exit", "note"):
            raise SystemExit(error_text(
                f"证据清单第 {lineno} 行看不懂：{raw!r}——每行是 cmd:/exit:/note: 开头的"
                "「字段: 值」，空行分隔条目（格式见 spyhop.py --help）"))
        if key in cur:
            raise SystemExit(error_text(f"证据清单第 {lineno} 行重复字段 {key}：一条证据只给一次"))
        value = value.strip()
        if key == "exit":
            try:
                cur[key] = int(value)
            except ValueError as e:
                raise SystemExit(error_text(f"证据清单第 {lineno} 行 exit 不是整数：{value!r}")) from e
        else:
            cur[key] = value
        if len(cur) == 3:
            if not cur["cmd"] or not cur["note"]:
                raise SystemExit(error_text(
                    f"证据清单第 {lineno} 条缺 cmd 或 note——note 是命令输出引用（会话日志/"
                    "终端留档位置），没有引用的声明行引擎不受理"))
            items.append(cur)
            cur = {}
    if cur:
        raise SystemExit(error_text(
            f"证据清单最后一条不完整（已有 {','.join(sorted(cur))}）——每条都要 cmd/exit/note 三字段"))
    if not items:
        raise SystemExit(error_text(f"证据清单「{path}」里没有条目：至少一条（cmd/exit/note 三行一组）"))
    return items


def _emit_workorder_pack(wo: dict) -> None:
    """claim 响应内嵌工单包（= GET /api/task/workorder 现算字段）的纯文本渲染。"""
    task = wo.get("task", {}) or {}
    print(line("类型/阶段", f"{task.get('type') or '未标'} · {task.get('stage')} · 分诊：{task.get('tri')}"))
    print(line("经办", task.get("agent")))
    planned = [str(x) for x in task.get("planned", [])]
    actual = [str(x) for x in task.get("actual", [])]
    print(line("计划影响功能", "、".join(planned) if planned else "（未标）"))
    print(line("实际改动功能", "、".join(actual) if actual else "（未标）"))
    covers = [str(x) for x in task.get("covers") or []]
    if covers:
        print(line("覆盖验收条目", "、".join(covers)))
    files = [str(x) for x in task.get("files", [])]
    print(line("改动文件", "、".join(files) if files else "（未标）"))
    docs = wo.get("docs", []) or []
    if docs:
        print(section("相关文档"))
        for d in docs:
            mark = "在" if d.get("exists") else "已失联"
            print(f"  {d.get('path')}（{mark}）")
    else:
        print(line("相关文档", "（未标）"))
    pits = wo.get("pits", []) or []
    if pits:
        print(section("路上的坑（未修）"))
        for p in pits:
            print(f"  [未修] {p.get('id')} {p.get('title')}"
                  + (f"——{p.get('why')}" if p.get("why") else ""))
    else:
        print(line("路上的坑", "没有未修的坑挡在路上"))
    checks = wo.get("checks", []) or []
    if checks:
        print(section("体检基线（相关功能）"))
        for c in checks:
            mark = {"pass": "通过", "stale": "待复检", "fail": "最近体检失败",
                    "waived": "已豁免（有人看过放行，改动后会重新体检）"}.get(
                str(c.get("state")), str(c.get("state")))
            changed = c.get("changed") or []
            extra = f"；自上次通过以来改动：{'、'.join(changed)}" if changed else ""
            print(f"  ◇ {c.get('feature')} {c.get('name')}（{mark}{extra}）")
            print(f"    体检命令：{c.get('check')}")
    else:
        print(line("体检基线", "相关功能都没有配置体检命令"))
    body = str(task.get("body") or "").strip()
    if body:
        print(section("任务正文"))
        print(body)


def cmd_claim(api: Api, project: str, target: str | None, claimant: str | None) -> None:
    """领取任务（POST /api/task/claim，引擎写端点）：前置 tri=可派发 且未派发；成功后
    任务进「实现中」，响应内嵌工单上下文包一次拿全（D23）。引擎不认证自报标识，如实记录。"""
    opened = open_project(api, project)
    key = pick_project_body(opened)
    body: dict = {"project": key, "id": (target or "").strip()}
    if claimant and claimant.strip():
        body["claimant"] = claimant.strip()
    r = api.post("/api/task/claim", body)
    task = (r.get("workorder") or {}).get("task") or {}
    print(f"鲸瞰工作台 · 领取任务：{r.get('id')} {task.get('title') or ''}（项目 {Path(key).name}）")
    print(line("领取结果", f"已领取——阶段「{r.get('stage')}」、经办「{r.get('agent')}」"))
    print("说明：经办标识是自报的（本地单机不认证，如实记进任务档案）；"
          "完工后用 submit 提交证据清单，机器检查全过才会进「待验收」。")
    print(section("工单上下文包"))
    _emit_workorder_pack(r.get("workorder") or {})


def cmd_submit(api: Api, project: str, target: str | None, claimant: str | None,
               evidence_path: str | None, timeout: int | None) -> None:
    """提交完工证据（POST /api/task/submit，引擎写端点）：清单逐条由引擎自己复跑判定，
    不采信申报值；全过才置「待验收」（D31 严格清单+引用式+反收据）。"""
    opened = open_project(api, project)
    key = pick_project_body(opened)
    items = parse_evidence_file(evidence_path or "")
    body: dict = {"project": key, "id": (target or "").strip(), "evidence": items}
    if claimant and claimant.strip():
        body["claimant"] = claimant.strip()
    if timeout is not None:
        body["timeout_secs"] = timeout
    r = api.post("/api/task/submit", body)
    results = r.get("results") or []
    print(f"鲸瞰工作台 · 提交完工证据：{r.get('id')}（项目 {Path(key).name}）")
    print(line("引擎逐条复跑", f"{len(results)} 条（判定以引擎复跑为准，不采信申报值）"))
    for i, item in enumerate(results, 1):
        mark = "[通过]" if item.get("ok") else ("[超时]" if item.get("timeout") else "[失败]")
        ref = item.get("ref") or ""
        print(f"  {mark} {i}. {item.get('cmd')}（{ref}）")
        exits = f"申报 {item.get('declared_exit')} / 复跑 {item.get('exit')}"
        if item.get("mismatch"):
            exits += "（申报与复跑不一致，以引擎为准）"
        print(f"     {exits}；运行记录引用：{item.get('note')}")
    if r.get("accepted"):
        print(line("结论", "全部通过——任务进入「待验收」，证据清单已落档，等人复核"))
    else:
        n_ok = sum(1 for x in results if x.get("ok"))
        print(line("结论", f"{n_ok} 条通过、{len(results) - n_ok} 条没有通过——任务留在「实现中」："
                  "修好后重新提交（没过的运行已如实记进体检记录，任务档案没有动）"))


# ---- 写类子命令（M3 R6b，D30-1）：harvest 会话采收——决策/坑/待办逐条目送收件箱 ----

def parse_harvest_args(argv: list[str], tool: str) -> dict:
    """harvest 专用参数解析：位置参数 = 采收清单文件；可选 --title/--by 与公共 --url/--project。"""
    args = list(argv)
    out: dict = {"url": None, "project": os.getcwd(), "target": None, "title": None, "by": None}
    positionals: list[str] = []
    while args:
        a = args.pop(0)
        if a in ("-h", "--help"):
            print(__doc__)
            raise SystemExit(0)
        if a in ("--url", "--project", "--title", "--by"):
            if not args:
                die(f"{a} 缺少值")
            value = args.pop(0)
            if a == "--url":
                out["url"] = value
            elif a == "--project":
                out["project"] = value
            elif a == "--title":
                out["title"] = value
            else:
                out["by"] = value
        elif a.startswith("-"):
            die(f"未知选项「{a}」——用法见 spyhop.py --help")
        else:
            positionals.append(a)
    if len(positionals) != 1:
        die(f"用法：spyhop.py {tool} <采收清单文件> [--title 候选标题] [--by 标识]"
            " [--project 路径]（清单文件必填且只给一个）")
    out["target"] = positionals[0]
    return out


# 各条目类型认的字段（其余字段出现即报错——静默丢字段会骗人审；D30-1 逐条目定稿口径）。
HARVEST_FIELDS: dict[str, set[str]] = {
    "decision": {"kind", "title", "mounts", "body"},
    "pit": {"kind", "title", "state", "mounts", "why", "how", "src"},
    "todo": {"kind", "title", "type", "planned", "files", "docs", "body"},
}
HARVEST_PIT_STATES = ("未修", "已绕过", "已修")


def _harvest_list_field(value: str, field: str, lineno: int) -> list[str]:
    """多值字段（mounts/planned/files/docs）：英文逗号分隔、逐项 trim、空项报错。"""
    out: list[str] = []
    for part in value.split(","):
        part = part.strip()
        if not part:
            raise SystemExit(error_text(
                f"采收清单第 {lineno} 行 {field} 含空项：{value!r}——多值用英文逗号分隔且每项非空"))
        if part not in out:
            out.append(part)
    return out


def parse_harvest_file(path: str) -> list[dict]:
    """采收清单文件解析（纯文本逐条目，标准库实现）：`字段: 值` 一行一个、空行分隔条目、
    # 注释；每条 kind: 必填且只认 decision/pit/todo（决策→记忆、坑→坑库、待办→任务库），
    title 必填，坑状态过白名单；字段集合按类型把关（多余字段报错不静默丢）。"""
    try:
        text = Path(path).read_text(encoding="utf-8")
    except (OSError, ValueError) as e:
        raise SystemExit(error_text(f"读不到采收清单「{path}」：{e}")) from e
    items: list[dict] = []
    cur: dict = {}
    cur_line = 0

    def finish(lineno: int) -> None:
        kind = cur.get("kind")
        if kind not in HARVEST_FIELDS:
            raise SystemExit(error_text(
                f"采收清单第 {cur_line} 条目的 kind 不认识（{kind!r}）——只认"
                " decision/pit/todo 三类：决策/坑/待办"))
        extra = set(cur) - HARVEST_FIELDS[kind]
        if extra:
            raise SystemExit(error_text(
                f"采收清单第 {cur_line} 条目（{kind}）有不认识的字段：{'、'.join(sorted(extra))}"
                f"——{kind} 条目只认 {'、'.join(sorted(HARVEST_FIELDS[kind] - {'kind'}))}"))
        if not str(cur.get("title", "")).strip():
            raise SystemExit(error_text(f"采收清单第 {cur_line} 条目（{kind}）缺 title"))
        if kind == "pit" and "state" in cur and cur["state"] not in HARVEST_PIT_STATES:
            raise SystemExit(error_text(
                f"采收清单第 {cur_line} 条目（坑）的状态「{cur['state']}」不在白名单"
                "（未修/已绕过/已修）"))
        cur.pop("kind")
        items.append({"kind": kind, **cur})

    for lineno, raw in enumerate(text.splitlines(), 1):
        stripped = raw.strip()
        if not stripped or stripped.startswith("#"):
            continue
        key, sep, value = stripped.partition(":")
        key = key.strip()
        value = value.strip()
        if not sep or key != "kind" and key not in {"title", "mounts", "body", "state", "why",
                                                    "how", "src", "type", "planned", "files", "docs"}:
            raise SystemExit(error_text(
                f"采收清单第 {lineno} 行看不懂：{raw!r}——每行是「字段: 值」（字段见 spyhop.py --help）"))
        if key == "kind":
            # 新条目收口上一条（条目以 kind: 行定界——空行只是可读性分隔，缺空行同样解析）。
            if cur:
                finish(cur_line)
            cur = {"kind": value}
            cur_line = lineno
            continue
        if not cur:
            raise SystemExit(error_text(
                f"采收清单第 {lineno} 行：每条条目要以 kind: 开头（decision/pit/todo）"))
        if key in cur:
            raise SystemExit(error_text(f"采收清单第 {lineno} 行重复字段 {key}：一条条目只给一次"))
        if key in ("mounts", "planned", "files", "docs"):
            cur[key] = _harvest_list_field(value, key, lineno)
        else:
            cur[key] = value
    if cur:
        finish(cur_line)
    if not items:
        raise SystemExit(error_text(f"采收清单「{path}」里没有条目：至少一条（kind: 开头，空行分隔）"))
    return items


def cmd_harvest(api: Api, project: str, target: str | None, title: str | None, by: str | None) -> None:
    """会话采收（POST /api/inbox/submit kind=harvest，D22-2 候选通道）：把清单逐条目打包成
    候选送收件箱暂存——引擎只存不解释不落库；采纳是人在鲸瞰工作台收件箱里的动作（决策→
    项目知识、坑→坑库、待办→任务库，逐条或整包），AI 不直写库纪律不变。"""
    opened = open_project(api, project)
    key = pick_project_body(opened)
    items = parse_harvest_file(target or "")
    counts = {"decision": 0, "pit": 0, "todo": 0}
    for it in items:
        counts[str(it["kind"])] += 1
    body: dict = {
        "project": key,
        "kind": "harvest",
        "title": (title or "").strip() or f"会话采收（{len(items)} 条）",
        "payload": {"items": items},
    }
    if by and by.strip():
        body["by"] = by.strip()
    r = api.post("/api/inbox/submit", body)
    print(f"鲸瞰工作台 · 会话采收：已送进收件箱（项目 {Path(key).name}）")
    print(line("候选编号", r.get("id")))
    print(line("候选标题", body["title"]))
    print(line("条目", f"决策 {counts['decision']} · 坑 {counts['pit']} · 待办 {counts['todo']}（共 {len(items)} 条）"))
    print("说明：候选只是暂存，不直接写库；去鲸瞰工作台收件箱「会话采收」区逐条或整包确认"
          "采纳（决策→项目知识、坑→坑库、待办→任务库），不想要就忽略后重新采收。")


# ---- 写类子命令（0.2.0 P6）：progress 干活进度上报——改了哪些文件 + 一句状态 ----

def parse_progress_args(argv: list[str], tool: str) -> dict:
    """progress 专用参数解析：位置参数 = 一句状态；可选 --files（逗号分隔）/--task/--actor
    与公共 --url/--project。"""
    args = list(argv)
    out: dict = {"url": None, "project": os.getcwd(), "target": None,
                 "files": None, "task": None, "actor": None}
    positionals: list[str] = []
    while args:
        a = args.pop(0)
        if a in ("-h", "--help"):
            print(__doc__)
            raise SystemExit(0)
        if a in ("--url", "--project", "--files", "--task", "--actor"):
            if not args:
                die(f"{a} 缺少值")
            value = args.pop(0)
            if a == "--url":
                out["url"] = value
            elif a == "--project":
                out["project"] = value
            elif a == "--files":
                out["files"] = value
            elif a == "--task":
                out["task"] = value
            else:
                out["actor"] = value
        elif a.startswith("-"):
            die(f"未知选项「{a}」——用法见 spyhop.py --help")
        else:
            positionals.append(a)
    if len(positionals) != 1 or not positionals[0].strip():
        die(f"用法：spyhop.py {tool} <一句状态> [--files 文件1,文件2] [--task 任务 id]"
            " [--actor 标识] [--project 路径]（状态必填且只给一句）")
    out["target"] = positionals[0].strip()
    return out


def cmd_progress(api: Api, project: str, target: str | None,
                 files: str | None, task: str | None, actor: str | None) -> None:
    """干活进度上报（POST /api/events/progress，0.2.0 P6）：往事件流追加一条「改了哪些文件+
    一句状态」的过程记录（kind=progress），用户在时间线页实时看到。**只记录不判定**：进度不是
    完工证据——活干完了仍要 submit 证据清单，由引擎逐条复跑给结论。"""
    opened = open_project(api, project)
    key = pick_project_body(opened)
    file_list: list[str] = []
    if files and files.strip():
        for part in files.split(","):
            part = part.strip()
            if not part:
                die("--files 含空项：多个文件用英文逗号分隔且每项非空")
            if part not in file_list:
                file_list.append(part)
    body: dict = {"project": key, "sum": target or ""}
    if file_list:
        body["files"] = file_list
    if task and task.strip():
        body["task"] = task.strip()
    if actor and actor.strip():
        body["actor"] = actor.strip()
    r = api.post("/api/events/progress", body)
    ev = r.get("event") or {}
    print(f"鲸瞰工作台 · 进度上报：已记进时间线（项目 {Path(key).name}）")
    print(line("状态", ev.get("sum") or body["sum"]))
    print(line("改动文件", "、".join(file_list) if file_list else "（未标）"))
    print(line("关联任务", (task or "").strip() or "（未标）"))
    print(line("署名", ev.get("actor") or "agent"))
    print("说明：这是过程记录（事件流里一条进度），不是完工证据；活干完了用 submit 提交证据"
          "清单，机器检查全过才会进「待验收」。")


# ---- 入口 ----

def main(argv: list[str]) -> int:
    tools = {
        "status": (cmd_status, False),
        "where_is": (cmd_where_is, True),
        "context_pack": (cmd_context_pack, True),
        "research": (cmd_research, True),
        "open": (cmd_open, True),
    }
    write_tools = {"claim", "submit", "claim_task", "submit_result", "harvest"}
    if not argv or argv[0] in ("-h", "--help", "help"):
        print(__doc__)
        return 0
    tool, rest = argv[0], argv[1:]
    if tool == "harvest":
        # 写类第三只（M3 R6b，D30-1 会话采收）：清单 → harvest 候选进收件箱（不直写库）。
        opts = parse_harvest_args(rest, "harvest")
        api = Api(kernel_url(opts["url"] or None))
        cmd_harvest(api, opts["project"], opts["target"], opts["title"], opts["by"])
        return 0
    if tool == "progress":
        # 写类第四只（0.2.0 P6 干活进度上报）：一句状态+改动文件 → 事件流 kind=progress。
        opts = parse_progress_args(rest, "progress")
        api = Api(kernel_url(opts["url"] or None))
        cmd_progress(api, opts["project"], opts["target"], opts["files"], opts["task"], opts["actor"])
        return 0
    if tool in write_tools:
        # 拍板面两只派单写类子命令；claim_task/submit_result 是同义长名（PLAN §13.4-1 口径）。
        canonical = {"claim_task": "claim", "submit_result": "submit"}.get(tool, tool)
        opts = parse_write_args(rest, canonical)
        api = Api(kernel_url(opts["url"] or None))
        if canonical == "claim":
            cmd_claim(api, opts["project"], opts["target"], opts["claimant"])
        else:
            cmd_submit(api, opts["project"], opts["target"], opts["claimant"],
                       opts["evidence"], opts["timeout"])
        return 0
    if tool not in tools:
        print(error_text(f"未知工具「{tool}」——可用：{'、'.join(tools)}（只读）+ claim / submit"
                         "（写类，领取任务/提交完工证据）+ harvest（写类，会话采收送收件箱）"
                         " + progress（写类，干活进度上报）；"
                         "spec 需求候选走 POST /api/inbox/submit 显式入口，见 SKILL.md"))
        return 2
    fn, needs_target = tools[tool]
    url, project, target = parse_args(rest, tool, needs_target)
    api = Api(kernel_url(url or None))
    fn(api, project, target)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except SystemExit as e:
        # die()/error_text 的字符串退出码归一为 2（参数/连接失败）；普通 exit(0) 保持。
        if isinstance(e.code, str):
            print(e.code, file=sys.stderr)
            sys.exit(2)
        raise
