# Spyhop（鲸瞰工作台）

**探出水面，看清全局；再潜下去，把事做完。**

把 SysML 式需求追溯链建在真实代码上的 **agent 工作台**：仓库扫描出代码结构，LLM 起草第一版功能图，agent 干活自动记账，引擎按申报清单逐条复跑保真——人只看图、只纠正、只验收。**图只是表现形式**，事实源永远是仓库里的真实代码，和随仓存放的 `.archmap/` 协议文件（纯文本 md + json）。

全链四件事：

- **账本**——agent 的活自动记账：任务/文档/坑/决策四本账挂在功能节点上，点功能就出账。谁计划改它、实际改了它、覆盖了它的验收，一眼翻清。
- **验收复跑**——agent 声称「做完了」不算数：交完工证据 = 申报命令清单，引擎逐条自己复跑；申报与复跑不一致，以引擎为准（红灯任务保持原状，零完工证据落档）。
- **执行联动**——`/spyhop` skill 派单流转（claim/submit）；AI 产出（需求起草/功能生成/会话采收）全进收件箱人审，采纳才落库，AI 绝不直写仓库。
- **可纠正画布**——无限画布上框选建功能、拖布布局、按日回放历史、缺口角标提示没验收的功能；每个节点可跳区域图，想看哪就点哪个。

> 命名口径：**Spyhop** 是英文主名（桌面程序 `Spyhop.exe`、npm 包 `dsh-spyhop`），「鲸瞰工作台」是界面中文名（窗口标题与页面左上角双名并列）。引擎内部代号（`archmap-core` / `archmapd`）保持不变；npm 与 crates.io 上的 `archmap` 是无关的同领域项目，注意区分。

## 一眼看清

**画布功能流程**——打开项目第一眼：功能、流程边、改动波及，全部从真实代码扫描生成（下图为内置演示项目）

![画布功能流程](docs/evidence/shots-round-0.1.0/p7-demo-canvas.png)

**区域图**——点任何节点展开它的局部关联（需求 → 任务 → 功能 → 文件），与大画布双向互跳

![区域图](docs/evidence/shots-round-0.1.0/p3-doc-reader.png)

**收件箱**——AI 产出全进这里逐条人审：改字、勾选文件、划掉流程边，采纳才落库

![收件箱](docs/evidence/shots-round-0.1.0/p4-inbox-cards.png)

## 安装（双轨任选，可并存）

### 轨道一：dsh 插件（npm 包 `dsh-spyhop`，装上即用）

```sh
dsh plugin --profile web add dsh-spyhop   # ① 安装
# ② 重启一次 dsh
# ③ 侧栏出现「鲸瞰工作台」入口，点开即用
```

三行装完就能用的原因：**Windows 内核随包分发**，重启 dsh 时自动拉起、生命周期跟随 dsh，不留常驻进程；本机已有内核（桌面版 Spyhop 或手动启动的 `archmapd`）会自动复用，绝不杀外部内核。本地源码直装：`dsh plugin --profile web add link:<仓库>/apps/dsh-plugin`。设 `ARCHMAP_KERNEL_SPAWN=0` 关闭兜底拉起；非 Windows 平台不内置内核，需设 `ARCHMAP_KERNEL_URL` 连远程内核或自行编译。

### 轨道二：桌面独立版（GitHub Release 下载）

到本仓库的 GitHub **Releases** 页下载（Windows）：

| 产物 | 适合 |
| --- | --- |
| `Spyhop-<版本>-setup.exe`（NSIS 安装包） | 常规安装，开始菜单与卸载器齐全，内置内核随包 |
| `Spyhop-<版本>-portable.exe` + `archmapd.exe`（内核伴件） | 免安装，解压即用 |

**自动更新**：安装版静默升级（验签 + 无感安装）；便携版下载新主程序、验签后原子替换、重启生效（只换主程序，内核不随便携替换）。启动时会静默检查更新（设置页可关），也可在设置页手动「检查更新 / 立即更新」。

第一次打开没有项目？总览/画布空态点**「打开演示项目」**，直达一张真图（内置 `demo/whale-notes` 种子仓）。

## /spyhop skill：agent 的命令行搭子

把 `skill/` 目录里的 `SKILL.md` + `spyhop.py` 两个文件复制进宿主的 skill 目录（目录名保持 `spyhop`）：

| 宿主 | 位置 |
| --- | --- |
| Claude Code | `~/.claude/skills/spyhop/` |
| ZCode | `~/.zcode/skills/spyhop/` |
| dsh | 复制到 dsh 工作区任意位置，命令行直接调用 `spyhop.py` |

八个子命令：只读五只 `status` / `where_is` / `context_pack` / `research` / `open`，写类两只 `claim` / `submit`（派单流转），加会话采收 `harvest`。脚本标准库零依赖、不缓存项目数据、不写宿主目录以外的任何文件。详见 [skill/README.md](skill/README.md)。

