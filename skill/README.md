# spyhop skill（/spyhop 薄版）——分发说明

鲸瞰工作台的 skill：`SKILL.md`（触发说明 + 需求起草四件指引 + 派单流转指引）+ `spyhop.py`
（标准库零依赖薄脚本）。**产物入仓**（本目录即分发件）；安装由用户自行执行——本仓库的构建与
测试**绝不写用户家目录**。写类子命令按拍板面只有 `claim`/`submit` 两只（派单流转，M3 R3a）；
需求候选经 `POST /api/inbox/submit` 显式通道送收件箱人审（AI 不直写库，见 SKILL.md）。

## 五个只读工具

| 命令 | 作用 | 内核 API（只读） |
|---|---|---|
| `status` | 项目健康概览：功能数 / 体检四态汇总 / 未提交数 / 待分诊数 / 未修坑数 | health · project/open · graph · checks · inbox · pits |
| `where_is <文件>` | 归属功能 + 谁引用了它/谁间接受影响的波及清单（分层，1 层 = 直接引用方）+ 路上的未修坑 | project/open · graph · pits |
| `context_pack <任务或功能>` | 纯文本上下文包：计划/实际影响功能 + 相关文档 + 归属坑 + 体检基线 | project/open · graph · tasks · docs · pits · checks |
| `research <需求文本或文档路径>` | 需求调研包：既有需求查重 + 相关文档 + 涉及功能体检状态（含验收条目）+ 路上的坑 + 改动波及 + 事件近况（M3 R2，D22 ①；零写操作） | project/open · graph · docs · pits · specs · checks · events · diff/affected（契约明示只读零写入） |
| `open <目标>` | **输出**（不执行）拉起 Spyhop.exe 的命令行或 dsh 页 URL + 聚焦亮灯说明 | project/open · graph |

只读工具免审批：全部只调 GET 与只读的 `project/open`（契约写仓纪律 §3——open 从不写仓）；
`research` 额外调用契约明示「只读零写入」的 `POST /api/diff/affected`。

## 两只写类子命令（派单流转，走引擎显式写端点）

| 命令 | 作用 | 内核 API（显式写） |
|---|---|---|
| `claim <任务 id> [--claimant 标识]` | 领取任务（须已分诊「可派发」）→ 进「实现中」+ 响应内嵌工单上下文包 | POST /api/task/claim |
| `submit <任务 id> --evidence <清单文件> [--claimant 标识] [--timeout 秒]` | 提交完工证据清单（cmd/exit/note 三字段，D31 严格清单+引用式）——引擎逐条自己复跑判定，全过才置「待验收」 | POST /api/task/submit |

证据清单文件是纯文本（`cmd:`/`exit:`/`note:` 三行一组、空行分隔、# 注释）；命令全文输出留
运行记录（`note` 是它的引用），不贴回工单。完工结论只由引擎复跑全过触发（反收据）——
skill 不接受、也不生成任何自制收据。

## 需求起草流（research → 起草四件 → inbox/submit）

1. `research <需求文本或文档路径>` 出调研包（只读现算）；
2. 宿主 agent 按调研包起草四件：澄清问题清单 → 需求文档正式稿 → 验收标准草稿
   （每条 source 指回需求原文锚点、可自动化的标体检命令）→ 任务拆解草稿（带 covers 与
   挂载建议）——起草模板与 payload 结构见 SKILL.md；
3. 四件打包 `POST /api/inbox/submit`（kind=spec）进收件箱，人在鲸瞰工作台「需求起草」区
   逐件确认采纳（采纳=前端组合既有显式写端点按序落库，失败即停逐条报）；忽略后重新起草
   即「改后采纳」的人工路径。

## 前置条件

- 鲸瞰工作台桌面版（Spyhop.exe）或独立内核 `archmapd` 正在本机运行；
- Windows Python 3（标准库即可；命令一律 `python -X utf8` 避免中文输出编码问题）。

## 内核地址发现（与 dsh 插件同序）

1. 环境变量 `ARCHMAP_KERNEL_URL`；
2. `%ARCHMAP_HOME%/config.json` 的 `kernel_url`（`ARCHMAP_HOME` 缺省 `%APPDATA%/archmap`）；
3. 缺省 `http://127.0.0.1:8791`。

也可每次用 `--url http://127.0.0.1:<端口>` 临时指明。

## 安装（用户自行执行；逐宿主复制整个目录）

把本目录（`SKILL.md` + `spyhop.py`，README 可不复制）复制进宿主的 skill 目录，目录名保持 `spyhop`：

**Claude Code / .claude 宿主：**

```powershell
New-Item -ItemType Directory -Force "$HOME\.claude\skills\spyhop" | Out-Null
Copy-Item D:\coding\archmap\skill\SKILL.md,D:\coding\archmap\skill\spyhop.py "$HOME\.claude\skills\spyhop\"
```

**ZCode / .zcode 宿主：**

```powershell
New-Item -ItemType Directory -Force "$HOME\.zcode\skills\spyhop" | Out-Null
Copy-Item D:\coding\archmap\skill\SKILL.md,D:\coding\archmap\skill\spyhop.py "$HOME\.zcode\skills\spyhop\"
```

**dsh 宿主：** dsh 的 agent 工具挂载随派单轮做；当前形态可把目录复制到你的 dsh 工作区任意位置后直接以命令行调用 `spyhop.py`（本 skill 不注册 dsh 斜杠命令）。

> 卸载 = 删掉对应宿主目录里的 `spyhop` 文件夹。脚本零依赖、不缓存任何项目数据、不写宿主目录以外的任何文件。

## `open` 的两个可选环境变量

- `ARCHMAP_DESKTOP_EXE`：Spyhop.exe 全路径。脚本安装到宿主目录后无法按仓库相对位找到 exe；不设时 `open` 会如实说明未找到并给出本变量的用法。
- `ARCHMAP_DSH_URL`：dsh web 实例地址（如 `http://127.0.0.1:3181`）。不设时 `open` 输出 URL 模板并如实标注占位。

## 本机自检

```
python -X utf8 tools/skill_smoke.py
```

（仓库内跑：起一个临时内核 + 临时夹具仓，对五只只读工具与两只写类子命令做真调用冒烟；不碰真实仓、不写用户家目录。）