## 覆盖面对比（客观矩阵，不做评价）

覆盖面口径（2026-11）：UA、SoduWork、Whiteboard 各覆盖这条链路的**半区**；Spyhop 做**全链**。各家具体实现不在本表评价范围。

| 链路覆盖 | UA | SoduWork | Whiteboard | **Spyhop** |
| --- | --- | --- | --- | --- |
| 全链六环节（见下） | 半区 | 半区 | 半区 | **全链** |

全链 = 下面六个环节，缺一环就退回「图是图、账是账、活是活」：

1. **扫描真实代码出图**——功能流程、文件依赖、改动波及，全部从仓库扫描生成，不手画；
2. **SysML 式需求追溯**——需求 → 任务 → 功能 → 代码四层双向追溯，建在真实代码上；
3. **agent 行动自动记账**——任务/文档/坑/决策四本账挂功能节点；
4. **验收复跑**——引擎按申报清单逐条复跑，反收据；
5. **执行联动**——skill 派单 + 收件箱人审，AI 不直写库；
6. **可纠正画布**——框选建功能、拖布、回放、缺口角标，AI 初稿人来纠正。

## `.archmap/`：提交还是忽略（两种姿势，选一种）

**个人项目**——`.gitignore` 加一行，账本只留本机，仓库保持干净：

```gitignore
.archmap/
```

**团队协作**——把 `.archmap/` 提交进仓库：它是纯文本（md + json），可 diff 可 review；需求、功能、验收、坑与历史随仓共享，同事打开就有全量上下文。

## 开发者速览

两种形态共用同一份前端 `ui/` 与引擎 `core/`（`archmap-core` 引擎库 + `archmapd` loopback HTTP 守护）。接口契约见 [docs/api-contract.md](docs/api-contract.md)。

```sh
pnpm install                                             # 安装 workspace 依赖
cargo test --manifest-path core/Cargo.toml               # 内核测试
python -X utf8 tools/contract.py                         # 引擎黑盒契约回归
pnpm -C ui test && pnpm -C ui typecheck                  # 前端单测 + 类型检查
python -X utf8 tools/ui_smoke.py                         # 浏览器冒烟（真内核 + 无头浏览器）
python -X utf8 tools/build_desktop.py                    # 桌面版一键构建
node apps/dsh-plugin/scripts/build.mjs                   # dsh 插件构建
```

## License

[Apache-2.0](LICENSE)。

---

# Spyhop

**Surface to see the whole; dive to get it done.**

Chinese UI name: **「鲸瞰工作台」** (shown in the window title next to "Spyhop").

Spyhop is an **agent workbench** that builds a SysML-style requirements traceability chain on real code: the repository is scanned into a code structure, an LLM drafts the first feature map, agent work is auto-recorded into ledgers, and the engine re-runs declared commands to verify completion — humans only look at the map, correct it, and accept results. **The map is just a presentation form.** The source of truth is always the real code in your repository, plus the `.archmap/` protocol files stored alongside it (plain-text md + json).

Four things, one chain:

- **Ledgers** — agent work is recorded automatically: tasks / docs / pits / decisions, four ledgers attached to feature nodes. Click a feature to see who planned to touch it, who actually did, and which acceptance items cover it.
- **Acceptance re-runs** — an agent claiming "done" proves nothing: completion evidence is a declared command list, and the engine re-runs every entry itself. If the declaration and the re-run disagree, the engine wins (the task stays red, zero completion evidence is archived).
- **Execution linkage** — the `/spyhop` skill drives the work order flow (claim/submit); all AI output (requirement drafts / feature generation / session harvest) goes through the inbox for human review, and lands in the repository only after you accept it. AI never writes the repository directly.
- **Correctable canvas** — an infinite canvas where you box-select files into features, drag layouts, replay history by day, and read gap badges on unaccepted features; every node opens its local region map. Click anything to navigate to it.

> Naming: **Spyhop** is the primary name (desktop app `Spyhop.exe`, npm package `dsh-spyhop`); 「鲸瞰工作台」 is the Chinese UI name. Internal engine codenames (`archmap-core` / `archmapd`) are unchanged. Note that `archmap` on npm and crates.io is an unrelated project in the same space.

## See it in one glance

**Feature-flow canvas** — the first thing you see when a project opens: features, flow edges, and change blast radius, all generated from real code (built-in demo project shown below)

![Feature-flow canvas](docs/evidence/shots-round-0.1.0/p7-demo-canvas.png)

**Region map** — click any node to expand its local relations (requirement → task → feature → files); jumps both ways with the full canvas

![Region map](docs/evidence/shots-round-0.1.0/p3-doc-reader.png)

**Inbox** — every AI proposal lands here for human review: edit text, pick files, cross out flow edges; adoption writes to the repository

![Inbox](docs/evidence/shots-round-0.1.0/p4-inbox-cards.png)

## Install (two tracks, pick either; they can coexist)

### Track 1: dsh plugin (npm package `dsh-spyhop`, works out of the box)

```sh
dsh plugin --profile web add dsh-spyhop   # ① install
# ② restart dsh once
# ③ the "鲸瞰工作台" entry appears in the sidebar — click and go
```

Why three lines are enough: the **Windows kernel ships inside the package**. It is spawned automatically when dsh restarts, its lifecycle follows dsh, and no daemon is left behind. If a kernel already exists on the machine (the desktop app or a manually started `archmapd`), it is reused — external kernels are never killed. To install from a local checkout: `dsh plugin --profile web add link:<repo>/apps/dsh-plugin`. Set `ARCHMAP_KERNEL_SPAWN=0` to disable the fallback spawn; on non-Windows platforms no kernel is bundled — set `ARCHMAP_KERNEL_URL` to reach a remote kernel or build one yourself.

### Track 2: Desktop app (download from GitHub Releases)

Grab it from this repository's GitHub **Releases** page (Windows):

| Artifact | For |
| --- | --- |
| `Spyhop-<version>-setup.exe` (NSIS installer) | Regular install, with Start-menu entry, uninstaller, and the bundled kernel |
| `Spyhop-<version>-portable.exe` + `archmapd.exe` (kernel companion) | No-install, unzip and run |

**Auto-update**: the installed build upgrades silently (signature-verified, passive install); the portable build downloads the new main program, verifies the signature, swaps it in atomically, and takes effect on relaunch (only the main program is replaced — the kernel is not swapped by portable updates). Updates are checked silently at startup (can be turned off in Settings), or manually via "Check for updates / Update now".

No project on first launch? Click **"打开演示项目" (Open demo project)** in the empty overview/canvas to land straight on a real map (the bundled `demo/whale-notes` seed repo).

## The /spyhop skill: your agent's CLI companion

Copy `SKILL.md` + `spyhop.py` from the `skill/` directory into your host's skill directory (keep the folder name `spyhop`):

| Host | Location |
| --- | --- |
| Claude Code | `~/.claude/skills/spyhop/` |
| ZCode | `~/.zcode/skills/spyhop/` |
| dsh | copy anywhere inside your dsh workspace and call `spyhop.py` from the command line |

Eight subcommands: five read-only (`status` / `where_is` / `context_pack` / `research` / `open`), two write (`claim` / `submit`, the work-order flow), plus session harvest (`harvest`). The script is standard-library only, caches no project data, and writes nothing outside the host directory. See [skill/README.md](skill/README.md).

## Coverage comparison (objective matrix, no editorializing)

Coverage scope (Nov 2026): UA, SoduWork, and Whiteboard each cover **half** of this chain; Spyhop covers the **whole chain**. The vendors' implementations are out of scope for this table.

| Chain coverage | UA | SoduWork | Whiteboard | **Spyhop** |
| --- | --- | --- | --- | --- |
| The six stages below | half | half | half | **full chain** |

The full chain is the six stages below — miss one and you are back to "the map is a map, the ledger is a ledger, the work is work":

1. **Map from real code** — feature flow, file dependencies, and change blast radius are all generated by scanning the repository, never hand-drawn;
2. **SysML-style traceability** — requirement → task → feature → code, bidirectional, built on real code;
3. **Auto-recorded agent work** — tasks / docs / pits / decisions attached to feature nodes;
4. **Acceptance re-runs** — the engine re-runs the declared list entry by entry; receipts are not accepted;
5. **Execution linkage** — skill work orders + inbox human review; AI never writes directly;
6. **Correctable canvas** — box-select features, drag layouts, replay, gap badges; humans correct the AI draft.

## `.archmap/`: commit it or ignore it (two postures, pick one)

**Personal project** — add one line to `.gitignore`; the ledger stays local and the repository stays clean:

```gitignore
.archmap/
```

**Team collaboration** — commit `.archmap/` to the repository: it is plain text (md + json), diffable and reviewable; requirements, features, acceptance, pits, and history travel with the repo, so teammates get the full context on open.

## Developer quickstart

Both forms share one frontend `ui/` and one engine `core/` (the `archmap-core` engine library + the `archmapd` loopback HTTP daemon). API contract: [docs/api-contract.md](docs/api-contract.md).

```sh
pnpm install                                             # install workspace dependencies
cargo test --manifest-path core/Cargo.toml               # kernel tests
python -X utf8 tools/contract.py                         # black-box engine contract regression
pnpm -C ui test && pnpm -C ui typecheck                  # frontend tests + typecheck
python -X utf8 tools/ui_smoke.py                         # browser smoke (real kernel + headless browser)
python -X utf8 tools/build_desktop.py                    # one-shot desktop build
node apps/dsh-plugin/scripts/build.mjs                   # dsh plugin build
```

## License

[Apache-2.0](LICENSE).
