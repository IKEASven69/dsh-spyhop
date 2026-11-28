# archmap 引擎接口契约 v0

- 落盘日期：2026-11-08（K1）。本文档是引擎 HTTP 接口的唯一权威（取代 PLAN §3 的草案地位）；`.archmap/` 文件协议的字段定义仍在 PLAN §4。
- 版本规则：**只允许加字段、加端点，不允许改名、不允许删除**；破坏性变更必须升协议版本并在本文档记录迁移说明。
- 实现状态随切片推进见 §6，不属于契约本体。

## 1. 总则

- archmapd 只监听 `127.0.0.1:<port>`，不监听外网地址。
- 请求/响应 body 均为 JSON（UTF-8），`Content-Type: application/json`。
- 错误统一 `{"error": {"code": "...", "message": "..."}}` + HTTP 4xx/5xx，错误码表见 §5。
- HTTP/1.1 keep-alive；客户端必须复用连接（预算：loopback 往返 ≤ 5ms/请求，K9 实测回填）。
- `/api/health` 只读内存，不碰磁盘（AnyFind 教训：每请求重读配置实测 15-25ms）。
- `version` 字段返回 archmapd 的 crate 版本（workspace 统一版本）。
- HTTP 层约束：请求 body 只支持 `Content-Length` 定长（不支持 `Transfer-Encoding`）；body 上限 16 MiB；请求头上限 64 KiB / 100 个；支持 `Expect: 100-continue`；连接空闲 30s 断开；同时连接上限 64。
- 传输层守卫（防 DNS rebinding 与浏览器跨站写请求）：
  - `Host` 头若存在，必须是 `127.0.0.1:<port>` 或 `localhost:<port>`，否则 403 `forbidden`；
  - 写请求（GET/HEAD/OPTIONS 以外）必须 `Content-Type: application/json`，否则 415 `unsupported_media_type`；
  - 写请求带 `Origin` 头时，来源必须在白名单内，否则 403 `forbidden`。白名单 = 内核自身来源（`http://127.0.0.1:<port>`、`http://localhost:<port>`，即同源页面）∪ 环境变量 `ARCHMAP_ALLOW_ORIGINS`（逗号分隔的 `http(s)://host[:port]`，F1 增补，供 ui 浏览器直连 `?kernel=` 使用；所有 e2e 的白名单一律指向测试 vite 端口，不指向用户日常端口）；
  - 白名单来源的响应带 `Access-Control-Allow-Origin: <来源>` + `Vary: Origin`；`OPTIONS` 预检在 Host 合法且 Origin 在白名单内时回 200 + `Access-Control-Allow-Methods: GET, POST, OPTIONS` + `Access-Control-Allow-Headers: Content-Type`，否则 403。两个壳经各自的代理（Tauri invoke / dsh 插件 host 半）转发，不带浏览器 Origin，不受白名单影响。

## 2. 端口与发现（D10）

- 缺省端口 **8791**（避开已知占用：3080 主 dsh 实例、8155 老测试实例、8790 AnyFind、8139 hippo gui、5173 vite、3180 whale-scout 测试实例、52155 Electron boot）。
- 端口被占时退让：bind `127.0.0.1:0` 由系统分配，并把实际地址写回配置。
- 命令行：`archmapd [--port <n>]`；缺省 8791；`--port 0` 直接由系统分配；显式指定的端口不可用（被占或落在系统保留端口段）同样退让。
- 应用数据根目录：环境变量 `ARCHMAP_HOME`（缺省 `%APPDATA%/archmap`），内含 `config.json`。扫描缓存不放 ARCHMAP_HOME：放 `<用户主目录>/.archmap/cache/<项目路径哈希>/`，可用环境变量 `ARCHMAP_CACHE_HOME` 覆盖（K8 实装）。**所有 e2e 一律把 `ARCHMAP_HOME` 与 `ARCHMAP_CACHE_HOME` 指向临时目录**，不写真实 AppData、不写缺省缓存目录。
- archmapd 启动时把 `{"kernel_url": "http://127.0.0.1:<实际端口>"}` 写进 `$ARCHMAP_HOME/config.json`（无论是否退让都写实际地址）。
- 内核地址发现顺序（消费方）：① 环境变量 `ARCHMAP_KERNEL_URL`；② `$ARCHMAP_HOME/config.json` 的 `kernel_url`；③ 缺省 `http://127.0.0.1:8791`。
- 健康确认：消费方用 `/api/health` 的 `service:"archmap"` + `version` + `data_dir` 三样确认端口上是不是自己的内核。

## 3. 写仓纪律（验收 6 的前提）

**只有显式写操作**才会在目标仓里创建或修改 `.archmap/` 下的文件：
`project/init`、`feature/create`、`feature/update`、`feature/delete`、`features/flow`（0.1.0 主菜A 增补）、`layout/save`、`source/bind`、`reanchor/confirm`、`workspace/save`、`workspace/delete`（后两项第 5 轮 S5 增补）、`task/*`（含 M3 R3a 增补的 `task/claim`·`task/submit`——submit 的证据复跑还会逐条追加 `checks.jsonl` 与 `check` 事件）、`pit/*`（M2 第 2/3 轮增补）、`memory/create`、`memory/update`（scope=project）、`memory/delete`（scope=project）、`memory/prefs`（M2 第 3 轮增补）、`inbox/dismiss`（M2 第 4 轮增补）、`checks/run`（M2 第 5 轮增补）、`checks/waive`（M3 R1a 增补）、`inbox/submit`、`spec/*`（M3 R1b 增补）、`events/progress`（0.2.0 P6 增补——只追加一条 progress 事件，见 §4「事件推送」）。`GET /api/generate/seed`（0.1.0 主菜A）与 `GET /api/events/stream`（0.2.0 P6）为只读端点，不在此列。

以下操作**从不写仓**：`health`、`project/open`、`scan`、`graph`、`layout` 读取、`events` 读取、`workspace/list`、`workspace/load`、`memory` 读取（GET）。

- 例外（M2 第 3 轮增补）：`memory/update` / `memory/delete` 带 `scope:"personal"` 时写的是引擎个人记忆目录 `ARCHMAP_USER_MEMORY`（缺省 `~/.archmap/memory/`，PLAN §10-6 / §11.8-5 默认口径）——那是产品数据目录，不属于任何用户仓，**不受写白名单约束、不建项目骨架**；操作仍在当前打开项目的 events.jsonl 追加一条 `memory` 事件（`refs.scope:"personal"`）留审计轨迹。

- **事件署名 `actor`（0.1.1 铺垫增补，加可选字段不改名）**：上列会往 events.jsonl 追加事件的写端点，请求体都接受可选字段 `actor`——**谁做的这笔操作**，落进事件的 `actor`。范围（26 个端点）：`feature/create`·`feature/update`·`feature/delete`、`features/flow`、`reanchor/confirm`、`workspace/save`·`workspace/delete`、`source/bind`（绑定与解除绑定同端点）、`task/create`·`task/update`·`task/delete`·`task/claim`·`task/submit`（submit 证据复跑产生的 `check` 事件同署名）、`spec/create`·`spec/update`·`spec/delete`、`pit/create`·`pit/update`·`pit/delete`、`memory/create`·`memory/update`·`memory/delete`·`memory/prefs`、`inbox/dismiss`、`checks/run`、`checks/waive`。webmcp 转发工具（`create_feature`·`update_feature`·`delete_feature`·`reanchor_confirm`·`claim_task`·`submit_result`）的 `args` 原样转交，`args.actor` 同样生效。
  - 口径：trim；**缺省或空白 → 「你」**（不带 `actor` 的旧客户端写入的事件与此前逐字节同形，零影响）；非字符串或超过 4096 字符 → `bad_param` 且零写入零入史（校验先于任何落盘与子进程）。引擎**不认证**——调用方自报、如实记录（与 `inbox/submit` 的 `by`、`checks/waive` 的 `by` 同款纪律）。
  - `actor` 不是可更新字段：`feature/update`·`task/update`·`spec/update`·`pit/update`·`memory/update` 只带 `actor` 仍按「至少提供一个可更新字段」拒绝。
  - 与既有标识的分工：`task/claim`·`task/submit` 的 `claimant` 是**经办人**（落工单 `agent` 字段与领取事件 `refs.agent`），`checks/waive` 的 `by` 是**签字人**（落豁免记录与 `refs.by`），`actor` 是**这笔事件记在谁名下**——三者各司其职，互不替代。`inbox/submit` 不设 `actor`，沿用既有 `by` 作事件署名（它就是本字段的先例模板）。
  - 不追加事件的写端点（`project/init`、`layout/save`、`history/restore`）没有事件可署名，不设该字段（请求里带了也无效果，不报错）。
  - **`events/progress` 例外（0.2.0 P6 增补）**：同样接受可选 `actor`，但**缺省是「agent」不是「你」**——进度上报的调用方是干活的 agent，不是界面操作者（该端点不在上列 26 个之内，见 §4「事件推送」）。

- 只读模式打开的项目（无 `.archmap/`），扫描事件不落 events.jsonl，扫描态只进引擎缓存目录（K8 起 `ARCHMAP_CACHE_HOME`，缺省 `<用户主目录>/.archmap/cache/`）。
- 首个显式写操作时惰性建骨架；`project/open` 一个没有 `.archmap/` 的项目本身不算写操作。
- `$ARCHMAP_HOME/config.json` 与 `ARCHMAP_CACHE_HOME` 下的缓存属应用数据目录，不属于任何用户仓。
- 保鲜（K8）：scan/graph 的 rename 检测与视图跟随只读 git、只在内存套映射；协议文件改写的唯一路径是 `reanchor/confirm`（下条已列）。改名映射在确认前存引擎缓存目录的 `pending`，跨内核重启存续。
- 真实仓中只允许 dsh-whale-scout 被写入 `.archmap/`（M1 验收 4 的预期产物）；hippo、anyfind 只读打开。
- **写白名单（K6 增补，引擎侧闸门）**：环境变量 `ARCHMAP_WRITE_ALLOWLIST`（分号分隔的项目绝对路径；未设置或全空白 = 不限制）。设置后，上列显式写操作的目标项目不在名单内时一律 403 `write_forbidden`、零写入（open 等只读端点不受影响）；路径比对经 canonicalize 归一（大小写/分隔符不敏感，名单项须为绝对路径）。e2e/契约脚本用它落实上一条纪律：白名单只放 dsh-whale-scout 与沙箱项目，hippo、anyfind 的写请求在引擎层被拒。
- **例外（0.2.0 P9 增补）**：`skill/install`（§4「使用说明安装」）写的是 `ARCHMAP_SKILL_HOME`（缺省 `%USERPROFILE%`）之下固定枚举的工具技能目录，不属于任何用户仓，**不受写白名单约束**（名单管项目写入；契约实测名单内核安装照常成功、零项目写入）。
- 前端约定（F2，两个壳共用同一份 ui）：只读打开的项目拖动只存会话内存，**不调用** `layout/save`（否则会触发惰性建骨架写进只读仓）；用户在项目详情里显式点「初始化 .archmap/」后才写回。相机只在用户主动改动（平移/滚轮/缩放按钮/适应/总览/聚焦）且单项目、已初始化时防抖写回；装载与切换模式时的自动适应不写盘。
- 前端约定（F4 增补）：框选建功能/编辑/删除全部经 `feature/create` / `feature/update` / `feature/delete` 写回，前端不直接读写任何 `.archmap/` 文件。对只读打开的项目，建功能抽屉在提交前明示「将在该目录写入 .archmap/」（首个写操作由引擎惰性建骨架）；真实仓按上一条白名单纪律，引擎侧拒绝名单外写入。
- 前端约定（F5 增补）：重锚横幅只由引擎 meta 驱动——`graph.reanchor === true`（或 K8 起引擎给出的 `reanchor_ratio ≥ 0.3`）才显示，前端不自行推算失效比例；「确认重锚」把引擎 `reanchor_mappings` 原样回传 `reanchor/confirm`（K8 实装），确认后才改写协议文件。K8 之前真内核 `reanchor` 恒 false、无比例字段，横幅不出现（前端不造数据）；mock 演示通道（`?mock=1&demo-reanchor=1`）模拟 K8 口径供测试。
- 前端约定（S5 增补，工作区）：工作区文件只经 `workspace/save` / `workspace/delete` 写、经 `workspace/list` / `workspace/load` 读，前端不直接读写 `.archmap/workspace/`。**切换工作区不写任何仓**：`workspace/load` 只读，恢复相机/图层/模式/选中只改前端会话状态（不调用 `layout/save`——只读项目不会因切换被惰性建骨架，已初始化项目的 layout.json 相机也不因切换被改写）。保存的宿主项目 = 当前选中项目里第一个已初始化的，没有则取第一个选中项目，此时保存弹窗明示「将在该目录写入 .archmap/」（首个写操作由引擎惰性建骨架）；真实仓照白名单纪律，名单外保存被引擎 403 拒绝。

## 4. 方法表 v0

### GET /api/health

响应 200：

```json
{ "ok": true, "service": "archmap", "version": "0.1.0", "data_dir": "C:\\…\\archmap", "projects": ["<已注册会话的项目绝对路径>"] }
```

### POST /api/project/open

请求 `{"path": "<项目绝对路径>", "exclude": ["dir/", "…"]?}`：

- 项目有 `.archmap/`（以 `features.json` 存在为准）：读 sources.json，`mode=initialized`，exclude 以 sources.json 为准（请求里的 exclude 忽略；sources.json 缺失按空 exclude）；features.json / sources.json 损坏或版本不符返回 `protocol_error`。
- 没有：`mode=readonly`，exclude 只存会话内存，不落盘。
- open 从不写仓。`head`/`dirty` 由保鲜（K8）填充，此前恒 `null`/`false`。

响应 200：`{"project":"<归一化绝对路径>","mode":"initialized","exclude":["…"],"head":null,"dirty":false}`

错误：`bad_param`（缺 path / 非绝对路径 / 目录不存在 / exclude 校验不符——含空项、绝对路径、盘符、反斜杠或 `..`）；`protocol_error`。

### POST /api/project/init

请求 `{"path": "<项目绝对路径>", "exclude": ["dir/", "…"]?}`。在目标仓创建 `.archmap/` 骨架：`tasks/ pits/ memory/` 三个目录 + `features.json layout.json sources.json events.jsonl` 四个协议文件（初值见 PLAN §4；events.jsonl 为空文件）。`exclude` 落进 sources.json：请求未给时取该项目只读会话的 exclude，再没有则为空。四个协议文件任一已存在则拒绝且不改动任何文件；中途失败回滚本次创建的文件与目录。

响应 200：`{"project":"…","created":[".archmap/features.json",".archmap/layout.json",".archmap/sources.json",".archmap/events.jsonl",".archmap/tasks/","…"]}`（POSIX 风格相对路径；已存在的库目录不列入）

错误：`bad_param`（缺 path / 非绝对路径 / exclude 非法）；`path_not_found`；`already_initialized`。

### GET /api/graph?project=&layers=feature,code&detail=dir,file

- `project=demo` 返回内置 fixture 图（演示/接线用，形状稳定，不读写任何磁盘项目）。
- 真实项目须先 open。feature 层每次请求从 features.json 读取（文件协议是唯一数据源，手改即时反映）：`features` 原样返回，`nodes` = 每个功能一个 `feature:<id>` 节点 + 其声明文件的 `file:<relpath>` 节点（去重），`edges` = 功能 → 文件的 `mount` 边，`mounts` = 每功能挂载的不同文件数；只读项目 feature 层为空。
- `flowEdges`（0.1.0 主菜A 增补）：features.json 可选顶层 `flowEdges[]` 原样透出（条目 `{id,from,to,label?,source?}`，无边 = 空数组不是缺键不是 null）；**失联标注**——from/to 指向的功能 id 已不存在（写侧校验后功能又被删除）的边带 `missing` 键（`["from"]`/`["to"]`/两者），同 covers 读侧容忍先例：不崩、不改写用户数据，派生视图如实标注。
- code 层（K4 实装 JS/TS；K5 实装 Rust 方言）：来自扫描，结果驻会话内存。**会话尚无扫描结果时惰性首扫**（一次全量，见 `/api/scan`），此后复用缓存，直到显式 `POST /api/scan` 刷新。
  - 节点：`file:<relpath>`（入图文件，含非代码文件——它们是无边节点）与 `dir:<relpath>`（目录，从属关系由 key 路径前缀表达，不建包含边）、`module:<specifier>`（外部依赖：裸 import 说明符（`react`、`node:fs`、`@scope/pkg`）与 `dsh.client.inject` 注入清单，去重；Rust 仓里为代码引用的外部 crate 名，依赖键按代码写法归一（`windows-sys` → `windows_sys`））。
  - 边：`import`（静态 `import`/`export … from`、动态 `import()`、CommonJS `require`，端点为仓内文件或 module 节点；Rust 的 `use` / `crate::` / `super::` / `self::` / 限定路径边同用此 kind，目标到 **mod 级**——按 Cargo 目标的 mod 树解析，剥掉尾部项段（类型/函数/常量名）；同端点去重）；`inject`（`dsh.client.inject` 宿主注入补边，client 入口文件 → `module:<spec>`；入口 = `exports["./client"]` 指向的文件，缺省 `client.js`，须真实入图）；`mod`（K5，Rust `mod x;` 声明边：声明者文件 → 子模块文件；内联 `mod x { … }` 不建边；同一对文件多条声明合并为一条）。
  - mod 边可选携带 `cfg` 字段（K5 新增，字符串）：声明处合取后的 `#[cfg(…)]` 谓词原文（如 `"windows"`）；无条件或已合并的 mod 边不带该键。
  - Rust 方言（K5）：Cargo 清单只读发现（含 workspace 外的独立 crate，如 anyfind 的 `apps/desktop/src-tauri`）→ 每个编译目标（lib/bin/test/bench/example/build script）独立一棵 mod 树；`#[cfg(not(windows))]` 的外部文件模块不入树不出边（cfg 为假的内联模块保留）；`#[path]`、目录属主、非 `mod.rs` 风格子目录按 Rust 参考规则落位；本地 path 依赖与包自身 lib 名自引用落到对方 lib 树，其余 crate 名 → `module:` 节点；`self::`/`super::` 按路径所在的内联模块链起算（`mod tests { use super::*; }` 的 `super` 是文件模块本身）；解析到发起文件自身的路径（自环）不建边。
  - 相对说明符按四方言映射解析（显式后缀原样命中；`.js`→`.ts/.tsx/.jsx`、`.mjs`→`.mts` 等 NodeNext 替换；无后缀追加 + 目录 `index.*`）；未命中不建边，计数进 `stats.unresolved`（evidence 口径）。
- 剪枝（K4；M2 第 1 轮按候选池 #3 增 `.zcode*`）：**默认清单按目录名任意层级递归剪** `node_modules/ target/ dist/ out/ .git/ .archmap/ .tmp*/ .zcode*/`（`.tmp*`、`.zcode*` 前缀；`.archmap/` 是本引擎协议数据目录，不进代码图；`.zcode*` 是 ZCode 工作流草稿/运行产物目录，与项目代码无关——whale-scout 实测与决策依据见 docs/evidence/round-m2-1.md 候选池节）；**按仓 exclude**（sources.json 或 open 会话参数）为相对项目根的路径前缀（段对齐，如 `lib/`、`web/dist/`），两层叠加。引擎不做 hash 启发式（确定性拍板）。
- `layers`/`detail` 过滤（K4 起生效）：`layers` 含 `feature` → feature 层（feature 节点 + mount 边及其端点 file 节点）；含 `code` → code 层；`detail` 含 `dir` → dir 节点；含 `file` → file + module 节点与全部 code 边。缺省全选；非法取值 `bad_param`；回显于响应。
- `timings`：code 层所用扫描结果的计时（惰性首扫或最近一次显式 scan；只请求 feature 层时为零值）。
- `head`（K8）：项目 git HEAD（40 位全 hash；open 时读一次、惰性首扫/显式 scan 后刷新）；非 git 仓或 git 不可用为 null。`dirty` 恒 false（工作区脏检测未实装；HEAD 变化经保鲜通道报告，见 scan 与 reanchor meta）。
- `uncommitted`（M2 第 5 轮·后半，D20）：项目仓当前未提交条目数 = `git status --porcelain` 非空行数（每行算一项，含带引号路径行——计数不需还原路径；只读 git 现算、引擎绝不自动 git 提交）；非 git 仓 / git 不可用为 null，界面不显示。`demo` fixture 无仓 → null。
- **保鲜 meta（K8）**：引用集 = features.json 各 files[] ∪ layout.json 的 `file:` key；失效 = 引用不在当前扫描文件集；比例 = 失效/引用总数。会话有扫描（live 集）时判定：
  - 失效比例 ≤ 30%：**视图自动跟随**——`features[].files` 与 `layout?merge=1` 在内存里套改名映射（功能挂新路径、旧坐标原样挂到新 key），**features.json/layout.json 磁盘字节不动**（跟随不是写操作）；`reanchor=false`，`reanchor_ratio` 为跟随后的剩余失效比例（可跟随的改名跟随后归零）；`reanchor_mappings` 列出已套用的映射（confirm 可随时显式落盘，不必等 30%）。
  - 失效比例 > 30%：视图**不**跟随（如实呈现失效），`reanchor=true`，`reanchor_ratio` 为磁盘原始失效比例，`reanchor_mappings` 列出待确认映射 `{from,to}[]`（F5 横幅数据源，confirm 原样回传）。
  - 无 live 集（从未扫描，如 `layers=feature`）：不判定，原样输出磁盘引用、meta 恒零。只读项目（无引用）恒不触发。
  - 映射来自扫描时 HEAD 区间 `git diff --name-status -M`（详见 scan 端点），只读 git；映射在确认前存引擎缓存目录（跨内核重启存续），存续期间 graph meta 稳定报出。

响应 200：

```json
{
  "project": "…", "layers": ["feature", "code"], "detail": ["dir", "file"],
  "features": [ { "id": "F1", "name": "…", "note": "…", "files": ["lib/a.mjs"] } ],
  "flowEdges": [ { "id": "e1", "from": "F1", "to": "F2", "label": "…", "source": "llm" } ],
  "nodes": [ { "key": "feature:F1", "kind": "feature", "label": "…" },
             { "key": "file:lib/a.mjs", "kind": "file", "label": "a.mjs" },
             { "key": "dir:lib", "kind": "dir", "label": "lib" },
             { "key": "module:react", "kind": "module", "label": "react" } ],
  "edges": [ { "from": "feature:F1", "to": "file:lib/a.mjs", "kind": "mount" },
             { "from": "file:lib/a.mjs", "to": "module:react", "kind": "import" },
             { "from": "file:client.js", "to": "module:@deepseek-ai/dsh-client-runtime", "kind": "inject" } ],
  "mounts": { "F1": 1 },
  "head": null, "dirty": false,
  "uncommitted": 3,
  "reanchor": false, "reanchor_ratio": 0.0, "reanchor_mappings": [],
  "timings": { "scan_ms": 0, "parse_ms": 0, "graph_ms": 0, "total_ms": 0 }
}
```

节点 key 约定：`feature:<id>` / `file:<relpath>` / `dir:<relpath>` / `module:<specifier>`（relpath 为 POSIX 风格 `/`，相对项目根；module 的 specifier 为原样说明符，可含 `@scope/`、`node:` 前缀与子路径）。边的 from/to 必须都在节点集合内。

错误：`bad_param`（缺 project / layers、detail 取值非法）；`project_not_open`（`demo` 除外）；`protocol_error`（features.json 损坏或版本不符）。

### POST /api/scan（K4 实装 JS/TS；K5 实装 Rust 方言；K8 增量与保鲜）

请求 `{"project":"…","mode":"full"|"incremental"}`（`mode` 缺省 `full`）。

- 执行一次扫描（tree-sitter JS/TS 方言解析，见 graph 端点的边/节点/剪枝语义），结果替换会话缓存并作为此后 `graph` code 层的数据源。**从不写目标仓**（K8）：扫描产物与增量态写引擎自己的缓存目录（`ARCHMAP_CACHE_HOME`，缺省 `<用户主目录>/.archmap/cache/<项目路径哈希>/cache.json`），缓存含 mtime/size/内容 hash/HEAD；缓存损坏或缺失自动全量重建。
- `mode=full`：全部重新解析（不吃缓存产物），但把新产物写回缓存。`mode=incremental`（K8 实装）：逐文件比对 mtime+size——一致直接复用缓存解析产物（不读盘）；不一致再读盘比内容 hash，hash 相同（touch）仍复用；只有内容真变的文件重新解析。**单文件增量不再等效 full**（K4 缺口收口）；增量与全量的图结果除 timings 外逐字段一致。
- **rename 检测（K8，D6）**：缓存里的上次扫描 HEAD 与本次 HEAD 不同时，执行一次区间级 `git diff --name-status -M --diff-filter=R <old> <new>`（只读 git，`git -C <目标仓>`），映射进响应 `changes.renamed`（`{"from","to"}[]`）并存入缓存 pending（跨内核重启存续；二段改名链式改写 old→new）。**检测不改写协议文件**——视图跟随与落盘见 graph meta 与 `reanchor/confirm`。
- `changes` 相对**会话内上一次扫描快照**（K4 内存级 diff；首扫 `added` = 全部入图文件）。
- `cache`（K8 增补字段）：`{"reused","rehashed","parsed"}`——mtime+size 命中复用数 / 内容 hash 命中复用数 / 本轮真正解析数；三项之和 = 可解析文件总数。
- `head`（K8）：本轮扫描时的 git HEAD（非 git 仓 null）；`reanchor`（K8）：失效比例 >30% 的重锚判定（与 graph meta 同口径）；`pending`（K8）：缓存中的未确认映射。
- `timings` 为本次扫描实测（`scan_ms` 遍历剪枝 / `parse_ms` 读文件+解析（K8 起 .rs 的读盘解析也计入） / `graph_ms` 说明符解析+建图 / `total_ms` 全程）。
- `stats`（K4 增补字段）：`files` 入图文件数、`dirs` 目录数、`modules` 外部模块数、`parsed` 尝试解析的 JS/TS 文件数、`unparsed` 解析失败降级为无边节点的文件数（非 UTF-8 等；语法错误容错解析不算失败）、`unresolved` 相对说明符未命中的缺边计数、`import_edges` / `inject_edges` 边数、`pruned_default` / `pruned_exclude` 两层剪枝命中的目录数。
- `stats`（K5 增补字段，Rust 方言细分）：`mod_edges` mod 声明边数、`rs_files` 入图 .rs 数、`rs_parsed` / `rs_unparsed` 解析成功/失败数、`crates` Cargo 编译目标数、`orphan_rs` 不属于任何 mod 树的 .rs 数（清单缺失/损坏、编译目标被剪、cfg 排除、非目标文件）、`cfg_windows_mods` cfg 谓词含 windows 的模块数（Windows 宿主上存在，调研口径）、`local_dep_edges` 跨 crate 指向项目内的边数、`external_dep_edges` 指向外部 crate 的边数。

响应：`{"project":"…","mode":"full","head":"…","reanchor":false,"pending":[{"from","to"}],"timings":{"scan_ms","parse_ms","graph_ms","total_ms"},"cache":{"reused":0,"rehashed":0,"parsed":0},"changes":{"added":[],"removed":[],"renamed":[{"from","to"}]},"stats":{…}}`

错误：`bad_param`（缺 project / mode 非法）；`project_not_open`。

### GET /api/scan/progress?project=（P8 桌面批增补；只读零写入）

扫描进度现值（P8 桌面批·进度阶段文案的数据源）：`{"project":"…","scanning":<bool>,"seen":<n>,"total":<n>}`。

- `scanning`：该项目当前是否有一轮扫描在跑（`do_scan` 起置 true，结束翻 false）。
- `seen` / `total`：本轮已过的文件数 / 本轮总文件数（总 = 遍历剪枝后入扫描的全部条目，含不解析的扩展名；进度逐条递增不跳号）。扫描结束保留终值（`scanning=false`，`seen==total`）。
- 项目已打开但从未扫描 → 全 0（`scanning=false`）；进度表按项目键与会话同归一，与会话表分锁（扫描期间高频刷新不阻塞读会话请求）。
- 语义边界：只读现算，不触发扫描本身（扫描仍由 graph 惰性首扫或 `POST /api/scan` 驱动）；无会话无进度。

错误：`bad_param`（缺 project）；`project_not_open`。

### POST /api/feature/create（K6 实装）

请求 `{"project","name","note"?,"files":[relpath]}` → `{"id":"F<n>","initialized":<bool>}`（写回 features.json 并追加 feature 事件）。

- 项目须先 open；只读会话首个写操作惰性建骨架（exclude 取会话值，同 layout/save），`initialized` 标记本次是否建了骨架。
- `name` 必填（trim 后非空）；`note` 可选（trim，空白视为无备注，不落盘该键）；`files` 必填（允许空数组）。
- `files[]` 校验：仓内相对路径、POSIX 风格 `/`——禁绝对路径、盘符、UNC、反斜杠、空段（`//`、尾 `/`）、`.`/`..` 段，单条 ≤ 4096 字符；重复项去重保序。
- id 由引擎编 `F<n>`：现有 `F<数字>` 形态 id 的最大 n + 1（无则 F1）；单调递增不复活已删除的 id（events.jsonl 只追加、layout 允许孤儿 key，复活会让两者歧义）。用户自编的非 `F<n>` id 不参与编号计算。
- 写回走协议层（版本头校验 + 2 空格缩进 + 末尾换行的确定性字节）；同时向 events.jsonl 追加 `kind:"feature"` 事件（`refs.feature` = id，sum 如 `创建功能「name」挂 N 文件`）。
- 不动 layout.json（布局覆盖层允许孤儿 key，合并是 K7 的职责）。

错误：`bad_json`；`bad_param`（缺 project/name/files、name 空、files 非法、类型错误）；`project_not_open`；`write_forbidden`；`protocol_error`（features.json 损坏或版本不符，原文件不被覆盖）。

### POST /api/feature/update（K6 实装）

请求 `{"project","id","name"?,"note"?,"files"?}` → `{"ok":true}`；错误 `feature_not_found`。

- `name`/`note`/`files` 至少给一项，否则 `bad_param`；给出的字段覆盖，缺省字段不动。
- `note` 三态：缺省 = 不动；`null` 或空白字符串 = 清除（features.json 不落该键）；字符串 = 设置（trim）。
- `name`/`files` 校验同 create；`files` 给出即整体替换（允许空数组）。
- 项目未初始化（features.json 不存在）⇒ 功能必然不存在 ⇒ 直接 `feature_not_found`，不建骨架。
- 写回与事件同 create（sum 如 `更新功能「name」挂 N 文件`，name/文件数为更新后的值）。

错误：`bad_json`；`bad_param`；`project_not_open`；`write_forbidden`；`feature_not_found`（id 不存在，404）；`protocol_error`。

### POST /api/feature/delete（K6 实装）

请求 `{"project","id"}` → `{"ok":true}`；错误 `feature_not_found`。

- 按 id 从 features.json 删除并写回；追加 feature 事件（sum 如 `删除功能「name」`，name 为删除前的名字）。
- 不动 layout.json（孤儿 key 由 K7 布局合并处理）；项目未初始化同 update 直接 `feature_not_found`。
- **不回改 flowEdges[]**（0.1.0 主菜A）：指向被删功能的流程边原样保留成为失联引用，graph 派生视图带 `missing` 标注（同 covers 读侧容忍先例）。

错误：`bad_json`；`bad_param`（缺 project/id）；`project_not_open`；`write_forbidden`；`feature_not_found`；`protocol_error`。

### 功能流程边 flowEdges（0.1.0 主菜A 实装）——features.json 可选顶层 `flowEdges[]` + POST /api/features/flow

需求正典 F1（画布第一眼=功能流程，LLM 生成第一稿+用户纠正）的内核支撑。features.json 新增
可选顶层数组 `flowEdges`（协议键 `flowEdges`，缺省/无边不落该键；0.1.0 旧文件零迁移可读、
读写回不添键逐字节兼容），每条五字段：

| 字段 | 类型 | 语义 |
|---|---|---|
| `id` | string | 项目内唯一（flowEdges[] 内唯一）：点名寻址机制（按 id delete/覆盖），空/重复 = 结构损坏（读侧显式 `protocol_error`） |
| `from` / `to` | string | 起点/终点功能 id。**写侧**校验必须指向现有 feature（不存在 → `bad_param`）；**读侧**容忍失联引用（feature/delete 不回改本数组），graph 派生视图带 `missing` 标注（同 covers 先例） |
| `label` | string（可选） | 边上说明；空白 = 不落该键（同 note/owner 归一口径）；读侧容忍手编任意文本 |
| `source` | string（可选） | 来源白名单 `llm`（LLM 生成第一稿）/ `manual`（用户手画/纠正）；写端点校验，缺省 = 不落该键；读侧容忍手编任意值（原样透传，呈现面自辩） |

#### POST /api/features/flow（0.1.0 主菜A 增补）

显式写：批量 upsert（按 id 覆盖或追加）+ 按 id delete，一次请求一条 `flow` 批次事件
（第 15 个 kind；形态对齐 workspace/save 批次惯例——逐条事件会让 LLM 批量生成刷屏时间线）。
请求 `{"project","upserts"?:[{id,from,to,label?,source?}],"deletes"?:[id]}`：

- `upserts`/`deletes` 至少一个非空（全空 → `bad_param`）；批内校验（不碰盘）：id/from/to
  必填非空、id 批内唯一（重复 → `bad_param`）、id 不得同时在两数组（歧义操作拒绝而非隐定序）、
  source 白名单、label ≤ 4096 字符（空白 = 不落键）；deletes 批内重复容忍去重（删除幂等）。
- **引用存在校验**（查 features.json）：from/to 不存在 → `bad_param`，零写入零入史。
  项目未初始化（features.json 不存在）⇒ 含 upserts 的请求空表任何边都无所指 ⇒ 同码
  `bad_param`，**不建骨架**（校验失败零写入，惰性建骨架惯例不适用——没有功能的骨架没有流程）；
  deletes-only 请求 ⇒ 全部删除目标都无所指 ⇒ 200
  `{"ok":true,"upserts":0,"deletes":0,"skipped":<n>}` 幂等返回，**零落盘零入史不建骨架**
  （终审修正：原先走到 save_features 对缺失 `.archmap/` 落盘 → Io → 500 internal，
  幂等删除静默降级为内部错误）。
- 删除不存在的 id 容忍跳过（响应 `skipped` 计数如实报，删除幂等）；删空回无边后
  `flowEdges` 键从文件消失（round-trip 闭环）。
- 套装同惯例：写白名单 / 进程内写锁 / 写前快照（`features/flow`）/ 校验失败零写入零入史。
  响应 200：`{"ok":true,"upserts":<n>,"deletes":<n>,"skipped":<n>}`；事件
  `refs.upserts`/`refs.deletes` = 计数、`refs.ids` = 本批涉及边 id（deletes 批内序在前、
  upserts 批内序在后），sum 如 `功能流程边变更 +2/-1`。

错误：`bad_json`；`bad_param`（见上）；`project_not_open`；`write_forbidden`；
`protocol_error`（features.json 损坏或版本不符，原文件不被覆盖）。

#### GET /api/generate/seed?project=（0.1.0 主菜A 增补；只读现算零落盘）

LLM 功能生成的输入包（需求正典 F1/F12 内核支撑），纯派生：从不写仓、从不建骨架、从不
触发扫描（文件树走 scanner::walk 只读遍历，与扫描同一套两层剪枝）；只读项目 200 空表
（同 checks/inbox 只读分支先例——生成输入不因无档案失败）。响应：

```json
{
  "project": "…", "initialized": true, "exclude": ["…"],
  "tree": { "entries": [{"path":"lib/a.ts","kind":"file","depth":2}],
            "truncated": false, "totalFiles": 12, "totalDirs": 3,
            "maxDepth": 6, "maxEntries": 500 },
  "features": [ { "id": "F1", "name": "…", "note": "…", "files": ["lib/a.ts"] } ],
  "flowEdges": [ { "id": "e1", "from": "F1", "to": "F2", "source": "llm" } ],
  "docs": [ { "title": "操作指南", "type": "指南", "features": ["F1"] } ],
  "pits": [ { "id": "p1", "title": "…", "state": "未修", "life": "试用" } ],
  "acceptance": [ { "feature": "F1", "id": "A1", "text": "…", "level": "scenario", "check": "…" } ]
}
```

- 文件树两条硬上限常量：`maxDepth=6`（路径段数，超深整支剪掉）与 `maxEntries=500`
  （展示条目数，按路径字典序混排截断）；任一超限 → `truncated:true`，全量计数
  （totalFiles/totalDirs）恒如实回报不瞒报。
- `features` = 名/描述/files 投影（+id 寻址键）；`docs` = 标题/类型/归属功能
  （mounts 剥 `feature:` 前缀，裸 id 同款容忍口径原样透传不校验存在性）；`pits` =
  id/标题/三态/可信度摘要（why/how 正文不进种子包——预算留给结构与流程）；`acceptance`
  = 逐条 feature/id/text/level（缺省如实解析为 `unit` 显形）+ `check`（有才落键）。
- 错误：`bad_param`（缺 project）；`project_not_open`；`protocol_error`（features/pits/
  docs 索引任一损坏）。无墙钟字段，同参数两次调用逐字节一致。

### GET /api/layout?project=&merge=0|1（F2 起；merge=1 为 K7）

项目须先 open。响应：`{"positions":{"feature:F1":{"x":296,"y":170},"…"},"camera":{"x":0,"y":0,"z":1}|null}`（局部坐标 = layout.json 原样）。只读项目、或已初始化但没有 layout.json 时返回 `{"positions":{},"camera":null}`。从不写仓。

`merge=1` 改回**合并视图**（K7 布局覆盖层语义，`archmap-core::layout::merge_overlay`）：以当前图为存活集合并——

- 响应：`{"positions":{…},"placed":["…"],"orphans":["…"],"camera":…}`；只读项目返回 `{"positions":{},"placed":[],"orphans":[],"camera":null}`。
- 存活节点保坐标：图里还在、layout.json 里有坐标的 key 原样进 `positions`。
- 新节点挂邻居：图里新出现（无已存坐标）的 key 按 key 字典序处理，挂到「连接最多的已定位存活邻居」右侧一列（列宽 256，与前端版式常量一致；同一邻居被多个新节点挂载时依次再右移一列；连接数平手取字典序小的邻居；本轮已摆的新节点也可是后续新节点的锚）。无任何已定位邻居 → 自动版式起点 `(40 + i·256, 40)`。连接 = feature 层 mount 边 + code 层 import/inject/mod 边，按无向端点对累计条数；**被引用节点缺失**（边端点不在存活集，如引用了已删节点）的边直接忽略。内核只给确定性建议坐标，不做防重叠下推——防重叠与更精细版式仍归前端布局（`ui/src/canvas/layout.ts`）。
- 孤儿只报告不删除：layout.json 里有、图里没有的 key 是孤儿（feature/delete 等写操作留下），不进合并 `positions`、列入 `orphans`；layout.json 从不因读取而被改动，不带 `merge` 的原样视图仍包含它们。
- 当前图 = feature 层（features.json 声明的 feature/file 节点 + mount 边）+ 会话扫描缓存中的 code 层（dir/file 节点 + import/inject/mod 边）；**从不触发扫描**，没有缓存就没有 code 部分。`module:` 节点不进布局图（布局 key 白名单只有 `feature:`/`file:`/`dir:`），指向 module 的边丢弃。
- 相机按项目持久化：`camera` 恒随 layout.json 读回（合并与否都一样），open 后即恢复——layout.json 是相机唯一事实源。

错误：`bad_param`（缺 project、merge 取值非 0/1）；`project_not_open`；`protocol_error`（layout.json 或 features.json 损坏或版本不符）。

### POST /api/layout/save（F2 起）

请求 `{"project","positions"?:{"<节点 key>":{"x","y"}},"camera"?:{"x","y","z"}|null}`。按 key 合并写回 layout.json：请求里给出的 key 覆盖，没提到的 key 原样保留；`camera` 给了对象就替换，省略或 `null` 不动相机。项目尚无 `.archmap/` 时按写仓纪律惰性建骨架（exclude 取会话值）。响应：`{"ok":true,"saved":<本次写入的 key 数>,"initialized":<本次是否顺带建了骨架>}`。

- 校验：key 必须以 `feature:`/`file:`/`dir:` 开头（长度 ≤ 4096），坐标为有限数，camera 为有限数且 `z > 0`；不合法 → `bad_param` 且零写入。
- layout.json 损坏时返回 `protocol_error`，不覆盖原文件。
- 画布端的「新节点挂最连接的存活邻居 + 防重叠下推」由前端布局（`ui/src/canvas/layout.ts`）完成；内核的确定性合并视图见 `GET /api/layout?merge=1`（K7），写侧仍只做按 key 合并、不推断坐标。

错误：`bad_param`；`project_not_open`；`protocol_error`。

### POST /api/source/bind（P2 实装；M2 第 4 轮起 `dir` 支持解除绑定）

请求 `{"project","lib","dir"}`。把 `lib → dir` 的库绑定写进 sources.json 的 `libs`（同名覆盖；`exclude` 等其余字段原样保留）。docs 目录扫描入图是 M2 的事，bind 现阶段只落协议数据。

- `project` 须先 open；受写白名单约束（名单外 403 `write_forbidden` 零写入）；尚无 `.archmap/` 时按写仓纪律惰性建骨架（exclude 取会话值）。
- `lib`：trim 后必填非空，长度 ≤ 4096；libs 的 key 只是标签，不做路径字符限制。
- `dir` 三态（M2 第 4 轮增补，加语义不加字段名）：
  - **字符串**（现行为不变）：trim 后必须是相对项目根的路径——与 `libs.*` / `exclude` 同一套校验（协议层单一事实源）：非空、非绝对、无盘符、POSIX 风格正斜杠（禁反斜杠：剪枝与 docs 扫描都按 `/` 段对齐，带 `\` 的条目永远匹配不上）、不含 `..` 段。不符 → `bad_param` 且零写入。
  - **null**（M2 第 4 轮）：解除该 `lib` 的绑定（从 `libs` 移除该键；`exclude` 等其余字段原样保留；本来就没绑也照常返回 ok——幂等）。事件 sum 为「解除绑定 <lib>」（`refs.lib` / `refs.dir`=""）。收件箱「文档库绑定失联」候选的「清理」直达动作走这条路径。
  - **字段缺席**：`bad_param`（缺 dir，与既有行为一致）。
- sources.json 按 open 口径允许缺失（缺失按空 exclude）：bind 遇缺失按「骨架初值 + 会话 exclude」补齐后写回；文件损坏返回 `protocol_error`，不覆盖原文件。
- 写回后追加一条 `source` 事件（`refs.lib` / `refs.dir`）。响应 200：`{"ok":true,"libs":{…更新后的全量 libs…},"initialized":<本次是否顺带建了骨架>}`。

错误：`bad_json`；`bad_param`（缺 project/lib/dir 或校验不符）；`project_not_open`；`write_forbidden`；`protocol_error`（sources.json 损坏）；`internal`（写文件 IO 失败）。

### GET /api/events?project=&since=<n>&kind=<事件种类>（K3 起；`kind` 为 0.1.1 铺垫增补）

`since` = 已消费条数（返回第 since 条之后的事件；缺省 0 = 全部；空行不计条数）。项目须先 open；只读项目恒返回 `{"events":[],"total":0}`（带不带 `kind` 都一样）。
响应：`{"events":[{"at","kind","actor","sum","refs":{…}}],"total":<文件内事件总条数>}`。
事件 `kind` v0 枚举：`scan | feature | layout | source | reanchor | struct | workspace | task | pit | memory | inbox | check | waive | spec | flow | progress`（`workspace` 为第 5 轮 S5 增补、`task` 为 M2 第 2 轮 D12-3 增补、`pit`/`memory` 为 M2 第 3 轮 D12-3 增补、`inbox` 为 M2 第 4 轮增补、`check` 为 M2 第 5 轮增补、`waive` 为 M3 R1a 增补（第 13 个）、`spec` 为 M3 R1b 增补（第 14 个）、`flow` 为 0.1.0 主菜A 增补（第 15 个，一次 `features/flow` 批量请求一条事件，refs.upserts/deletes 计数 + refs.ids 批内序——形态对齐 workspace/save 批次惯例）、`progress` 为 0.2.0 P6 增补（第 16 个，agent 干活中间态上报，见下「事件推送」的 progress 端点）；加种类不改既有语义——终值 16；读取时原样返回 kind（兼容将来新增种类），追加时只接受 v0 枚举。

**`kind` 可选过滤（0.1.1 铺垫增补，纯读扩展）**：`GET /api/events?project=&kind=<事件种类>`——给出时只返回 `kind` **精确相等**的事件（区分大小写；空白 = 不过滤）。三条口径：

- **`total` 口径不变**：仍是文件内事件总条数（不是筛后条数）。`total` 是游标上界——带不带过滤，下一次轮询都用 `since = 上次响应的 total` 续读，不会因为过滤把游标漏掉。
- `since` 与 `kind` 可叠加：先按 `since` 切游标，再按 `kind` 筛。
- **不校验枚举**：`kind` 的取值不在 v0 枚举内也不报错——手写进文件的未知种类照样能筛出来；拼错的名字得到的是空表而不是提示（与「读取容忍未来种类」同口径）。拿不准先不带 `kind` 读一次看实际拼写。

不带 `kind` 的请求与此前逐字节同形（旧消费者零影响）。本端点从不写仓。

#### 游标消费纪律（外部消费者应按 since 游标轮询）

事件流是**只追加**文件。外部消费者——编排器、常驻 agent、另一个工具——要可靠地跟上事件，姿势是**按 `since` 游标轮询**（0.2.0 P6 起也有了实时推送通道 `GET /api/events/stream`，见下「事件推送」节——但游标语义完全一致：不管轮询还是接流，`since` 都是已消费条数，续读口径不变）。

1. **游标 = 已消费条数**，不是事件 id、不是时间戳。首次从 `since=0`（或你持久化过的游标）开始读。
2. 每次读到响应后，**把 `total` 存为下一次的 `since`**，然后过一阵再来。`since=total` 时返回空表——这是「已读到文件末尾」的正常信号，不是错误。
3. **`at` 只用来展示，不用来当游标**。时间戳是秒精度，同一秒内可以有多条事件；用它当游标会漏读或重读。
4. **`total` 只增不减**。引擎从不改写、从不截断 events.jsonl；`since` 超过当前 `total` 时返回空表、`total` 原样返回，消费者应把本地游标**回拨到返回的 `total`**（这只在消费者换了项目或文件被人手改过时才会发生）。
5. **事件顺序 = 文件顺序 = 追加顺序**。同一个内核进程里，追加事件的写操作都在同一把写锁下串行落盘，所以读到的顺序就是真实发生的顺序，不需要再按 `at` 重排。（两个内核进程各开同一个项目不在保证范围内——那是 0.2.0 团队共享要解决的事，现版本别这么用。）
6. 只关心一类事件时加 `kind=` 过滤省流量（例如只看 `task`），游标纪律完全不变（见上「`total` 口径不变」）。
7. 轮询间隔由消费者自定（本地 loopback，秒级即可）；一次没读到新事件不要重试风暴，按间隔来。
8. 读到 `protocol_error` 说明待返回的行不是合法 JSON（文件被外部程序写坏）。**已知局限**：引擎不会跳过坏行，错误响应里也不带 `total`——游标落在坏行之前的消费者就读不下去，需要人来处理。正常使用下不会发生（按纪律只有引擎往这个文件追加，且每条事件整行一次写入）。遇到了如实上报，不要自行改写 events.jsonl。

`project` / `since` / `kind` 三个取值按 application/x-www-form-urlencoded 规则解码（`+` 解成空格、`%XX` 解码），项目路径请先做百分号编码。

**一个最小的轮询循环（伪代码）**：

```
since = 已保存的游标（没有则 0）
循环：
    响应 = GET /api/events?project=<项目>&since=<since>[&kind=<种类>]
    处理 响应.events（按返回顺序，逐条）
    since = 响应.total
    保存 since
    等待一个间隔
```

**消费面举例**：想知道某张工单「现在在谁手里、最后一步是什么」，只需轮询 `kind=task` 并取 `refs.task` 等于该工单 id 的最后几条——领取事件带 `refs.agent`（经办人），不需要再去读工单文件。

错误：`bad_param`（缺 project / since 非非负整数）；`project_not_open`；`protocol_error`（待返回的行不是合法 JSON）。

### 事件推送（0.2.0 P6 增补）——`GET /api/events/stream`（SSE）与 `POST /api/events/progress`

与 `GET /api/events` 的**分工**：`/api/events` 是定长 JSON 快照读（适合按游标轮询与一次性拉取）；
`/api/events/stream` 是实时推送流（适合页面要「新动态自己冒出来」的场景）；两者**共用同一套游标
语义**（`since` = 已消费条数），互相切换不丢不重。写入面零改动——两个端点都是只读/追加扩展，
不改任何既有写端点与协议文件形态。

#### `GET /api/events/stream?project=&since=<n>&kind=<事件种类>`（text/event-stream）

- **响应形态**：`200` + `Content-Type: text/event-stream; charset=utf-8`，连接保持打开、无
  Content-Length（close-delimited body）——帧持续推到连接结束。请求参数与 `GET /api/events`
  完全同口径：`project` 必填（先 open）、`since` = 已消费条数（缺省 0）、`kind` 可选精确过滤
  （不校验枚举、空白 = 不过滤）；按 form-urlencoded 解码，项目路径先做百分号编码。
- **先回放后实时**：连接建立后先把 `since` 之后的存量事件全部推完，再实时转发新事件（内核按
  事件文件游标轮询转发，零写入改动；新增事件 ~0–250ms（轮询间隔 250ms）内可达）。
- **帧格式**：每帧 `id: <游标>\ndata: <事件 JSON>\n\n`（空行分隔；`:` 开头的行是注释，如 15s
  一次的 `: ping` 心跳）。`id` = 事件在事件文件里的序号（= 已消费条数）；`data` 的 JSON 与
  `GET /api/events` 条目**同形**（`{"at","kind","actor","sum","refs"}`）。`kind` 过滤不改 id
  口径——被过滤掉的事件照样推进游标（帧 id 是文件序号，不是筛后序号）。
- **游标续读（断连不漏）**：客户端断线重连时带上次收到的 `id` 续读——查询参数 `since=<id>`，
  或标准 `Last-Event-ID: <id>` 头（EventSource 断线自动带回）。两者**都给时取较大者**：宁可
  重推不漏推（重推的条目按 id 去重即可）。只读项目恒无推送（与 `GET /api/events`「只读恒空」
  同口径：不回放不推送，连接只有心跳）。
- **连接数计入既有 64 连接上限**（与普通请求同池；一条流占一条连接 + 一个服务线程直到断开）。
  守卫与既有端点同口径：Host 必须是内核自身来源（外来 Host → 403 `forbidden`）；GET 不做
  Content-Type/Origin 要求。错误参数回**定长 JSON 错误体**（不是流）：`bad_param`（缺
  project / since 或 Last-Event-ID 非非负整数）；`project_not_open`。
- **事件文件被外部写坏时**（契约已知局限同 `GET /api/events`）：内核不推进游标、结束本流；
  客户端按上次 id 重连续读。文件被外部缩短的异常：游标随内核返回的总条数回拨，不重放已推送
  的条目（同轮询纪律第 4 条口径）。
- **消费侧降级口径（UI）**：实时通道不可用（旧内核没有本端点 / 桌面壳没有流式通道 / 连续失败）
  时降级为按游标轮询 `GET /api/events` 补读 + 白话提示，不崩不空转。

**一个最小的消费循环（伪代码）**：

```
id = 已保存的游标（没有则 since 参数/0）
连接 GET /api/events/stream?project=<项目>&since=<id>[&kind=<种类>]
循环（每帧）：
    处理 data（事件 JSON）
    id = 帧的 id
    保存 id
断线 → 等一会儿，带 since=<id> 重连（或用 EventSource 让它自动带 Last-Event-ID）
```

#### `POST /api/events/progress`（agent 干活中间态上报）

请求 `{"project","sum","actor"?,"task"?,"files"?}` → 往事件流追加一条 `kind=progress` 事件
（取值面只加不改）：**轻量上报「改了哪些文件 + 一句状态」**，用户在时间线页实时看到。

- `sum` 必填非空（≤4096 字符）：一句状态，就是界面上显示的原文。
- `actor` 可选：这笔上报记在谁名下，**缺省「agent」**（0.2.0 P6 口径——上报的是干活的
  agent，不是界面操作者「你」；其余写端点的 actor 缺省仍为「你」，见 §3「事件署名 actor」）。
- `task` 可选：关联工单 id（记录性引用，引擎不校验存在性）→ 事件 `refs.task`。
- `files` 可选：这步改了的文件（字符串数组，逐项 trim 非空、单条 ≤4096 字符、至多 64 条；
  空数组与缺省同）→ 事件 `refs.files`。
- **只记录不判定**：进度不是完工证据——完工结论仍只由 `POST /api/task/submit` 的证据复跑给出。
- 显式写操作：受写白名单约束（名单外 403 `write_forbidden` 零写入）；未初始化项目惰性建骨架
  （同 `inbox/submit` 口径，响应 `initialized` 如实标注）；事件追加进 events.jsonl（只追加）。

响应 200：`{"ok":true,"event":{"at","kind":"progress","actor","sum","refs":{…}},"initialized":<是否顺带建骨架>}`。

错误：`bad_json`；`bad_param`（缺 project / sum、sum 超长、files 形态不符）；`project_not_open`；
`write_forbidden`；`protocol_error` / `internal`（事件文件写失败）。

### POST /api/reanchor/confirm（K8 实装）

请求 `{"project","mappings":[{"from","to"}]}` → 把用户确认的改名映射落进协议文件 → `{"ok":true,"applied":<n>,"features":<n>,"layout":<n>}`。

- **改名跟随落盘的唯一路径**（写仓纪律：scan/graph 只读、视图跟随只在内存）。任何失效比例下都可调用（前端 F5 只在 >30% 弹横幅，≤30% 的视图自动跟随由用户按需显式落盘）。
- 逐条校验 `from`/`to`：POSIX 风格仓内相对路径（禁 `\`、`:`、绝对路径、空段与 `./..` 段；trim 后非空、≤256 字符）→ 违者 `bad_param`；`from == to` 与「同一 from 不同 to」也是 `bad_param`；完全重复条目去重。缺 `project`/`mappings` 同 `bad_param`；未 open → `project_not_open`；受写白名单约束（名单外 `write_forbidden` 零写入）。
- 应用：features.json 各 files[] 原地替换路径（保序，同功能内改名后重复条目去重）；layout.json 的 `file:<from>` key 迁移为 `file:<to>`、**坐标原样保留**（`to` 已有自己的坐标时不覆盖）；feature:/dir: key 不参与。任一协议文件损坏 → `protocol_error`，两个文件都不写（先内存后落盘）。
- 幂等：`from` 已不在任何引用里 → 该条空操作；全部空操作时 `applied=0`、不写文件、不追加事件。项目未初始化（无 `.archmap/`）→ `applied=0` 且**不建骨架**。
- 有实际应用时追加一条 `reanchor` 事件（actor = 请求体 `actor`，缺省「你」——0.1.1 铺垫，见 §3「事件署名 `actor`」；refs.mappings = 本次确认的全部映射），并把确认的映射从引擎缓存目录的 pending 移除（缓存不存在则不建）。

### 工作区（第 5 轮 S5）——现场快照与一键切换

「工作区」= 当前项目组合 + 每项目相机 + 聚焦（选中）+ 图层/模式开关的**现场快照**，一键切换即恢复。
协议文件：`.archmap/workspace/<name>.json`（version 头与既有 JSON 同款纪律；同项目目录多工作区共存，**文件按 name 索引**，一个 name 一个文件）。文件内容：

```json
{
  "version": 0,
  "name": "发布巡检",
  "projects": [
    {
      "path": "E:/demo/scout-demo",
      "camera": { "x": -120.5, "y": 40, "z": 0.8 },
      "layers": ["feature", "code"],
      "mode": "work",
      "selected": "feature:F1"
    }
  ],
  "savedAt": "2026-11-11T08:30:00Z"
}
```

- `name`：trim 后非空，≤64 字符；不得是 `.`/`..`、不得含路径分隔符与 Windows 文件名保留字符（`< > : " / \ | ? *`）与控制字符、不得是保留设备名（con/prn/aux/nul/com1-9/lpt1-9，大小写不敏感）。文件名 stem = name（引擎校验一致性；保存时仅大小写不同的旧文件先移除再按新拼写重建，对齐 Windows 大小写不敏感文件系统）。
- `projects[]`：≤64 项。`path` 必填、绝对路径（不要求此刻存在——恢复时打不开的项目由前端跳过并提示）；`camera` 必填 `{x,y,z}` 有限数且 `z>0`；`layers` 必填、非空、取值 ⊆ `{feature, code}`（M2 新图层为加字段扩列）且不重复；`mode` 必填 ∈ `{badge, work}`；`selected` 可选，画布节点 key（`feature:`/`file:`/`dir:` 前缀，长度 ≤4096），无选中不落该键。
- `savedAt`：引擎在 save 落盘时盖章的 RFC 3339 时间戳，请求里的同名键被忽略。
- M1 前端的模式/代码图层是全局开关：保存时各 projects[] 记录同一值，恢复取首个项目的值。

#### GET /api/workspace/list?project=<宿主项目>

列出宿主项目 `.archmap/workspace/` 下的全部工作区，按 name 字典序。响应 200：

```json
{ "workspaces": [ { "name": "beta", "savedAt": "…", "projects": 0 }, { "name": "发布巡检", "savedAt": "…", "projects": 2 } ] }
```

项目须先 open（作为宿主）；只读项目、尚无 `workspace/` 目录 → 空列表。逐文件完整校验（版本头 + 内容 + name↔文件名一致），任一损坏 `protocol_error`（422，message 指明文件）。**从不写仓。**

错误：`bad_param`（缺 project）；`project_not_open`；`protocol_error`。

#### POST /api/workspace/save

请求 `{"project":"<宿主项目>","name":"<工作区名>","projects":[{path,camera,layers,mode,selected?}]}`（结构同上，校验不符 `bad_param` 零写入）。宿主项目须先 open；受写白名单约束（名单外 403 `write_forbidden` 零写入）；尚无 `.archmap/` 时按写仓纪律惰性建骨架（exclude 取会话值）。同名覆盖（文件整体替换）；`savedAt` 由引擎盖章。写回 + 追加一条 `workspace` 事件（`refs.workspace` = name、`refs.projects` = 项目数）。响应 200：`{"ok":true,"name":"…","savedAt":"…","initialized":<本次是否顺带建了骨架>}`。

错误：`bad_json`；`bad_param`；`project_not_open`；`write_forbidden`；`internal`（建目录/写文件 IO 失败）。

#### POST /api/workspace/load

请求 `{"project":"<宿主项目>","name":"…"}`。读回一个工作区文件内容。响应 200：

```json
{ "name": "发布巡检", "projects": [ { "path": "…", "camera": {…}, "layers": […], "mode": "…", "selected": "…" } ], "savedAt": "…" }
```

**从不写仓、不追加事件**——切换幂等：同一请求恒得同一响应，文件字节与事件流零变化。恢复动作（重开项目组、套相机/图层/选中）由前端完成，引擎不维护「当前工作区」状态。

错误：`bad_json`；`bad_param`（缺 project / name 非法）；`project_not_open`；`workspace_not_found`（404，名字不存在）；`protocol_error`（文件损坏或 name 与文件名不一致）。

#### POST /api/workspace/delete

请求 `{"project":"<宿主项目>","name":"…"}`。删除对应文件并追加一条 `workspace` 事件（`refs.workspace` = 磁盘上的规范拼写）。受写白名单约束；项目未初始化（无 `.archmap/`）⇒ 工作区必然不存在 ⇒ 404 `workspace_not_found` 且**不建骨架**。响应 200：`{"ok":true}`。

错误：`bad_json`；`bad_param`；`project_not_open`；`write_forbidden`；`workspace_not_found`；`internal`。

### 任务库（M2 第 2 轮，D12-2/D12-3 实装）——`.archmap/tasks/*.md` 读写

任务对象 = md + YAML frontmatter（PLAN §4.6 + D12 扩版字段集；M3 R1a 增可选 `covers`、M3 R3a 增可选 `evidence`，见下文专节）。已知字段（写侧白名单顺序）：`id / title / type / stage / tri / planned / actual / files / agent / docs / covers / evidence`，frontmatter 之后为自由 markdown 正文。
- `stage`（执行阶段，写端点白名单校验）：`未开工 | 设计中 | 实现中 | 待验收 | 验证中 | 已归档`；缺省 `未开工`。M3 R1b（D24）白名单增补「待验收」一个值——**加值不改名**，0.1.0/0.2.0 旧文件零迁移（读取本就容忍任意值）。**「待验收」是只由引擎触发的值（D31 反收据）**：`task/create`/`task/update` 收到 `stage=待验收` 一律 `bad_param`（文案白话指向提交完工证据；校验先于任何写盘，失败零写入）——引擎不提供任何跳过复跑直接置态的入口；该状态只能由 task/submit 证据复跑全过写入（见下文 claim/submit 节）。**从「待验收」改往其他值（如 →验证中）经 task/update 人手改照常**（D24 不受影响）；GET 过滤与读侧容忍不受影响（手编/submit 落档的待验收任务照常可读可过滤）。
- `tri`（分诊五态，写端点白名单校验；PLAN §11.0 M2-2 定稿）：`待分诊 | 等信息 | 可派发 | 需人工 | 不修`；缺省 `待分诊`（D12-2：缺字段按缺省兜底，0.1.0 生成的旧任务文件零迁移可读）。
- `planned` / `actual`：功能 id 列表（原型 planned/actual）；`files`：POSIX 风格仓内相对路径列表（校验同 feature 的 files）；`docs`：POSIX 风格仓内相对路径列表（相关文档）；`agent` 缺省 `待派发`；`type` 自由文本（实现/修复/重构/加固/设计…）。
- 读取容忍手编的任意 `stage`/`tri` 值（原样返回，引擎不擅自改写用户数据）；写端点才校验白名单。
- **未知字段与用户内容纪律（同 §3 写仓纪律）**：更新只改已知字段行，frontmatter 里的行尾注释、整行注释、未知字段与正文逐字节保留；新建文件走确定性 compose（同一份任务恒产出同样的字节）。
- 事件：create / update / delete 各追加一条 `task` 事件（`refs.task` = 任务 id）。

#### GET /api/tasks?project=&stage=&tri=

任务库列表（只读）。`stage`/`tri` 可选过滤（给了就必须在白名单内，否则 `bad_param`）。项目须先 open；未初始化（无 `.archmap/`）或目录缺失 → 空列表。按文件名字典序；`id` 优先读 frontmatter（缺省用文件名 stem）。响应 200：

```json
{ "tasks": [ { "id": "t1", "title": "分诊阈值热更新", "type": "实现", "stage": "未开工", "tri": "待分诊",
               "planned": ["F2", "F3"], "actual": [], "files": [], "agent": "待派发", "docs": [],
               "risk": { "files": 3, "pits": 1, "stale_docs": 0 }, "body": "…" } ],
  "total": 1 }
```

- **`risk`（M3 R3b，D25 实装）——任务卡风险预览三计数**（可选字段加字段不改名；全确定性
  **现算**派生视图，零落盘、只读——与任务 md 内容无关，永不出现在任务文件里）：
  - `files` = **动 N 文件**：任务 `files[]` ∪ `planned[]` 功能挂载文件（去重计数；planned
    失联引用容忍——引用已删功能不炸、其挂载文件不计）；
  - `pits` = **N 坑**：路上的坑条数（`state=未修` 且挂载命中 `planned ∪ actual ∪ files[]`
    ——与 `GET /api/task/workorder` 的 `pits[]` **同一集合**同源零漂移，命中口径见该节）；
  - `stale_docs` = **N 文档过期**：`planned[]` 功能的归属文档（文档库索引 mounts 含该功能）
    中 mtime 晚于该功能**最近一次体检通过**记录者（跨功能按路径去重；判据③同款口径）；
    该功能无通过记录（未配置 check 或零记录）→ 按 **0 计入**（D25 定稿：无基线的风险由
    健康徽标待复检/失败态表达，不在本计数重复；豁免记录不充通过基线）。
  - 确定性：同一挂载结构 / 坑库 / checks.jsonl / 文档索引状态下两次读取值恒等（契约断言）。
  - 消费面：任务库看板卡角标（创建后即现算）与领取确认（claim 前展示）同源取数；
    `POST /api/task/claim` 响应同嵌一份（见该节）。

**从不写仓。** 错误：`bad_param`（缺 project / 过滤值非法）；`project_not_open`；`protocol_error`（任一 `*.md` frontmatter 损坏，或 risk 现算读到的 features.json / pits / checks.jsonl / 文档索引损坏——引擎管理的协议库损坏必须显式暴露）。

#### POST /api/task/create

请求 `{"project","title","type"?,"stage"?,"tri"?,"planned"?,"actual"?,"files"?,"agent"?,"docs"?,"body"?}`。新建任务写 `.archmap/tasks/<id>.md` 并追加 `task` 事件。

- `project` 须先 open；受写白名单约束（名单外 403 `write_forbidden` 零写入）；尚无 `.archmap/` 时按写仓纪律惰性建骨架（exclude 取会话值）。
- `title`：trim 后非空（同 feature 的 name 校验）；`stage`/`tri` 白名单外 → `bad_param`；**`stage=待验收` → `bad_param`（D31 反收据：该值只能由 task/submit 证据复跑全过写入，create 不提供直接置态入口，文案白话指向提交完工证据）**；`planned`/`actual` 逐条非空 trim 去重；`files`/`docs` 走仓内相对路径校验（POSIX 风格、禁绝对与 `..`）；`body` 上限 256 KiB（防止误传整仓文本撑爆协议文件）。校验全部通过才写盘（失败零写入）。
- `id` 引擎编：现有 `t<数字>` 形态 id 的最大 n + 1（无则 `t1`；单调递增不复活已删除的 id——events.jsonl 只追加，复活 id 会让历史歧义）。frontmatter 里手编的非 `t<n>` id 不参与编号。
- 响应 200：`{"id":"t1","initialized":<本次是否顺带建了骨架>}`。

错误：`bad_json`；`bad_param`；`project_not_open`；`write_forbidden`；`protocol_error`；`internal`。

#### POST /api/task/update

请求 `{"project","id",<至少一个可更新字段>}`（字段集同 create；`id` 是身份不改）。给出的字段覆盖、缺省字段不动；`body` 给字符串才替换正文。按 id 找文件：先 `<id>.md` 正名，再扫全目录匹配 frontmatter 的 `id`（兼容用户改过文件名的手编文件）。项目未初始化 ⇒ 任务必然不存在 ⇒ 404 `task_not_found` 且**不建骨架**。写回 + 追加 `task` 事件。响应 200：`{"ok":true}`。

- **`stage=待验收` → `bad_param`（D31 反收据，与 create 同口径）**：该状态只能由 task/submit 证据复跑全过触发，update 不提供跳过复跑直接置态的入口（校验先于写盘，失败零写入）；**从「待验收」改往其他值（如 →验证中）照常**（人手验收动作，D24 状态机不受影响）。

错误：`bad_json`；`bad_param`（缺 project/id、无任何可更新字段、字段校验不符、`stage=待验收` 直接置态）；`project_not_open`；`write_forbidden`；`task_not_found`；`protocol_error`；`internal`。

#### POST /api/task/delete

请求 `{"project","id"}`。删除对应文件并追加 `task` 事件；复删同一 id → 404 `task_not_found`（项目未初始化同 update 不建骨架）。响应 200：`{"ok":true}`。

错误：`bad_json`；`bad_param`；`project_not_open`；`write_forbidden`；`task_not_found`；`protocol_error`；`internal`。

#### GET /api/task/workorder?project=&id=（M3 R1b，D23 实装）

**工单上下文包**（只读零写入的**现算派生视图**——工单文件即接口，tasks/*.md 就是工单，
本端点只聚合不落盘、零漂移：「任务转可派发后无需任何动作即可随时取得完整工单包」）。
三个消费面：claim 成功响应内嵌（R3a）、任务详情面板展示（R3b）、skill `context_pack`
的引擎端点化落点（D23；skill 改调随其触碰轮落地）。响应 200：

```json
{
  "project": "<项目绝对路径>",
  "task": { "…task 对象全文（含 covers，与 GET /api/tasks 条目同构）…" },
  "docs":  [ { "path": "docs/runbook.md", "exists": true } ],
  "pits":  [ { "…pit 对象全文…" } ],
  "checks": [ { "feature": "F1", "name": "…", "check": "cargo test", "state": "pass",
                "last_at": "…", "last_ok": true, "changed": [] } ]
}
```

- `docs` = 任务 `docs[]` 逐条 + 磁盘存在性（失联如实标注 `exists:false`，不静默）。
- `pits` = **路上的坑**：`state=未修` 且挂载命中任务作用范围者（坑库文件名字典序）。命中
  口径（确定性纯函数，R3b 任务卡「N 坑」计数同源复用）：① 挂载 `feature:<fid>`（或裸
  功能 id，坑库读侧容忍口径）命中 `planned ∪ actual`；② `file:<relpath>` 精确命中任务
  `files[]`；③ `dir:<relpath>` 按 `/` 段对齐前缀命中（`dir:` 空内容段 = 项目根，命中
  一切；`dir:lib` 命中 `lib/a.ts` 不命中 `libx/a.ts`）。
- `checks` = **体检基线**：`planned ∪ actual`（去重，planned 在前）中配置了 check 的功能
  各一条——命令原文 + 健康四态推导（`pass|stale|fail|waived`，与 GET /api/checks 同一
  纯函数同源）+ `changed` 清单（已豁免态含 `waiver` 摘要对象，同 checks 口径）；未配置
  check 的功能不列；planned 引用已删除的功能为失联引用（读侧容忍，工单如实不列）。
- 只读 / 未初始化项目任务必然不存在 → 404 `task_not_found`，**不建骨架**；全程只读
  （不触发扫描、不落 events）。

错误：`bad_param`（缺 project / 缺 id）；`project_not_open`；`task_not_found`（404）；
`protocol_error`（features.json / tasks / pits / checks.jsonl 任一损坏）。

#### POST /api/task/claim（M3 R3a，D24 实装）

**领取任务**（显式写）。请求 `{"project","id","claimant"?,"actor"?}`。

- 前置校验（状态机，PLAN §13.2-D24）：任务须 `tri=可派发` 且 `agent=待派发`（或空），
  不满足 → **409 `task_state_conflict`**、零写入（不是可派发状态、已被领取都拒）。
- `claimant` = 自报执行者标识（本地单机引擎不认证、如实记录）；缺省或空白落
  **「agent」**。通过后写 `agent=<claimant>` + `stage=实现中` + `task` 事件（sum
  「领取任务「<标题>」」，`refs.task`；**0.1.1 铺垫起带 `refs.agent` = 经办人**——只读事件流
  就能知道「这张工单现在在谁手里」，不必再读工单文件；`refs` 本就是自由键值面，加键零协议
  版本变化，非领取的 task 事件不落该键）；落盘走 task/update 同一写路径（只改已知字段行、
  写前快照 op=`task/claim`、history 自动覆盖）。
- `actor`（0.1.1 铺垫，可选）= 这笔事件记在谁名下，缺省「你」——与 `claimant` 分工见 §3
  「事件署名 `actor`」。**并发领取语义**：两个客户端同时领取同一张未派发工单，恰一个 200、
  另一个 409 `task_state_conflict`（引擎写锁串行 + 持锁重读工单做前置校验：先拿到写锁的请求成功），工单只记赢家、领取事件恰一条。该保证在**单个内核进程内**成立。
- 响应 200 内嵌**工单上下文包**（D23 claim 消费面：一次往返拿全；`workorder` 字段与
  `GET /api/task/workorder` 响应同构同源——同一现算实现，含现算最新任务态）与 **`risk`
  三计数**（M3 R3b，D25「claim 响应内嵌」：与 `GET /api/tasks` 的逐任务 `risk` 同一纯函数
  同源——领取前后值一致，claim 只写 agent/stage 不动挂载结构；字段语义见 GET /api/tasks 节）：

```json
{ "ok": true, "id": "t1", "agent": "鲸α", "stage": "实现中",
  "risk": { "files": 3, "pits": 1, "stale_docs": 0 },
  "workorder": { "project": "…", "task": { "…（含 agent/stage 领取后最新态）…" },
                 "docs": [ … ], "pits": [ … ], "checks": [ … ] } }
```

- 项目未初始化 ⇒ 任务必然不存在 ⇒ 404 `task_not_found`、**不建骨架**（同 task/update）。
- webmcp `claim_task`（`POST /api/dev/tool`）把 `args` 原样转交本处理函数（同一套校验、
  写白名单、写锁、写前快照与事件），响应与错误原样透传。

错误：`bad_json`；`bad_param`（缺 project/id）；`project_not_open`；`write_forbidden`；
`task_not_found`；`task_state_conflict`（409，前置不满足）；`protocol_error`；`internal`。

#### POST /api/task/submit（M3 R3a，D24/D31 实装）

**提交完工证据**（显式写）。请求：

```json
{ "project": "…", "id": "t1", "claimant": "…", "timeout_secs": 60,
  "evidence": [ { "cmd": "cargo test", "exit": 0, "note": "会话日志 line 12" } ] }
```

- `actor`（0.1.1 铺垫，可选）：本次复跑产生的 `check` 事件与提交的 `task` 事件记在谁名下，
  缺省「你」（见 §3「事件署名 `actor`」）；非字符串或超长 → `bad_param`，同样**先于任何
  子进程启动**。
- **前置校验**（不满足即拒、**不进 D31 复跑**）：
  1. `stage=实现中` 且 `claimant`（缺省/空白 → 「agent」）与任务 `agent` 一致（防误提交
     他人工单），不满足 → **409 `task_state_conflict`**（与 claim 同码）；
  2. `timeout_secs` 可选单值（适用清单全部条目）：缺省 60、可带 1–600 整数，越界
     `bad_param`（D16 同款）；
  3. `evidence` 必带**非空数组**（无清单不受理）；每条三字段逐条校验，任一不符 →
     `bad_param`（带条目序号的精确文案）：`cmd` 非空字符串（体检命令原文，trim 后精确
     命中声明集）、`exit` 整数（agent 申报退出码，**只留档比对**）、`note` 非空字符串
     （运行记录引用：agent 会话日志/终端留档位置——**无命令输出引用的声明行拒绝**，
     反收据；命令全文输出留运行记录，不贴回工单）；
  4. **声明集**（D31）= 该任务 `covers` 条目的 `check`（只认现存条目，失联引用跳过）∪
     `planned[]`/`actual[]` 功能的 `features[].check`（planned 在前、actual 去重续后）。
     `cmd` 必须命中声明集（trim 后精确匹配，命中多条按声明集顺序取第一条归属）；声明集
     外命令 → `bad_param`（**引擎绝不执行未声明命令**）。`planned`/`actual`/`covers` 三者
     皆空的工单无声明集 → `bad_param`（工单必须先声明作用范围）。运行前对声明值再过
     一遍命令安全校验（禁 shell 组合注入形态；手编 features.json 绕过声明校验的照拦），
     全部校验**先于任何子进程启动**。
- **D31 复跑判定**：引擎对清单**逐条自己复跑**（复用 checks/run 全套安全闸门：非交互、
  超时强杀、输出尾部 2 KiB 截断只随当次响应；`timeout_secs` 透传）。**以引擎复跑退出码
  判定，不采信申报值**；申报值与复跑值不一致时在响应 `mismatch:true` 与 check 事件 sum
  如实标注「（申报退出码 X 与引擎复跑不一致，以引擎为准）」。复跑即真实体检运行：
  `checks.jsonl` 逐条如实追加（复用 `run_and_record_check`：条目级记录带 `acceptance`、
  功能级带 feature；`changed`/`commit`/`files` 同 checks/run 口径）+ `check` 事件
  （refs 带 feature/result/acceptance，另带 `refs.task` 追溯）。
- **完成判定（反收据）**：全部条目复跑通过（exit=0）→ 写 `stage=待验收` + **`evidence`
  落档最终清单** + `task` 事件（sum「提交待验收「<标题>」」）；失败/未运行（复跑无法
  启动）/超时 → 200 `accepted:false` 逐条如实返回，**状态不动**（任务留实现中、任务 md
  零改动；复跑记录照常在 checks.jsonl 留档）。完成只由 `stage=待验收` 表达，引擎不提供
  任何跳过复跑直接置态的入口——**task/create·task/update 收到 `stage=待验收` 一律
  `bad_param`（见上任务库 stage 条款与两写端点节）**；「验证中/已归档」仍是验收人手改
  （task/update，含从「待验收」改出）。
- **`evidence` 落档格式**（任务 md frontmatter 可选 `evidence:` 列表，引擎认识字段的
  确定性写路径；只在复跑全过时落档，逐次整体替换）：每条 = 单行紧凑 JSON 对象字符串，
  键序固定 `cmd/exit/at/ref/note`——`exit` = 引擎复跑退出码（以引擎为准）、`at` = 复跑
  时刻、`ref` = 归属 `<功能id>` 或 `<功能id>:<验收条目id>`、`note` = 申报的运行记录引用。
  申报值的留档比对在响应与 check 事件 sum（如实标注不一致）；读侧容忍手编任意字符串。
- 响应 200（两种形态）：`{"ok":true,"accepted":true|false,"id","stage":"待验收"|"实现中",
  "results":[{"cmd","ref","note","declared_exit","exit","ok","timeout","mismatch",
  "changed","at","stdout","stderr"}]}`（`exit` 为 null = 超时/无法启动；stdout/stderr 尾部
  截断只随本响应）。
- 项目未初始化 ⇒ 404 `task_not_found` 不建骨架（同 claim）；webmcp `submit_result` 转发
  同一处理函数（args 原样、响应与错误原样透传）。

错误：`bad_json`；`bad_param`（缺 project/id、清单缺失或逐条不符、timeout_secs 越界、
声明集外命令、无作用范围）；`project_not_open`；`write_forbidden`；`task_not_found`；
`task_state_conflict`（409，stage≠实现中 或 claimant 与 agent 不一致）；`protocol_error`；
`internal`。

#### 任务库 `evidence` 字段（M3 R3a，D31 实装）

任务 frontmatter 可选 `evidence:` 列表（加字段不改名、version 保持 0，0.2.0 旧任务文件
零迁移——未声明不落该键，`from_doc` 缺省 None）：**只由 `task/submit` 证据复跑全过时
落档**（格式见上节；人手直编绕过端点不受限，读侧原样返回）。claim/submit 之外的
task/update 未提该字段时该行原样保留。

### 文档库（M2 第 2 轮，D12-4 实装；M3 R6c 增原型识别）——绑定目录只读索引

**只读纪律（PLAN §4.9 不变）**：两个端点对绑定目录零写入（不回写、不移动、不改 mtime）。数据源 = sources.json `libs.docs` 绑定目录里的既有 md（`libs.docs` 显式未绑定 → 索引为空；sources.json 缺失按协议缺省绑定 `docs/`）。frontmatter 认 `title/type/status/mounts`，缺字段按文件名与目录推断（原型 :2329 口径）：`title` 缺 → 文件名 stem；`type` 缺 → 绑定目录下第一级子目录名（根部文档无子目录可推 → `未标`）；`status` 缺 → `生效`；`mounts` 缺 → 空（全局，不挂功能）。索引条目的 `path` 为相对项目根的 POSIX 路径（与画布 `file:<path>` 节点 key 的内容段同口径，前端 ⌖ 定位直接可用）。

**「原型」类型识别（M3 R6c，D30-2）**：绑定目录内扩展名 `.html`/`.htm` 且文件名含 `proto`（各自大小写不敏感）的文件只读识别为类型 `原型`——**内容不读不解析**（规避任意 html 执行面；字节内容与索引无关，二进制/损坏 html 照样登记、不计 `skipped`），字段全部推断登记：`title` = 去扩展名文件名、`type` = `原型`、`status` = 生效缺省、`mounts` = 空、`inferred` = true。不含 `proto` 的 html 不登记。原型条目与 md 混排同一字典序。前端阅读面 = 文件信息 + 外部打开指引（不调 GET /api/doc、不内嵌渲染）；「验收条目 source 指原型锚点」见 §验收条目。

#### GET /api/docs?project=

文档库索引（只读）。递归收集绑定目录下全部 `.md` 与原型 html（识别口径见上；跳过隐藏目录与符号链接），按路径字典序。单文件损坏（非 UTF-8 / frontmatter 未闭合）**跳过不进索引、不断链**（绑定目录是外部内容；`skipped` 计数报告——原型 html 不读内容，永不计入）。响应 200：

```json
{ "bind": "docs/", "total": 3, "skipped": 0,
  "docs": [ { "path": "docs/README.md", "dir": "", "title": "README", "type": "未标", "status": "生效",
              "mounts": [], "mtime": 1799289600, "inferred": true },
            { "path": "docs/proto/canvas-proto.html", "dir": "proto", "title": "canvas-proto",
              "type": "原型", "status": "生效", "mounts": [], "mtime": 1799289700, "inferred": true } ] }
```

`bind` 为 null（显式未绑定）时 `docs`/`total`/`skipped` 恒空；`dir` 为相对绑定目录的父目录全路径（多级保持完整如 `guide/ops`，前端目录树多级缩进筛选）；`mtime` 为文件修改时刻（Unix 秒，前端「按更新时间」排序）；`inferred` = title/type/status/mounts 是否有靠推断得出的字段（原型恒 true——html 无 frontmatter 可读）。**从不写仓。** 错误：`bad_param`（缺 project）；`project_not_open`；`protocol_error`。

#### GET /api/doc?project=&path=

读单篇文档正文（只读）。`path` 必须是相对项目根、POSIX 风格、段对齐落在绑定目录内的路径（越界/绝对/带反斜杠/`..` → `bad_param`）。绑定目录是外部内容：单篇损坏在此**显式报错** `protocol_error`（用户正打开这一篇，不静默跳过）。响应 200：

```json
{ "path": "docs/adr/001-junction.md", "title": "NTFS junction 决策", "type": "ADR", "status": "生效", "mounts": ["F4"], "body": "…" }
```

错误：`bad_param`（缺 project/path 或路径越界）；`project_not_open`；`docs_unbound`（404，项目显式未绑定文档库目录）；`protocol_error`（文件损坏）；`internal`（读取 IO 失败）。

### 坑库（M2 第 3 轮，D12-2/D12-3 实装）——`.archmap/pits/*.md` 读写

坑对象 = md + YAML frontmatter（PLAN §4.7 + D12 扩版字段集）。已知字段（写侧白名单顺序）：`id / title / state / mounts / src / verify / life / why / how / vcmd`，frontmatter 之后为自由 markdown 正文（证据与经过）。
- `state`（三态，写端点白名单校验）：`未修 | 已绕过 | 已修`；缺省 `未修`（D12-2：缺字段按缺省兜底，0.1.0 生成的旧文件零迁移可读——未标注的坑按未修对待）。
- `mounts`（挂载节点 key，PLAN §11.8-3 默认拍板）：与 layout.json 节点 key 约定一致——`dir:<relpath>`（模块/目录；`dir:` 空内容段 = 项目根）、`file:<relpath>`（文件），可选 `feature:<id>`（挂功能）。写端点校验三种前缀形态（`dir:`/`file:` 内容段走 files 同款仓内相对路径校验；`feature:` id 非空、≤128 字符、去重保序、不校验功能存在性）；读取容忍手编的其他值（含原型口径的裸功能 id，原样返回，前端按功能引用展示），引擎不擅自改写用户数据。
- `life`（可信度，写端点白名单校验）：`试用 | 已确认 | 已强制`；缺省 `试用`。`verify`（被验证次数）非负整数，缺省 0（读取容忍手编非数字值，按 0 计）。`src`（来源）/`why`（现象）/`how`（绕过方案或解法）自由文本；`vcmd`（可选验证命令）三态：缺省不动 / null 清除 / 字符串设置。
- 读取容忍手编的任意 `state`/`life` 值（原样返回，引擎不擅自改写用户数据）；写端点才校验白名单。
- **未知字段与用户内容纪律（同 §3 写仓纪律）**：更新只改已知字段行，frontmatter 里的行尾注释、整行注释、未知字段与正文逐字节保留；新建文件走确定性 compose（同一份坑恒产出同样的字节）。
- 事件：create / update / delete 各追加一条 `pit` 事件（`refs.pit` = 坑 id）。

#### GET /api/pits?project=&state=

坑库列表（只读）。`state` 可选过滤（给了就必须在白名单内，否则 `bad_param`）。项目须先 open；未初始化（无 `.archmap/`）或目录缺失 → 空列表。按文件名字典序；`id` 优先读 frontmatter（缺省用文件名 stem）。响应 200：

```json
{ "pits": [ { "id": "p1", "title": "热重载建假家", "state": "已绕过", "mounts": ["feature:F1", "dir:lib"],
              "src": "会话「坑=」标记", "verify": 2, "life": "已确认",
              "why": "热重载会另建一份假 profile", "how": "junction 一律锚定真实 profile 目录",
              "vcmd": null, "body": "…" } ],
  "total": 1 }
```

**从不写仓。** 错误：`bad_param`（缺 project / 过滤值非法）；`project_not_open`；`protocol_error`（任一 `*.md` frontmatter 损坏——引擎管理的协议库损坏必须显式暴露）。

#### POST /api/pit/create

请求 `{"project","title","state"?,"mounts"?,"src"?,"verify"?,"life"?,"why"?,"how"?,"vcmd"?,"body"?}`。新建坑写 `.archmap/pits/<id>.md` 并追加 `pit` 事件。

- `project` 须先 open；受写白名单约束（名单外 403 `write_forbidden` 零写入）；尚无 `.archmap/` 时按写仓纪律惰性建骨架（exclude 取会话值）。
- `title`：trim 后非空（同 feature 的 name 校验）；`state`/`life` 白名单外 → `bad_param`；`mounts` 逐条前缀形态校验（上文）；`verify` 非负整数；`body` 上限 256 KiB。校验全部通过才写盘（失败零写入）。
- `id` 引擎编：现有 `p<数字>` 形态 id 的最大 n + 1（无则 `p1`；单调递增不复活已删除的 id——events.jsonl 只追加，复活 id 会让历史歧义）。frontmatter 里手编的非 `p<n>` id 不参与编号。
- 响应 200：`{"id":"p1","initialized":<本次是否顺带建了骨架>}`。

错误：`bad_json`；`bad_param`；`project_not_open`；`write_forbidden`；`protocol_error`；`internal`。

#### POST /api/pit/update

请求 `{"project","id",<至少一个可更新字段>}`（字段集同 create；`id` 是身份不改；`vcmd` 三态：缺省不动 / null 清除 / 字符串设置；`body` 给字符串才替换正文）。给出的字段覆盖、缺省字段不动。按 id 找文件：先 `<id>.md` 正名，再扫全目录匹配 frontmatter 的 `id`（兼容用户改过文件名的手编文件）。项目未初始化 ⇒ 坑必然不存在 ⇒ 404 `pit_not_found` 且**不建骨架**。写回 + 追加 `pit` 事件。响应 200：`{"ok":true}`。

错误：`bad_json`；`bad_param`（缺 project/id、无任何可更新字段、字段校验不符）；`project_not_open`；`write_forbidden`；`pit_not_found`；`protocol_error`；`internal`。

#### POST /api/pit/delete

请求 `{"project","id"}`。删除对应文件并追加 `pit` 事件；复删同一 id → 404 `pit_not_found`（项目未初始化同 update 不建骨架）。响应 200：`{"ok":true}`。

错误：`bad_json`；`bad_param`；`project_not_open`；`write_forbidden`；`pit_not_found`；`protocol_error`；`internal`。

### 记忆（M2 第 3 轮，D12-2/D12-3 实装）——两层 memory/*.md 读写 + memory.json 开关

记忆对象 = md + YAML frontmatter（PLAN §4.8 + D12 扩版定稿）。已知字段（写侧白名单顺序）：`id / title / kind / sub / why / how / life / auth / inj / mounts / src / verify / vcmd / ver / prev / was`，frontmatter 之后为自由 markdown 正文（证据与经过）。
- **两层目录（D12 双层记忆）**：`scope:"project"`（缺省）= 项目知识层 `.archmap/memory/`（跟仓走，PLAN §4.1 骨架之一）；`scope:"personal"` = 个人记忆层 `ARCHMAP_USER_MEMORY`（缺省 `~/.archmap/memory/`，PLAN §10-6 / §11.8-5 默认口径，原型 :2162「跟人走」同款；环境变量可覆盖——测试隔离纪律：所有 e2e/契约一律指临时目录）。两层同一份字段协议、id 各自独立编号。
- `kind`（类别，写端点白名单校验）：`画像 | 协作策略 | 项目策略 | 项目模型 | 经历`；缺省 `项目策略`（缺字段按缺省兜底，D12-2；0.1.0 生成的旧文件零迁移可读）。
- `life`（生命周期五态，写端点白名单校验；原型 :591 口径）：`试用 | 已确认 | 已强制 | 已替代 | 已作废`；缺省 `试用`。
- `auth`（权威，写端点白名单校验）：`用户 | 仓库 | AI 推断`；缺省 `用户`。`inj`（注入策略，写端点白名单校验）：`常驻 | 按需`；缺省 `按需`。
- `mounts`（挂载节点 key）：与坑库 `mounts` 同口径（§pit 节：`dir:`/`file:`/`feature:` 三前缀形态、去重保序；读取容忍裸功能 id）。
- `src`（来源一句话）/`why`/`how`/`sub` 自由文本；`verify`（被验证次数）非负整数缺省 0（读取容忍手编非数字按 0 计）；`vcmd`（可选验证命令）三态：缺省不动 / null 清除 / 字符串设置。
- **版本与软删/回滚（D12-2）**：`ver` 版本号 ≥1 缺省 1——update 改动内容字段（title/kind/sub/why/how/mounts 任一）时引擎 +1，状态类改动不动版本；`was` 软删字段——遗忘（update `life` 落「已作废」）时引擎把遗忘前的值记进 `was`（已处遗忘态则不动），恢复（`life` 改回其他值）时引擎清 `was` 落 null；`prev` 替代链说明（自由文本可选，A 替代 B 时在 A.prev 记 B 的 id；引擎不改写）。「遗忘 = 软删 + 可回滚」（原型 HD3 审批门语义的确定性简化：文件保留在磁盘，改回 `life` 即恢复）。
- 读取容忍手编的任意 `kind`/`life`/`auth`/`inj` 值（原样返回，引擎不擅自改写用户数据）；写端点才校验白名单。
- **未知字段与用户内容纪律（同 §3 写仓纪律）**：更新只改已知字段行，frontmatter 里的行尾注释、整行注释、未知字段与正文逐字节保留；新建文件走确定性 compose（同一份记忆恒产出同样的字节）。
- 事件：create / update / delete 各追加一条 `memory` 事件（`refs.memory` = 记忆 id；`scope:"personal"` 的操作额外带 `refs.scope:"personal"`，事件落当前打开项目的 events.jsonl）；`memory/prefs` 开关实际变化时追加一条 `memory` 事件（`refs.pref` = `"memory"`，sum 为白话描述如「暂停从工作学习」）。
- **开关文件 `.archmap/memory.json`（PLAN §11.8-4 默认拍板）**：`{"version":0,"learn_paused":false,"inject_paused":false}`——仅存暂停学习/暂停注入两个开关与偏好，记忆内容仍在 md；version 头同既有 JSON 协议纪律；不进 init 骨架（首次设置时惰性创建）；缺失文件读取按「都不暂停」兜底。

#### GET /api/memory?project=

两层记忆列表 + 开关（只读，从不写盘）。项目须先 open。响应 200：

```json
{ "personal": [ { "id": "m1", "title": "中文沟通；主力环境 Windows + Git Bash", "kind": "画像", "life": "已确认", "…": "…" } ],
  "project":  [ { "id": "m1", "title": "改 ops/ 前先跑体检", "kind": "项目策略", "…": "…" } ],
  "prefs": { "learn_paused": false, "inject_paused": false },
  "total": 2 }
```

- `project` 数组只对已初始化项目读（只读/未初始化恒空——协议口径）；`personal` 数组恒列（个人记忆目录缺失 = 空数组，跟人走不跟仓）；`prefs` 缺失文件按缺省兜底；任一 `*.md` 损坏 → `protocol_error`（引擎管理的协议库损坏必须显式暴露；个人层目录损坏同样报）。
- 按 id 各自目录内文件名字典序；`id` 优先读 frontmatter（缺省用文件名 stem）。
- 错误：`bad_param`（缺 project）；`project_not_open`；`protocol_error`。

#### POST /api/memory/create

请求 `{"project","title","kind"?,"sub"?,"why"?,"how"?,"life"?,"auth"?,"inj"?,"mounts"?,"src"?,"verify"?,"vcmd"?,"prev"?,"body"?}`。新建**项目知识**写 `.archmap/memory/<id>.md` 并追加 `memory` 事件。

- `project` 须先 open；受写白名单约束（名单外 403 `write_forbidden` 零写入）；尚无 `.archmap/` 时按写仓纪律惰性建骨架（exclude 取会话值）。
- `scope:"personal"` 在此端点**不支持**（`bad_param`：个人记忆由人手记 / 将来的学习器沉淀，引擎不代建个人记忆文件）。
- 校验同坑库 create：`title` trim 非空；`kind`/`life`/`auth`/`inj` 白名单；`mounts` 三前缀形态；`verify` 非负整数；`ver` ≥1；`body` 上限 256 KiB。校验全部通过才写盘（失败零写入）。
- `id` 引擎编：现有 `m<数字>` 形态 id 的最大 n + 1（无则 `m1`；单调递增不复活已删除的 id）。响应 200：`{"id":"m1","initialized":<本次是否顺带建了骨架>}`。

错误：`bad_json`；`bad_param`；`project_not_open`；`write_forbidden`；`protocol_error`；`internal`。

#### POST /api/memory/update

请求 `{"project","id","scope"?,"title"?,"kind"?,"sub"?,"why"?,"how"?,"life"?,"auth"?,"inj"?,"mounts"?,"src"?,"verify"?,"vcmd"?,"ver"?,"prev"?,"body"?}`（至少一个可更新字段；`id` 是身份不改；`vcmd`/`prev` 三态：缺省不动 / null 清除 / 字符串设置）。给出的字段覆盖、缺省字段不动；生命周期语义见上文 `ver`/`was` 条。按 id 找文件：先 `<id>.md` 正名，再扫全目录匹配 frontmatter 的 `id`。
- `scope` 缺省 `project`（写 `.archmap/memory/`，受写白名单约束、项目未初始化 ⇒ 404 `memory_not_found` 不建骨架）；`scope:"personal"` 写引擎个人记忆目录（不受写白名单约束、不建骨架——见 §3 例外条）。
- 响应 200：`{"ok":true}`。错误：`bad_json`；`bad_param`；`project_not_open`；`write_forbidden`（仅 project 层）；`memory_not_found`；`protocol_error`；`internal`。

#### POST /api/memory/delete

请求 `{"project","id","scope"?}`。物理删除对应文件并追加 `memory` 事件（软删走 update `life=已作废`；这里是「永久删除」）。scope 语义同 update；复删同一 id → 404 `memory_not_found`（项目层项目未初始化同报不建骨架）。响应 200：`{"ok":true}`。

错误：`bad_json`；`bad_param`；`project_not_open`；`write_forbidden`（仅 project 层）；`memory_not_found`；`protocol_error`；`internal`。

#### POST /api/memory/prefs

请求 `{"project","learn_paused"?,"inject_paused"?}`（至少给一个开关；给出的覆盖、缺省不动）。读合并写回 `.archmap/memory.json`（文件缺失按缺省兜底；首个写操作惰性建骨架，同 `source/bind` 口径；受写白名单约束）。开关实际变化时追加 `memory` 事件。响应 200：`{"ok":true,"learn_paused":<bool>,"inject_paused":<bool>,"initialized":<本次是否顺带建了骨架>}`。

错误：`bad_json`；`bad_param`；`project_not_open`；`write_forbidden`；`protocol_error`（memory.json 损坏或版本不符）；`internal`。

### 收件箱（M2 第 4 轮，D13 实装；M3 R1b（D22-2）扩候选暂存）——候选现算 + `.archmap/inbox.json` 忽略记录 + agent 候选暂存

候选**一律现算、无状态**：GET 每次从既有协议数据（扫描文件集、features.json、tasks/\*.md、
pits/\*.md、sources.json、events.jsonl、checks.jsonl+文档库索引——最后这对是 M3 R5b（D27）
冲突预警规则的素材）按规则生成，不落候选文件。候选生成走 provider 接口
（D13）：M2 自带**确定性规则 provider**（响应 `provider:"rules"`），不依赖任何模型；LLM
provider 只留接口扩展位不实装（PLAN §11.8-6 默认拍板），将来接入只换实现、契约不变。
M3 R1b（D22-2）起 `.archmap/inbox.json` 从「仅忽略记录」扩为「**忽略记录 + agent 候选暂存**」
（加字段不改名；0.2.0 旧文件仅 dismissed 零迁移可读；候选条目损坏读取显式 `protocol_error`）：
宿主 agent 起草/采收的候选经 `POST /api/inbox/submit` 暂存进同文件新可选数组 `candidates`
（空表不落该键——dismiss-only 的旧文件字节零变化）——这是 **AI/宿主 agent 送候选的唯一通道**，
「AI 不直写库」纪律的入口面（0.2.0 P5 起用户在画布上写的批注意图（kind=canvas-note）也经同一
通道暂存——意图是给人和 agent 看的候选，同样不是库内事实，人审采纳后才落库）：候选不是库内事实（人审采纳后才经既有显式写端点落库），
采纳 = 前端按候选 payload 组合既有显式写端点逐条执行（spec/create、feature/update 写验收
条目、task/create 带 covers 等），复用写前快照兜底、失败即停逐条报（R2 落采纳流；harvest
候选采纳映射（M3 R6b，D30-1）= 逐条目组合 memory/create 仅项目知识层 / pit/create /
task/create，逐条采纳或整包采纳、全部归档后对候选 id 调 dismiss——同款失败即停语义）。

**规则与阈值（本轮定稿；PLAN 未给定数值）**：

| 类型 id 前缀 | 规则 | 阈值 | 证据行 | 采纳直达（组合既有写端点） |
|---|---|---|---|---|
| `cluster:<dir>`（项目根用 `.`） | 未归属文件聚簇：不属于任何功能的扫描文件按所在目录聚类 | 同目录 ≥ **3** 个未归属文件（< 3 视为噪声不出候选） | 逐文件「`<path>`（未归属任何功能）」，>10 条折叠 | `POST /api/feature/create`（建议名=目录名、根目录候选=「根目录文件」；files=该目录全部未归属文件） |
| `docbind:docs` | 绑定目录文档失联：sources.json **显式改绑**的 docs 目录不在磁盘上（骨架初值/缺省绑定 `docs/` 不算——没人真正改绑过就无误报） | 目录不存在即触发（每项目至多一条） | 「绑定：docs → `<dir>`」「目录在项目里已不存在」「最近一次相关记录：`<时刻>（<sum>）`」（source 记录命中时） | `POST /api/source/bind` 且 `dir:null`（解除失联绑定=清理）；「重新归属」（改绑到新位置）需人指目录，走「改后采纳」去文档库页 |
| `docref:<task id>` | 任务引用的文档失联：task 的 `docs[]` 指向磁盘上已不存在的文件（文档改名未跟随） | 有失联引用即触发（逐任务一条） | 逐路径「`<path>`（文件已不存在）」+「现存引用 N 篇 · 失联 M 篇」 | `POST /api/task/update`（docs=现存引用，清理失联项）；重新归属走「改后采纳」去任务库 |
| `pitverify:<pit id>` | 未修坑超 **14** 天未记验证 | 距最近一次记录 > 14×86400 秒（严格大于） | 「状态：未修」「最近一次记录：`<时刻>（<sum>）`」或「没有任何记录，按文件时刻 `<时刻>` 起算」「已验证 N 次」 | `POST /api/pit/update`（verify=当前值+1，即坑库页「记一次验证」同款） |
| `taskstall:<task id>` | 任务停滞：可派发或进行中（设计·实现·验证中）超 **7** 天无事件 | 距最近一次记录 > 7×86400 秒（严格大于） | 「分诊：… · 阶段：… · 负责人：…」「最近一次记录：…」或「没有任何记录…」「已停滞 N 天」 | **无**——跟进是人的动作（派发/改分诊/归档），没有确定性的直接落库含义；候选卡只有「改后采纳」与「忽略」，不硬造写动作 |
| `conflict:<feature id>`（M3 R5b，D27） | 冲突预警：功能的归属文档集中 **≥2 份** mtime 晚于最近一次**功能级**体检通过记录时刻（同一推导也输出到 `GET /api/checks` 的 `features[].conflict`——见 §冲突预警节；三态推导不受影响，黄条是判据③的叠加信号） | ≥ **2** 份（1 份只算判据③的待复检；无通过记录无基准不警；mtime 严格大于、秒精度同秒按「没动」计） | 逐文档「`<path>`（体检通过之后被改动）」，>10 条折叠 +「最近一次体检通过：`<RFC3339>`」 | `POST /api/checks/run`（body `{"feature":"<id>"}`，即复检该功能——复检通过后基准前移，若无 ≥2 份新改动即归零） |

「最近一次记录」= events.jsonl 里最后一条 refs 命中该对象的记录（`refs.task`/`refs.pit`/`refs.lib`）；
没有记录时退回对象文件的修改时刻（手编文件也有确定性时刻）。聚簇按**会话扫描缓存**（与画布
同一份图）：新落盘文件要先「重新扫描」才进候选。候选排序稳定：聚簇（文件多者优先，同数按目录
字典序）→ docbind → docref → pitverify → taskstall（各按对象 id）→ conflict（按 feature id
字典序，M3 R5b 起）。

#### GET /api/inbox?project=

只读、零写入。响应 200：

```json
{
  "project": "<项目绝对路径>",
  "provider": "rules",
  "candidates": [
    { "id": "cluster:lib", "type": "cluster", "title": "…", "suggest": "…",
      "evidence": ["…"], "project": "<项目绝对路径>",
      "adopt": { "endpoint": "/api/feature/create", "body": { "…": "…" } } }
  ],
  "submitted": [
    { "id": "spec:1", "type": "spec", "title": "…", "payload": { "…": "…" },
      "by": "agent", "at": "RFC3339" }
  ],
  "dismissed": [ { "id": "…", "type": "…", "title": "…", "at": "RFC3339" } ],
  "triage": [ { "…task 对象全文，tri ∈ 待分诊/等信息…" } ],
  "count": { "candidates": <n>, "submitted": <n>, "triage": <n>, "total": <规则候选+待分诊> }
}
```

- `adopt` 为 `null` = 该候选没有「采纳」直达（如 taskstall）；前端「采纳」按 `adopt.endpoint`
  组合既有写端点完成落库（复用全部写守卫），**不新增采纳端点**。
- `submitted`（M3 R1b 增字段）= `.archmap/inbox.json` 暂存的候选（agent 起草/采收/生成包 +
  0.2.0 P5 画布批注意图包 + 0.2.0 P8 模型复核参考包，见 `POST /api/inbox/submit`；`payload`
  引擎不解释内部键原样透出）；
  被忽略指纹同样从本列表
  剔除（记录仅存于已忽略列表，与规则候选同口径）。采纳后的清理 = 前端对其 id 调
  `inbox/dismiss`（从列表剔除；候选本体留在暂存，历史可溯）。
- `count.submitted` 单列（加字段不改名）；`total` 语义不变 = 规则候选 + 待分诊。
- `dismissed` = `.archmap/inbox.json` 的忽略记录（见下）；命中的候选从 `candidates` 与
  `submitted` 剔除。
- `triage` + `count` 即收件箱计数口径：候选 + 待分诊任务（`tri ∈ {待分诊, 等信息}`，原型 :725）。
- 只读项目 / 尚未初始化：**空表 200**（`candidates/dismissed/triage` 全空、计数全 0）而非错误——
  无 `.archmap/` 就没有可现算的数据，不扫描、不写盘。
- `project` 未 open → `project_not_open`；协议文件损坏 → `protocol_error`；缺参 → `bad_param`。

#### POST /api/inbox/dismiss

请求 `{"project","id","type"?,"title"?}`。显式写：把候选指纹落进 `.archmap/inbox.json`
（`{"version":0,"dismissed":[{"id","type","title","at"}]}`，缺失文件首个写操作惰性创建，
与 memory.json 同款；受写白名单约束、进程内写锁、校验失败零写入）并追加一条 `inbox` 记录
（`refs.candidate` = id）。`id` = 候选指纹（如 `pitverify:p4`），trim 后必填非空、≤256 字符；
`type`/`title` 是忽略时刻的快照（已忽略列表展示用；可选、trim）。同 id 幂等：覆盖原记录、
保持首次出现的位置。响应 200：`{"ok":true,"dismissed":[…],"initialized":<是否惰性建了骨架>}`。
被忽略的候选此后不再进 GET 的 `candidates`（对象被处理或指纹不再生成时，记录仅存于已忽略列表）。

错误：`bad_json`；`bad_param`（缺 project/id、id 超长）；`project_not_open`；`write_forbidden`；
`protocol_error`（inbox.json 损坏或版本不符）；`internal`。

#### POST /api/inbox/submit（M3 R1b，D22-2 实装）

显式写：宿主 agent 送候选的唯一通道（AI 不直写库纪律的入口面；0.2.0 P5 起用户在画布上
写的批注意图也走同一通道——前端打包成 `canvas-note` 候选暂存，供 agent 起草时取件；
0.2.0 P8 起「第二意见」的模型复核参考同通道——换个模型给待验收任务的改动提参考意见，
`review` 候选暂存进收件箱供人参考）。请求
`{"project","kind","title","payload","by"?}`：

- `kind` 必填，只认五类（D22-2 定稿两类 + 0.1.0 主菜A 增 `generate` + 0.2.0 P5 增
  `canvas-note` + 0.2.0 P8 增 `review`，只加不改名）：
  `spec`（需求起草包：澄清问题/需求稿/验收草稿/任务拆解草稿四件）、`harvest`（会话采收包，
  D30：决策/坑/待办逐条目）、`generate`（LLM 功能生成候选包，0.1.0 主菜A：可选
  features[]/flowEdges[]/tasks[] 三个数组）、`canvas-note`（画布批注意图包，0.2.0 P5：
  notes 逐条目 = text 一句话意图 + refs 对象引用数组，稳定 ID `feature:<id>` /
  `file:<relpath>` / `task:<id>`，供 agent 起草时定位）与 `review`（模型复核参考包，0.2.0 P8
  第二意见：`opinion` 三段 `agree`/`concerns`/`suggestions` + `notice` 标注
  「模型复核参考·不是验收依据」——**参考意见不是验收依据，验收以测试复跑为准**，绝不参与
  验收判定）；其余 → `bad_param`。
- `kind=generate` 负载轻量校验（0.1.0 主菜A）：可选 `features[]`/`flowEdges[]`/`tasks[]`
  三个数组（缺数组 = 合法空包）；`features` 条目 `name` 必填、`tasks` 条目 `title` 必填、
  `flowEdges` 条目只查对象形态（轻量准入——id/from/to 的完整校验属采纳时落库端点
  `features/flow` 的职责，不在收件箱重复）；各数组独立封顶（features 64 / flowEdges 128 /
  tasks 64，超限 → `bad_param` 防滥用）；未知键容忍（引擎不解释内部键）。**采纳编排不加
  新内核端点**——由宿主侧组合既有显式写端点（spec/create、task/create、features/flow、
  feature/update acceptance）完成（AI 不直写库纪律：候选不是库内事实，内核只做结构准入）。
- `kind=canvas-note` 负载引擎不解释内部键（同 spec/harvest）：形态指引 = `notes` 逐条
  `{text, refs[]}`；**采纳映射（前端组合既有写端点，不新增端点）** = 逐条 `task/create`
  「开成任务」（title=意图原文、planned=功能引用、files=文件引用——与 harvest 待办采纳
  同款纪律，不预设分诊阶段）或 `inbox/dismiss` 忽略；agent 侧「意图→任务书」的富起草流
  由 /spyhop skill 后续增强（0.2.0 P5 不做，如实注记）。
- `kind=review` 负载引擎不解释内部键（同 spec/harvest/canvas-note）：形态指引 = `notice`
  固定标注 + `opinion` 三段 + `task`/`taskTitle` 指回工单 + `meta` 意见来自哪条通道与哪个
  模型（如实报「换的是哪个模型」）；解析失败时附 `parseFailed` + `raw` 原文（绝不静默丢弃）；
  **可选 `basis`**（交叉复核对标补强，只加——旧候选没有这个键）= 意见基于当时的材料
  `{evidence, progress, criteria, files, structural, evidenceAt}`（完工证据 / 进度上报 / 验收条目 /
  改动文件四个计数 + 改动前后结构对照是否取到 + 最近一条完工证据的时刻——读的人看得出这份意见
  是对着哪一版证据说的；任务后来重新交过证据时，这一行与详情里的证据对不上，一眼看得出该重新要一份）。
  **采纳映射（前端组合既有写端点，不新增端点）** = 「建议开成任务」`task/create`（title=
  建议段首行、body=三段全文留档——与 canvas-note 开成任务同款纪律）或 `inbox/dismiss` 忽略；
  这是**可选辅助意见**，采纳与否都不影响验收判定（验收裁判只有引擎逐条复跑测试）。
- `title` 必填 trim 非空（同 feature 的 name 校验）。
- `payload` 必填且**必须是 JSON 对象**——自由结构，引擎不解释内部键（spec 四件 / harvest
  逐条目 / canvas-note 逐条意图 / review 三段的形态指引在 skill 文档，引擎只存展示与采纳
  所需结构；generate 三数组为唯一例外——只做上述轻量准入校验）；非对象 → `bad_param`。
- `by` 可选（提交方自报标识，引擎不认证、如实记录；缺省或空白 → 落档「agent」，与 waive
  的 by 缺省「用户」同款纪律；画布批注由 UI 自报「你」，模型复核参考自报「模型复核」）。
- 候选暂存进 `.archmap/inbox.json` 的 `candidates` 数组（只追加）：`id` 引擎编（`spec:<n>`
  / `harvest:<n>` / `generate:<n>` / `canvas-note:<n>` / `review:<n>`，各类独立取现存最大 n+1
  单调递增）、`at` 引擎盖章 RFC 3339。缺失文件首个写操作惰性创建（与 dismiss 同款）；受写
  白名单约束、进程内写锁、写前快照（inbox.json 整文件覆盖写）、校验失败零写入零入史。追加一条
  `inbox` 事件（**复用既有 kind**；`refs.candidate` = id、`refs.kind`、`refs.by`，actor = by，sum
  白话 `收到需求起草候选「<title>」` / `收到会话采收候选「<title>」` / `收到功能生成候选「<title>」`
  / `收到画布意图候选「<title>」` / `收到模型复核参考候选「<title>」`）。
- 只读会话首个写操作惰性建骨架（与 dismiss 同款先例）。响应 200：
  `{"ok":true,"id":"<生成的候选指纹>","submitted":[…暂存全量…],"initialized":<是否惰性建了骨架>}`。

错误：`bad_json`；`bad_param`（缺 project·kind·title·payload / kind 不在白名单五类内 / title
空白 / payload 非对象 / generate 负载缺必填字段或超上限）；`project_not_open`；`write_forbidden`；`protocol_error`
（inbox.json 损坏或版本不符或既有候选条目损坏——损坏显式暴露，拒读零写入）；`internal`。

events kind 枚举增补 `inbox`（第 11 个）；M3 R1b 的 submit 复用之（枚举不变）。

### 功能体检（M2 第 5 轮·体检与健康层，D16 实装）——`.archmap/checks.jsonl` 只追加记录

设计定稿见 PLAN §11.9（诊断闭环设计节）。功能可挂**一条体检命令**：features.json 功能对象
新增可选字段 `check`（字符串，缺省 = 未配置，该功能不参与健康层、无徽标）；
feature/create·update 支持（update 三态：缺省不动 / `null` 或空白清除 / 字符串设置，
写入前过命令安全校验）。协议 version 不跳号；0.1.0 旧文件无此键零迁移可读。

**命令安全约束（引擎侧闸门，违反即拒绝且零运行零写入）**：
1. 运行哪条命令完全由 features.json 该功能的 `check` 决定，run 端点**不收命令串**；
2. 声明时（feature/create·update）与运行前（checks/run 对当前声明值）两端校验——手编
   features.json 绕过声明校验的，运行闸门照拦，任一功能命令不合法 → 整个请求 `bad_param`、
   一个子进程都不启动；
3. 禁 shell 组合注入形态：命令串含 `` ` `` `$` `|` `&` `;` `<` `>` 或换行任一即拒；执行 =
   空白切分成程序名 + 参数表直接 spawn（`std::process::Command`，cwd = 项目根，不经任何
   shell；引号不是语法，含空格参数写脚本文件再调用）；
4. 非交互（stdin 关闭）+ 超时强杀（`timeout_secs` 缺省 60，可带 1–600；超时按失败记录
   `ok:false, timeout:true, exit:null`）；stdout/stderr 各截断尾部 2 KiB 只随**当次**响应
   回传，不落盘；
5. 只读项目拒绝运行：只读会话（含未初始化）→ `403 check_readonly`、零写入、**不惰性建骨架**
   （记录是体检的产物，不是建档案的意图）；只读语义先于功能查找；
6. check 事件只带结论（`refs.result` = `"pass"|"fail"`），命令全文只在记录的 `cmd` 字段。

**`.archmap/checks.jsonl`**：events.jsonl 同款只追加纪律（引擎不改写已有行；损坏行读取显式
`protocol_error`）。每行一个 JSON 对象，字段表：

| 字段 | 类型 | 语义 |
|---|---|---|
| `at` | string | RFC 3339 UTC（引擎盖章；同一次运行的事件与记录共享同一 `at`） |
| `feature` | string | 功能 id |
| `cmd` | string | 体检命令原文（`check` 声明值快照） |
| `ok` | bool | 通过（退出码 0）/ 失败（非 0、超时、进程未能启动） |
| `timeout` | bool | 是否超时被杀 |
| `exit` | int \| null | 退出码；超时或进程未能启动为 null |
| `commit` | string \| null | 运行时项目 git HEAD（40 位；非 git 仓 / 无提交 null） |
| `changed` | string[] | 自该功能上一次**通过**记录以来的改动清单（引擎现算；无基准 → 空） |
| `files` | string[] | 本次运行时挂载文件快照（挂载集变化的比对基准） |

**健康三态确定性口径**（内核纯函数；对配置了 check 的功能逐个推导）：

| 态 | 判定（按序先命中先定） | title（白话） |
|---|---|---|
| `fail` | 最近一条记录 `ok:false`（含超时/无法启动） | 最近体检失败 |
| `pass` | 最近一条记录 `ok:true` 且自该记录以来无改动 | 最近体检通过 |
| `stale` | 最近一条记录 `ok:true` 但有改动；或配置了命令但零记录 | 改动后未重新体检 / 还没体检过 |

「自该记录以来有改动」三判据：① git 改动集（`git diff --name-only <基准 commit> HEAD` ∪
`git status --porcelain` 含未跟踪）命中该文件 **且** 文件 mtime 晚于通过记录时刻（mtime 给
「通过之后才动过」定序——通过前已脏、通过后没动过的文件不算改动即复检归绿的关键，touch
同样不算；基准 commit 为 null 或 git 不可用 → 纯 mtime 口径；时间戳秒精度，与通过记录同秒
内的落盘改动按「没动」计）；② 当前 `files[]` ≠ 最近通过记录的 `files` 快照（集合比较——
成员增删算改动、顺序重排不算，触发待复检但不进 `changed` 清单）；③ 归属文档（文档库
mounts 含 `feature:<id>` 或裸 id）中存在 mtime > 通过时刻者。改动清单 = ①∪③ 按路径字典序。
只看最后一条记录。

#### GET /api/checks?project=

只读零写入。响应 200：

```json
{ "project": "<项目绝对路径>", "total": 2,
  "checks": [ { "at": "…", "feature": "F1", "cmd": "…", "ok": true, "timeout": false,
                "exit": 0, "commit": "…", "changed": [], "files": ["lib/a.ts"] } ],
  "features": [ { "feature": "F1", "name": "…", "state": "pass", "last_at": "…",
                  "last_ok": true, "changed": [] } ] }
```

- `checks` = checks.jsonl 尾部 ≤200 条（旧→新）；`total` = 文件内总条数。
- `features[]` = 全部配置了 check 的功能（features.json 顺序）各一条三态推导；
  `changed` = 自最近一次通过记录以来的改动清单现算（通过态空）。
- M3 R5b（D27）起 `features[]` 条目在冲突信号出现时增可选 `conflict` 对象
  （`{"docs":["…","…"],"base_at":"<最近一次功能级通过记录 RFC3339>"}`；无信号无该键——
  与 `waiver` 同款「只在特定态出现」纪律）。判定与收件箱 `conflict` 候选同一纯函数推导
  （见 §冲突预警节）；`conflict` 不参与三态判定（判据③的叠加信号）。
- 只读 / 未初始化项目 → 空表 200（`checks`/`features` 空、`total` 0，同 inbox 口径）。

错误：`bad_param`（缺 project）；`project_not_open`；`protocol_error`（features.json 或
checks.jsonl 损坏）。**从不写仓。**

#### POST /api/checks/run

显式写（受写白名单约束）。请求 `{"project","feature"?,"timeout_secs"?}`：

- `feature` 缺省 = 全部配置了 check 的功能（features.json 顺序）；点名未配置 check 的功能 →
  `bad_param`；点名不存在的功能 → `feature_not_found`（未初始化项目在只读闸门先拒）。
- 校验全部通过后逐功能执行：子进程（上文安全约束）→ `checks.jsonl` 追加一条记录 →
  `check` 事件一条（`refs.feature`=id、`refs.result`="pass"|"fail"，sum 如
  `体检通过「名称」`/`体检失败「名称」`/`体检失败「名称」（超时 N 秒被终止）`，actor = 请求体
  `actor`、缺省「你」——0.1.1 铺垫，见 §3「事件署名 `actor`」）。
  记录的 `changed` 在子进程启动前按当前记录现算。
- 任何校验失败（含任一功能的命令不合法、timeout_secs 越界、协议文件损坏）都发生在**任何
  子进程启动之前**——零运行零写入。

响应 200：`{"ok":true,"ran":<n>,"results":[{"feature","cmd","ok","timeout","exit","changed","at","stdout","stderr"}]}`（`stdout`/`stderr` 为截断尾部，仅当次回传）。

错误：`bad_json`；`bad_param`（缺 project / check 未配置 / 命令不合法 / timeout_secs 越界）；
`project_not_open`；`write_forbidden`；`check_readonly`（403，只读项目拒绝运行，不建骨架）；
`feature_not_found`；`protocol_error`。

events kind 枚举增补 `check`（第 12 个）。

### 版本管理（M2 第 5 轮·后半，D17-D19 实装）——`.archmap/history/` 写前快照与恢复

设计口径见 PLAN §11.10。快照纪律（D17）：引擎**全部显式写端点**在写锁内、任何文件落盘/删除之前，把本次即将整体改写或删除的 `.archmap/` 内每个文件原样（字节不变）快照一批——一批一个目录 `.archmap/history/<批次id>/`，批次 id = UTC 微秒紧凑时间戳（同刻冲突 `-2` 后缀），目录内文件按剥掉 `.archmap/` 前缀的相对布局存放（`features.json`、`tasks/t1.md`），并写 `manifest.json`：`{"version","at","op","files":[…]}`（files = 项目根相对路径，op = 触发端点名）。**只追加**：引擎不改写已有批次、绝不清理；`history/` 缺失视为空（人工删整个目录 = 放弃版本历史，按空处理不重建）。不快照三类：只追加文件（events.jsonl / checks.jsonl——恢复它们违背只追加）；个人记忆层（引擎自有目录不属项目仓）；新建文件（无内容可保，不建空批次）。**内容去重**：目标文件内容与该项目 history 中该文件**最近一次快照**一致时跳过；批次内全部条目被去重时整批不建。快照覆盖的写端点：feature create·update·delete → features.json；layout/save → layout.json（仅当带 positions——纯相机写不入史：相机是画布视角不是内容）；reanchor/confirm → 实际落盘的 features.json/layout.json（幂等空操作不快照）；source/bind → sources.json；workspace save·delete → workspace/<name>.json（含大小写变体旧文件）；task/pit/memory update·delete → 对应 md（memory 仅项目层）；memory/prefs → memory.json；inbox/dismiss → inbox.json；project/init 与各 create（新文件）不快照。快照失败按 `protocol_error` 返回且零落盘（写前失败安全）。校验失败零写入的端点同样零入史（快照 hook 在全部校验通过之后）。

#### GET /api/history?project=

只读零写入。响应 200：

```json
{ "project": "<项目绝对路径>", "total": 2,
  "batches": [ { "id": "20261115T093000123456Z", "at": "2026-11-15T09:30:00Z",
                 "op": "task/delete",
                 "files": [ { "path": ".archmap/tasks/t1.md", "deleted_now": true } ] } ] }
```

- `batches` 新→旧（批次 id 字典序 = 时间序）；`deleted_now` = 该文件当前磁盘已不存在（**回收站反查口径 D19：现算，非持久标记**——恢复成功后自动翻 false 退出回收站）。
- 只读 / 未初始化项目 → 空表 200（`history/` 缺失视为空，同 inbox/checks 口径）。
- 错误：`bad_param`（缺 project）；`project_not_open`；`protocol_error`（manifest 损坏、版本不符或 files 条目越界——引擎管理的协议数据损坏显式暴露）。

#### GET /api/history/item?project=&id=&path=

只读零写入。读某版内容（ui 端「与当前 diff」与恢复预览共用这一份数据）：

```json
{ "project": "…", "id": "20261115T093000123456Z", "at": "…", "op": "task/delete",
  "path": ".archmap/tasks/t1.md", "content": "<快照全文>", "current": "<当前全文>|null" }
```

- `current` = 当前磁盘全文；文件已删为 null。`path` 必须在该批次 manifest 的 files 内（禁读取批次外文件）；批次 id 与 path 都过穿越校验（禁路径分隔符与 `..` 段）。
- 错误：`bad_param`（缺参 / id 或 path 形态非法）；`project_not_open`；`history_not_found`（404：批次不存在、manifest 缺失、path 不在该批次）；`protocol_error`（manifest/快照损坏、快照内容非 UTF-8 文本）。

#### POST /api/history/restore

显式写（走显式写全流程，D18）。请求 `{"project","id","path"?}`——`path` 缺省 = 恢复批次内全部文件；给定 = 只恢复该文件（必须在批次 manifest 的 files 内）。流程：会话查找 → `write_guard` → 写锁 → 校验批次与恢复清单 → **恢复前对当前将被覆盖的文件再快照一批**（`op:"history/restore"`，防误恢复；与最近快照内容一致时去重不建批次）→ 把快照全文写回原路径（目录缺失自动重建；文件已删则重建——回收站恢复）。响应 200：`{"ok":true,"restored":[".archmap/…"],"snapshot_id":"<防误批次id>|null"}`。

- **恢复粒度 = 文件版本**：features.json 等整文件恢复会把该文件回到快照时刻，同文件里其他对象的后续改动一并回退（界面恢复确认里如实说明）。恢复不进事件流（events kind 枚举不变；防误批次本身就是恢复动作的记录）。只追加文件不在任何批次内，不可经此端点恢复。
- 错误：`bad_json`；`bad_param`（缺参 / id 形态非法）；`project_not_open`；`write_forbidden`（写白名单外 403 零写入）；`history_not_found`（404：批次不存在或 path 不在批次内；只读 / 未初始化项目无历史可恢复，同报且零写入、不建骨架）；`protocol_error`。

错误码表增补 `history_not_found`。events kind 枚举不变（第 12 个仍是 `check`）。

### 回放（M3 R5a，D26 实装）—— GET /api/replay

设计口径见 PLAN §13.2-D26。只读零写入：按历史素材现算重建，绝不改当前数据、绝不猜测补全。

#### GET /api/replay?project=&at=<RFC 3339 秒精度>

- `at`：目标时刻（`YYYY-MM-DDTHH:MM:SSZ`，或带 `±HH:MM` 偏移；按 epoch 秒比较，不接受小数秒）。缺参或解析失败 → `bad_param`。
- **批次选择（D26「含该文件的最晚 ≤at 快照批次」逐字落地）**：对每个协议文件（`features.json` / `layout.json` / `specs/*.md` / `tasks/*.md` / `pits/*.md` / `memory/*.md`）取 `manifest.at ≤ at` 的最新批次，批次内快照字节即该文件的历史字节；同秒多批次取批次 id 较大者（id 内嵌微秒 = 更晚）。该文件无 ≤at 快照 → **不显示**并在 `gaps[]` 注明口径（绝不拿更晚的快照冒充该时刻状态）。
- **写前快照口径（D17）**：批次内容 = 触发那次改动**之前**的内容，`effective_at`（实际采用的快照时刻，恒 ≤ at）才是响应所表达的时刻——界面横幅按 `effective_at` 显示「正在查看 <时刻> 的历史状态」。`at` 晚于最新批次时按最晚可用留档重建，`notes[]` 给出写前快照口径说明。
- `checks.jsonl` 按 `at ≤ t` 过滤（时间无法解析的条目保留，不静默丢素材）后跑与 `GET /api/checks` **同一健康推导纯函数**得历史三态；当时 git 改动集 / 归属文档 mtime / 挂载文件 mtime 没有留档 → 推导输入为空（不借用当前盘面，保证确定性），挂载集变化判据由记录内 files 快照照常生效；`checks[]` 响应取尾部 ≤200 条（同 checks 口径），推导用全量过滤结果。`events.jsonl` 按 `at ≤ t` 过滤得历史时间线。
- **缺口标注 `gaps[]`**（逐项 `{scope, code, message}`，白话直出给界面）：
  - `no_material`：该维度在 `at` 之前没有任何快照（如 history 出现之前的早期时段）→ message 含「**该时段无留档**」，维度返回空（features/layout 为 null）；
  - `no_snapshot`：部分对象（或从未快照的对象）在该时刻无留档 → message 逐路径列明「按口径不显示」（路径剥 `.archmap/` 前缀）。
- **`notes[]`**（固定文案，覆盖不到的维度如实说明）：画布回放只显示功能层（目录与文件的扫描结果没有历史留档——代码层是引擎缓存无历史，D5 口径）；体检历史结论按当时的记录推导、改动清单不回放；`effective_at < at` 时另给写前快照口径一句。

响应 200（字段序固定；同 at 两次调用**逐字节一致**——全部输入来自快照字节与 `at ≤ t` 过滤，无「当前时刻」字段）：

```json
{ "project": "<项目绝对路径>", "at": "<请求时刻>",
  "effective_at": "<实际采用的快照时刻>|null", "batch": "<批次id>|null",
  "features": [ { "id": "F1", "name": "…", "files": ["lib/a.ts"] } ] | null,
  "layout": { "positions": { "feature:F1": {"x":0,"y":0} }, "camera": null } | null,
  "tasks": [ … ], "specs": [ … ], "pits": [ … ], "memory": [ … ],
  "health": [ { "feature":"F1","name":"…","state":"pass|stale|fail|waived","last_at":…,"last_ok":…,"changed":[…] } ],
  "checks": [ … ], "events": [ … ],
  "gaps": [ { "scope": "tasks", "code": "no_material", "message": "该时段无留档：…" } ],
  "notes": [ "画布回放只显示功能层：…" ] }
```

- `features` / `layout`：null = 该时刻无留档（不显示）；数组/对象 = 重建结果（可为空表——快照字节本身就是空表）。
- 只读 / 未初始化项目 → 全空 200（无档案即无留档：`features`/`layout` null，集合与 `checks`/`events`/`gaps` 空数组），零写入不建骨架。
- 错误：`bad_param`（缺 project / 缺 at / at 非法）；`project_not_open`；`protocol_error`（manifest 损坏、manifest.at 非 RFC 3339、批次声明的快照文件缺失、快照非 UTF-8、快照 JSON/md 损坏——引擎管理的协议库损坏显式暴露，沿用 R1 口径）。POST 同路径 → 405。

### 冲突预警（M3 R5b，D27 实装）——GET /api/checks `features[].conflict` + 收件箱 `conflict` 候选（同一推导两处消费）

设计定稿见 PLAN §13.2-D27。**无新端点**：冲突预警是既有两个只读端点上的叠加字段/候选，
判定 = 内核纯函数 `conflict::doc_conflicts`（现算、无状态、确定性：同输入逐字节一致输出），
一处实现两处消费——「同一推导输出双消费」的机械保证见下。

**规则（D27 拍板原文）**：功能 F 的归属文档集（文档库索引 `mounts` 含 F）中存在 **≥2 份**
文档 mtime > F 最近一次**功能级**体检通过记录时刻（checks.jsonl 该功能记录子流内最后一条
`ok:true` 运行记录；条目级记录与豁免行不算）→ 冲突信号。细则：

- **≥2 份才警**（`CONFLICT_MIN_DOCS = 2`）：1 份归属文档改动只算三态判据③的待复检，不出
  冲突信号；3 份、5 份仍是一个信号一份清单（布尔阈值不是计数器——不按份数叠加候选或黄条）。
- **与三态的关系（定稿）**：判据③不动，冲突是③的**叠加信号**——不参与
  `derive_health` 的任何状态判定（1 份 / 2 份改动下三态同样判 `stale`，黄条只决定预警有无）。
- **无基准不警**：从未体检通过 / 只有失败记录 / 未配置 check 的功能无「结论可能已过期」
  可言，不警（与判据③无通过基准时清单为空同口径）。
- **严格大于 + 秒精度**：mtime 恰等于通过时刻（同秒落盘）按「没动」计；mtime 不可得（0）
  不算改动；`base_at` 解析失败按 0 计（与判据③基准同款宽容）。
- **复检归零**：复检通过后基准前移到新的通过时刻，之前的改动不再计——两份改动若无后续
  新改动，重新体检通过即归零（候选与黄条同消）。
- **回放不含冲突**：D26 回放范围 = 功能层三态；历史归属文档 mtime 不在快照素材里，
  `GET /api/replay` 的 `health[]` 不带 `conflict`（如实不带，不猜历史）。

**两处消费（呈现定稿 = 画布功能卡黄条角标 + 功能抽屉说明 + 收件箱候选，可 dismiss）**：

1. `GET /api/checks` 的 `features[]` 条目增可选 `conflict` 对象（见 §功能体检节字段说明）
   ——画布黄条与功能抽屉说明的数据源；端点侧每次现算，与三态推导并行不干扰。
2. `GET /api/inbox` 的规则候选增 `conflict:<feature id>` 类型（见 §收件箱节规则表）
   ——判定输入由 `assemble_inbox` 装配（checks.jsonl + 文档库索引喂**同一**纯函数；
   与 `/api/checks` 各自调用但判定只有一份），可 `POST /api/inbox/dismiss` 忽略；
   采纳 = `POST /api/checks/run` 点名该功能（复检——冲突的确定性解法）。

同参数两次调用逐字节一致；GET 全程零写入；只读 / 未初始化项目无 `conflict`（空表语义）；
features.json / checks.jsonl 损坏 → `protocol_error`、绑定目录 IO 错误同（宿主端点既有错误
路径，无新增错误码；绑定目录内单篇 md 损坏是跳过收录不报错——文档库既有口径）。

### 巡视周报（M3 R5c，D28 实装）—— GET /api/report

设计口径见 PLAN §13.2-D28。只读零写入：四件全部**打开现算**（被调用时从既有协议数据推导一次），端点零定时器、零后台线程、零落盘——触发口径定稿 = 打开页面现算 + 界面手动「重新盘点」按钮（无任何常驻/轮询路径）。

#### GET /api/report?project=

四件（D28 决策条款）：

1. **体检汇总 `health`**：配置了体检命令的功能跑与 `GET /api/checks` **同一份健康推导装配**（`derive_feature_healths`——git 基准 / 文件 mtime / 归属文档表逐项同款，两面不可能分叉），得四态计数 `pass` / `fail` / `stale` / `waived`（已豁免单列、不算通过——D33）+ 未配置体检命令的功能数 `no_check`（有命令没记录的按推导计 `stale`，与 checks 口径一致）+ 失败功能清单 `failed`（`{id, name}`，features.json 序）+ 全库最近通过 / 失败时刻 `last_pass_at` / `last_fail_at`（**功能级**运行记录的流内最后一条命中；豁免行无运行结论、条目级记录不属功能徽标语义——两者不入；无 → null）。
2. **陈旧文档盘点 `docs`**：①归属文档（文档库 `mounts` 含功能 id）mtime 距今 **> 30 天**（`DOC_STALE_DAYS`，D28 v1 定稿阈值；严格大于——恰 30 天不计，与 inbox 两条「超 N 天」同款口径；mtime 不可得不臆断）→ `kind:"stale"` 条目（`path` / `days` / `features`；跨功能按路径去重，mtime 取最新 = 文件最后改动时刻，按路径字典序）；②任务引用的文档失联 → **收件箱 docref 规则同一次推导取件**（「失联判定 docref 规则同源」）→ `kind:"missing"` 条目（id / title / suggest / evidence 原样，`path`/`days` 为 null）。失联件无「成问题」时刻 → 只入 `count` 不入 `recent7`。
3. **坑复核提醒 `pits`**：收件箱 **pitverify 规则**（未修坑 > 14 天未记验证，`PIT_VERIFY_STALE_DAYS`）同一次推导取件——`items` = 候选原样（`id` / `type` / `title` / `suggest` / `evidence` / `project` / `adopt`）+ `days`（同一次推导的 age 天数，不另起时刻判定）。
4. **任务停滞清单 `tasks`**：收件箱 **taskstall 规则**（可派发 / 设计中 / 实现中 / 验证中超 7 天无事件，`TASK_STALL_DAYS`）同一次推导取件，字段同上。

- **同源保证（D28「周报是同源聚合面不是新规则」）**：②③④的判定全部来自 `provider_for().collect` 的**同一次调用**，输入装配（features / tasks / pits / events / sources / 扫描文件集）与 `GET /api/inbox` 共用同一函数（`assemble_inbox`）——引擎内不存在第二份判定；契约断言 = 周报三件 id 集合与收件箱同规则候选**逐 id 一致**。
- **`recent7`（D28「周的呈现 = 最近 7 天新增 / 现存全部」两层）**：三个问题件各带 `count`（现存全部——不按周截断，巡视是时点快照不是过滤窗口）与 `recent7`（问题 onset 落在最近 7 天内 = 阈值天数 < age ≤ 阈值 + 7 天，`report::within_recent7` 纯窗口计算）；体检汇总是时点态计数，不设周层。
- **忽略记录不进周报过滤**：收件箱「忽略」是对单条候选**建议**的不再提示；周报是现存问题的时点快照——被忽略的 pitverify / taskstall / docref 仍如实点名（契约断言两边分叉，口径固定）。
- **确定性**：响应**不含墙钟字段**（盘点时刻由界面本地时钟显示，不设 `generated_at`）——同参数两次调用**逐字节一致**。
- 只读 / 未初始化项目 → 四件全零 200（不扫描、零写入、不建骨架）；空项目（已初始化零素材）同样全零。

响应 200（字段序固定）：

```json
{ "project": "<项目绝对路径>",
  "health": { "pass": 1, "fail": 1, "stale": 1, "waived": 0, "no_check": 1,
              "failed": [ { "id": "F2", "name": "打包" } ],
              "last_pass_at": "2099-01-01T00:00:00Z", "last_fail_at": "2099-01-02T00:00:00Z" },
  "docs": { "count": 3, "recent7": 2, "items": [
      { "kind": "stale", "project": "…", "id": "stale:docs/stale.md", "path": "docs/stale.md",
        "days": 31, "features": ["F1"], "title": "文档「docs/stale.md」已 31 天没有改动",
        "suggest": "打开看看：内容可能已经跟不上代码，过时就更新到当前状态。",
        "evidence": ["归属功能：巡检（F1）"] },
      { "kind": "missing", "project": "…", "id": "docref:t2", "path": null, "days": null,
        "features": [], "title": "任务「台账补录」引用的文档有 1 篇已找不到",
        "suggest": "…", "evidence": ["docs/gone.md（文件已不存在）", "…"] } ] },
  "pits": { "count": 1, "recent7": 1, "items": [
      { "id": "pitverify:p1", "type": "pitverify", "project": "…", "title": "坑「…」未修，已 15 天没有记过验证",
        "suggest": "…", "evidence": [ "…" ],
        "adopt": { "endpoint": "/api/pit/update", "body": { "id": "p1", "verify": 1 } }, "days": 15 } ] },
  "tasks": { "count": 1, "recent7": 1, "items": [
      { "id": "taskstall:t1", "type": "taskstall", "project": "…", "title": "…", "suggest": "…",
        "evidence": [ "…" ], "adopt": null, "days": 7 } ] } }
```

- `items` 排序确定：`docs.stale` 按路径字典序在前、`missing` 按任务序殿后；`pits` / `tasks` 按规则候选生成序（与 `/api/inbox` 同序）。
- 错误：`bad_param`（缺 project）；`project_not_open`；`protocol_error`（features / tasks / pits / events / checks 等协议文件损坏——引擎管理的协议数据显式暴露）。POST 同路径 → 405。

### 改动影响（M2 第 9 轮，D14 实装；方向反转 D34，2026-11-21 拍板）——POST /api/diff/affected

**只读零写入端点**（不进写白名单闸门——全程只读 git 与只读扫描，无任何落盘路径）。
同事场景「你改了什么 → 我的模块受什么影响」：改动集（提交范围或工作区改动）→ 沿 import/mod
边**入边闭包** BFS 的受影响文件/功能与层数——**改动文件点亮直接或间接 import 它的文件**
（谁依赖我谁受影响），层数 = 最短引用链长（1 = 直接引用方）。BFS 与画布亮灯波及**共用同一份图
同一套算法**——图 = 会话当前扫描（`ensure_scan`，与 graph 端点同源）；算法 =
`archmap_core::diff::affected_closure`，逐条对齐 `ui/src/canvas/scene.ts` 的
`downstreamHops`（跳数从 1 起、起点自身与已在起点的目标不计、先到先定、成环安全；只取
import/mod 且两端都是仓内文件的边）。多源头时层数按 BFS 先到先定取最小（改动集按字典序
入队，结果确定）。**方向语义（D34 反转定稿）**：改动文件引用的依赖**不亮**——「改 engine →
引用 engine 的 main 受影响」；M2-R9 初版沿出边（点亮它引用的文件）与直觉相反，
round-m2-6 §八-5 观察在案，2026-11-21 用户拍板反转，ui 亮灯 / 本端点 / skill `where_is`
三处消费方一并反转并互核（contract/e2e 的 python 镜像同语义）。

**边界（D14 + D34 定稿，界面文案同口径）**：①只标受影响面——改动文件引用的依赖不亮；
②跨仓不做（单项目端点，改动集与图都取自同一仓）；③HTTP 契约边等动态调用边不在静态
import/mod 图内，推导不到；④不做后台自动 diff——只在本端点被显式调用时计算一次，引擎没有
任何后台轮询/监听路径。

请求 `{"project", "mode"?, "from"?, "to"?}`：

- `mode` 缺省 `"worktree"`（分析工作区改动：`git status --porcelain`，含暂存/未暂存/未跟踪
  `??`/改名行 from+to）；`"commits"` = 提交范围（`git diff --name-only <from> <to>`）。
  两种模式的改动集都**不含 `.archmap/`**（引擎数据目录——扫描默认剪枝同口径：相机写回的
  layout.json 等协议文件改动不是代码改动，且它们永不入图，收进集里只会制造永久 offgraph
  与无谓重扫）。
- `mode:"commits"` 时 `from`/`to` 必给；引用名过形态闸门（`valid_ref`：非空、≤256 字符、
  不以 `-` 开头——防 `--output=<file>` 之类的 git 选项把只读调用变成写文件，不含空白/控制
  字符）；范围无效（坏引用等）→ `bad_param`。
- 只读项目（未初始化）→ `403 diff_readonly`、零写入、不建骨架（checks_run 同款先例：本
  功能的价值在功能层联动，界面入口只在已初始化项目的画布提供）；非 git 仓 / 无提交 →
  `400 diff_no_git`（显式报错而非假装空集；「无改动」专指有仓无改动，返回空集 200）。
- 未入图的改动文件（untracked 新文件常态）且 `mode:"worktree"`：先走**既有增量扫描**
  （`do_scan`，只写引擎自己的缓存目录，响应 `rescan:true`）把新文件带进图再 BFS——点亮用
  的图就是 UI 渲染的那份；重扫后仍不在图内的（被剪枝/exclude）如实进 `changed_offgraph`。
  `mode:"commits"` 不触发重扫（历史范围里的文件可能早已删除），图外条目同样进
  `changed_offgraph`。

响应 200：

```json
{ "project": "<项目绝对路径>", "mode": "worktree", "range": null,
  "changed": ["src/core/engine.ts"],
  "changed_offgraph": [],
  "rescan": false,
  "head": "<40位hash>",
  "affected": [ { "path": "src/app/main.ts", "hop": 1 } ],
  "features": [ { "id": "F1", "name": "内核引擎", "hop": 0 } ] }
```

- `changed` = 改动文件集合（仓内相对路径，字典序；改动集本体是 BFS 起点，不在 `affected`
  内）。`affected` = 受影响文件（直接或间接引用改动文件者）与层数（1 = 直接引用方；按层数
  升序、同层按路径字典序——D34 切片按本契约正文对齐实现：R9 初版实际按路径字典序返回，
  旧夹具两序恰好重合未暴露，方向反转切片修复）。`features` = 受影响功能（features.json
  挂载文件命中改动集（0 层）或 `affected`（其层数），取该功能最小层数；按层数升序、同层按
  id 字典序。改名 pending 不参与本口径——待确认改名走重锚流程）。`changed` 与 `affected`
  都为空 = 无改动或改动无引用方，**不是错误**。

错误：`bad_json`；`bad_param`（缺 project / mode 非法 / commits 缺 from·to / 引用形态非法 /
范围无效）；`project_not_open`；`diff_readonly`（403，只读项目拒绝，零写入不建骨架）；
`diff_no_git`（400，非 git 仓或无提交）。**从不写仓、从不写引擎缓存以外的任何位置。**

### 功能归属与按人过滤（M2 第 10 轮，D15 实装）——features.json 可选 `owner` 字段

设计定稿见 PLAN §11.1-D15。features.json 功能对象新增可选字段 `owner`（字符串，缺省 = 无主，
不落该键）。纯加字段纪律（D12-1「只允许加字段，不允许改名」），协议 `version` 保持 0 不跳号；
0.1.0 旧文件无此键零迁移可读，写回不添键。无独立 owners.json（备选 C 已否决：owner 是功能的
属性，拆文件制造两处事实源）。

- `POST /api/feature/create` 增可选 `owner`：trim，空白视为无主（不落盘该键），语义同 `note` 归一。
- `POST /api/feature/update` 增 `owner` 三态：缺省 = 不动；`null` 或空白字符串 = 清除（回无主，
  features.json 不落该键）；字符串 = 设置（trim）。「至少一个可更新字段」名单扩为
  `name/note/files/check/owner`。
- `GET /api/graph` 的 `features[]` 原样透出 `owner`（既有「features 原样返回」口径，无新端点、
  无过滤参数）；feature/delete 不变（整对象删除，owner 随之消失）；events kind 枚举不变
  （owner 写回走既有 `feature` 事件）。
- **按人过滤是前端纯视图**（不参与协议）：过滤只改画布/总览页的渲染（以「只保留该归属人功能」
  的图副本做场景推导），不删数据、不写盘、不调用任何过滤端点；清除过滤恢复全量。
- 错误码不变（`bad_param` 覆盖 owner 类型错误）。

### 验收条目与红灯豁免（M3 R1a，D32/D33 实装）——features.json 可选 `acceptance[]` + POST /api/checks/waive + 健康第四态

设计定稿见 PLAN §13.2（D32 需求即体检 = 验收 ID 化 / D33 红灯豁免 = 带签名留档）。
features.json 功能对象新增可选字段 `acceptance`（数组，缺省 = 无条目，0.2.0 旧文件零迁移
可读、不落该键），每条四字段：

| 字段 | 类型 | 语义 |
|---|---|---|
| `id` | string | 功能内唯一 `A<n>`：引擎生成单调递增、人可改、引擎只保证唯一（features[].id 同款惯例） |
| `text` | string | 验收条目断言正文（非空） |
| `source` | string | 指回需求原文位置 `<路径>#<锚点>`（需求文档 = specs md 或登记的原型文件；**原型锚点**（M3 R6c，D30-2）= 路径段为绑定目录内原型 html 的路径、锚点段为交互标识，如 `docs/proto/canvas-proto.html#拖拽建卡`——前端 spec 采纳对原型路径段**原样保留**（不改写为需求文档路径），占位 spec 路径照旧改写） |
| `check` | string（可选） | 条目级体检命令；缺省 = 人工验收条目（无自动化）；声明时过与 features[].check 同款命令安全校验 |
| `level` | string（可选，0.1.0 主菜A 增） | 验收两级制标签（需求正典 P7，2026-11-21 补拍板）：`scenario`（场景级——用户视角操作链路，e2e/真浏览器复跑，验收**主依据**）/ `unit`（单元级——代码测试命令，辅助）；缺省/无此键 = unit（旧数据零迁移，写回不落该键）；写端点非法值 → `bad_param`；**纯分类标签**——checks/run·waive 语义完全不变（level 不参与寻址与判定，命令照跑）；读侧容忍手编任意值；graph `features[].acceptance[].level` 与 `GET /api/generate/seed` 的 acceptance 段透传（加字段不改名，seed 缺省解析 unit 显形） |

**与功能级 check 的关系（D32 条款定稿）**：功能级 `check` 保留现语义不动——健康推导与
巡检只看它；验收条目 `check` **只在显式点名时运行**（checks/run `acceptance` 参数），
**不进健康三态推导**（徽标语义保持单一）；验收完成度是独立视图（spec 阅读页验收矩阵，
R4 落五列：通过/失败/还没跑/人工验收/已豁免）。

**source 写端点格式校验（D32 修订条款，仅在写端点）**：非空、恰含一个 `#`、分隔符前后
两段各自非空，任一违反 → `bad_param`；**不校验磁盘存在**——引用可先于目标文件建立，
失联在呈现面如实标注。读侧容忍手编值（人手直编绕过端点不受限）；结构完整性（条目 id
非空且功能内唯一）在读取时校验——条目 id 是 checks/run·waive 点名寻址的机制，歧义即
`protocol_error`。

**checks.jsonl 增字段（加字段不改名）**：运行记录增 `kind`（缺省 `"run"`，0.2.0 旧记录
无此键零迁移 = run）与 `acceptance`（条目级运行落条目 id，功能级运行无此键）。
**豁免记录**（D33，与运行记录同源同文件、只追加纪律不变、不进写前快照）一行形态：

```json
{ "at": "…", "feature": "F1", "kind": "waiver", "acceptance": null|"A<n>",
  "waiver": { "reason": "为什么放行", "by": "谁签字" }, "ref": "<被豁免那条红灯记录的 at>" }
```

`reason`/`by`/`ref` 必填非空（`by` 端点缺省或空白 → 引擎落档「用户」，引擎不认证、如实
记录）；未知 kind 读取显式 `protocol_error`（绝不静默跳过）。独立 waivers.json 已否决
（两处事实源，D33 备选 B）；豁免写 features.json 布尔字段已否决（豁免是历史事件不是
配置态，备选 A）。

**健康第四态 `waived`（「已豁免」，D33 判定表，按序先命中先定）**：

| 最近一条记录 | 判定 |
|---|---|
| 豁免记录 | 无新改动 = `waived`；有新改动 = `stale`（待复检） |
| 运行记录 | 原三态不变（`fail` / `pass` / `stale`） |
| 无记录 | `stale`（还没体检） |

豁免分支的改动判据 = §11.9 三判据**①③**（① git 改动集∩挂载文件且 mtime 晚于基准，
无 git 基准纯 mtime 退回；③ 归属文档 mtime）——基准 = 被豁免那条**红灯**记录（`ref`
指向：base 时刻 = ref.at、git 基准 = ref.commit；查无此记录退回豁免记录时刻、git 基准
None，确定性不猜测）；豁免分支**无判据②**（豁免记录无 files 快照）。豁免绑定当时那条
红灯：其后挂载文件/归属文档出现新改动 → 正常推导接管回待复检（**不复绿**——绿灯语义
只属于真实通过）；复检又红灯 → 回 `fail`（需重新签字）；复检通过 → 归绿。连续 waive
拒绝（不跳过豁免往前找旧红灯）。`waived` 视觉独立档位、非绿非红。

#### GET /api/checks?project=（M3 R1a 增补）

- `checks[]` 尾部记录含豁免记录（`kind:"waiver"` 行原样）；`total` 含全部记录。
- `features[].state` 取值域扩为 `pass | stale | fail | waived`；已豁免态 `last_ok` =
  `null`（豁免记录无运行结论）、`last_at` = 豁免记录时刻、`changed` = 自被豁免红灯以来
  的改动清单（判据①③）；已豁免态增 `waiver` 对象（其余态无该键）：
  `{"at","by","reason","acceptance"}`（读最近生效豁免记录）。

#### POST /api/checks/run（M3 R1a 增补 `acceptance` 参数）

请求 `{"project","feature"?,"acceptance"?,"timeout_secs"?}` 增补：

- `acceptance` 点名验收条目，**须与 `feature` 同给**（条目 id 功能内唯一，单给 →
  `bad_param`）；跑该条目的 `check` 命令（人工验收条目无命令 → `bad_param`，零运行零
  写入）；点名条目在该功能上不存在 → `acceptance_not_found`（404）。
- 条目级记录：`acceptance` 字段落条目 id、`cmd` = 条目命令、`files` = 所属功能挂载快照、
  `changed` 相对**该条目**上一次通过记录（条目级与功能级记录互不混流）；check 事件
  `refs.acceptance` 落条目 id，sum 白话标注 `验收 A<n>·<功能名>`。
- 功能级 run-all 不跑条目（条目 `check` 只在显式点名时运行）；条目命令同样过运行前
  安全校验（手编绕过声明校验的，闸门照拦）。

#### POST /api/checks/waive

显式写（受写白名单约束，M3 R1a，D33）。请求 `{"project","feature","acceptance"?,"reason","by"?}`：

- `feature` 必填；`reason` 必填非空（为什么放行）；`by` 可选（界面输入的操作者标识，
  缺省或空白 → 引擎落档「用户」）；`acceptance` 可选（点名条目级豁免）。
- 前置校验 = 对被点名对象（功能级子流 / 条目级子流）跑**同一健康判定表**（不另行翻找
  记录）：当前态 `fail` → 允许豁免；当前态 `waived` → `bad_param`（已有生效豁免）；`pass`
  / `stale` / 无记录 → `bad_param`（无生效红灯可豁免）；`acceptance` 点名的条目不存在 →
  `acceptance_not_found`；功能不存在 → `feature_not_found`；只读项目 → `403
  check_readonly`（与 checks/run 同款：记录落盘是体检域的产物，不建骨架、先于功能查找）。
- 全部校验通过后（写锁内）：checks.jsonl 追加一条豁免记录（`ref` = 被豁免红灯记录的
  at；只追加文件不进写前快照）+ `waive` 事件一条（sum 白话
  `『<功能名>』体检红灯已签字放行`，refs：`feature`/`by`/`ref`，条目级另有 `acceptance`，
  actor = 请求体 `actor`、缺省「你」——0.1.1 铺垫，见 §3「事件署名 `actor`」）。校验失败零写入零入史。

响应 200：`{"ok":true,"waiver":{"at","feature","kind":"waiver","acceptance","waiver":{"reason","by"},"ref"}}`（落盘记录回显）。

错误：`bad_json`；`bad_param`（缺 project·feature / reason 缺失或空白 / by 超长）；
`project_not_open`；`write_forbidden`；`check_readonly`（403，只读项目拒绝，不建骨架）；
`feature_not_found`；`acceptance_not_found`（404）；`protocol_error`。

events kind 枚举增补 `waive`（第 13 个；只加不改）。错误码表增补 `acceptance_not_found`。

### 任务库 `covers` 字段（M3 R1a，D32 实装）

tasks/*.md frontmatter 增可选 `covers:` 列表，成员格式 `<功能id>:<验收条目id>`（如
`F1:A2`）= 该任务交付声称覆盖这些验收条目。缺省 = 未声明（不落该键，0.2.0 旧任务文件
零迁移可读）；`covers: null`/空数组读侧归一未声明。写端点校验（task create·update）：
成员非空、恰含一个 `:`、两段各自非空，且引用存在——功能 id 在 features.json 上存在、
该功能上存在该验收条目 id，任一不满足 → `bad_param`（采纳链路由前端保证先写验收条目
再写任务）；人手直编绕过端点不受限——读侧容忍失联引用、GET /api/tasks 原样返回
（「条目已不存在」的标注在呈现面做）。update 三态：缺省不动（现有值含失联引用也原样
保留，校验只针对请求给出的成员）/ `null` 或空数组清除 / 数组设置。submit_result 证据
声明集只认现存条目（R3a 落）。

### 需求库（M3 R1b，D22 实装）——`.archmap/specs/*.md` 读写

需求文档是协议一等对象：md + YAML frontmatter（与 tasks/pits/memory 同款纪律），页面只是
视图。已知字段（写侧白名单顺序）：`id / title / type / status / mounts`，frontmatter 之后
为自由 markdown 正文（需求陈述；`body` 是正文归属——不是 frontmatter 键，与 tasks/pits
同款）。`type`（需求种类）与 `status` 为自由文本（D22 只定字段名未定枚举；写端点不做取值
白名单，读取容忍手编任意值，缺字段按空串兜底）。`mounts` 挂功能，同 pit 口径三前缀形态
（`dir:` / `file:` / 可选 `feature:`；写端点校验与坑库同一套，读取容忍裸功能 id 原样返回）。
- **目录 `.archmap/specs/` 不进 init 骨架**（0.2.1 新目录，骨架 created 清单与 0.2.0 逐
  字节一致）；首个 spec/create 惰性创建目录（inbox.json / memory.json 惰性创建同款先例）。
  读取端目录缺失（0.2.0 旧项目 / 首个 create 前）→ 空表。
- id 引擎编 `s<n>`：现有 `s<数字>` 形态 id 的最大 n + 1（无则 s1；与 task/pit 同口径）。
  `safe_id` 文件名防御同 task/pit。
- 读取容忍纪律同任务库：未知字段、行尾注释、整行注释与正文逐字节保留（update 只改已知
  字段行）；新建走确定性 compose（同一份需求恒产出同样的字节）。单文件损坏（非 UTF-8 /
  frontmatter 未闭合）→ `protocol_error`（引擎管理的协议库损坏必须显式暴露）。
- 事件：create / update / delete 各追加一条 `spec` 事件（**第 14 个 kind，只加不改**；
  `refs.spec` = 需求 id）。specs 是引擎管理的协议文件，**有历史**（update·delete 走写前
  快照，D17；新建文件不快照）——阅读页「历史」入口按 §11.10 文档口径如实可用。
- 绑定目录里的需求类 md（人手写的）维持 docsindex 只读索引呈现，不参与验收条目/covers
  协议（引擎不能写绑定目录，§4.9）；文档库页如实标注两类来源（「工作台档案里的需求」/
  「仅收录索引」——界面词白话定稿见 PLAN §13.2 定稿表 #11/#12），不混同（D22-3 / §13.6-24）。

#### GET /api/specs?project=&type=&feature=

需求库列表（只读）。`type` 精确过滤（自由文本，无白名单）；`feature` 按挂载过滤（mounts
含 `feature:<id>` 或裸 id 命中）。项目须先 open；只读 / 未初始化 / 目录缺失 → 空表。
按文件名字典序；`id` 优先读 frontmatter（缺省用文件名 stem）。响应 200：

```json
{ "specs": [ { "id": "s1", "title": "需求进站自动化", "type": "需求", "status": "草稿",
               "mounts": ["feature:F2", "dir:ops"], "body": "…", "mtime": 1731600000 } ],
  "total": 1 }
```

`mtime`（M3 R2 加字段不改名）= 需求文件修改时刻（Unix 秒；读侧 stat 现取，compose/update
不写协议文件、字节零变化）——文档库「需求」类型行排序与阅读页修改时刻用。

**从不写仓。** 错误：`bad_param`（缺 project）；`project_not_open`；`protocol_error`
（任一 `*.md` frontmatter 损坏）。

#### POST /api/spec/create

请求 `{"project","title","type"?,"status"?,"mounts"?,"body"?}`。新建需求写
`.archmap/specs/<id>.md` 并追加 `spec` 事件。

- `project` 须先 open；受写白名单约束（名单外 403 `write_forbidden` 零写入）；尚无
  `.archmap/` 时按写仓纪律惰性建骨架（exclude 取会话值），并惰性创建 specs 目录。
- `title`：trim 后必填非空；`type`/`status` 自由文本（trim，空白视为空串）；`mounts` 走
  坑库同款三前缀形态校验；`body` 上限 256 KiB（防误传整仓文本撑爆协议文件）。校验全部
  通过才写盘（失败零写入零入史）；新建文件不进写前快照（D17：无内容可保）。
- 响应 200：`{"id":"s1","initialized":<本次是否顺带建了骨架>}`。

错误：`bad_json`；`bad_param`；`project_not_open`；`write_forbidden`；`protocol_error`；`internal`。

#### POST /api/spec/update

请求 `{"project","id",<至少一个可更新字段>}`（字段集同 create；`id` 是身份不改；`body`
给字符串才替换正文）。给出的字段覆盖、缺省字段不动；手编文件的未知字段/注释/正文逐字节
保留。按 id 找文件：先 `<id>.md` 正名，再扫全目录匹配 frontmatter 的 `id`（同 task/pit
口径）。项目未初始化 ⇒ 需求必然不存在 ⇒ 404 `spec_not_found` 且**不建骨架**。写前快照
（D17，specs 有历史）+ `spec` 事件。响应 200：`{"ok":true}`。

错误：`bad_json`；`bad_param`（缺 project/id、无任何可更新字段、字段校验不符）；
`project_not_open`；`write_forbidden`；`spec_not_found`；`protocol_error`；`internal`。

#### POST /api/spec/delete

请求 `{"project","id"}`。删除对应文件（删除前写前快照全文——回收站恢复依据）并追加
`spec` 事件；复删同一 id → 404 `spec_not_found`（项目未初始化同 update 不建骨架）。
响应 200：`{"ok":true}`。

错误：`bad_json`；`bad_param`；`project_not_open`；`write_forbidden`；`spec_not_found`；
`protocol_error`；`internal`。

错误码表增补 `spec_not_found`。

### Aegis 导出（M3 R6d，D30-3 实装）—— GET /api/export/aegis

Aegis 兼容**只读单向导出**（D30-3 拍板：导出先行，不读 Aegis 文件、不引 Aegis 代码依赖——
Aegis 是外部 MIT 方法包，本端点只做概念对齐与导出约定；Aegis 概念语义对照与消费方式见
`docs/aegis-mapping.md`）。装配实现只有一份（`archmapd::export::assemble_aegis_export`，
cargo 单测与端点同源）。导出是现算映射，无落盘快照（D23「现算派生视图」同款纪律）；
响应无时间戳等易变字段——同输入两次调用**逐字节一致**（确定性由输入序保证：features.json
数组序 + specs/tasks 目录字典序）。

请求 `GET /api/export/aegis?project=<项目绝对路径>`。

响应 200：

```json
{
  "project": "<归一化项目绝对路径>",
  "owners":     [{ "feature": "F1", "owner": "阿鲸" }],
  "contracts":  [{ "feature": "F1", "id": "A1", "text": "…", "check": "…?" }],
  "boundaries": [{ "feature": "F1", "files": ["lib/a.ts"] },
                 { "spec": "s1", "mounts": ["feature:F1", "file:lib/a.ts"] },
                 { "task": "t1", "planned": ["F1"] }]
}
```

三段映射（D30-3 定稿口径，逐值透传不解释不改写）：

- **owners**：**有主功能**各一条 `{ feature, owner }`，owner 取 `features[].owner` 原文
  （写端点已 trim）。owner 是协议可选字段（无主功能不落该键），无主功能**不进 owners 段**
  （消费方不必处理 null）。序 = features.json 数组序。
- **contracts**：验收条目各一条 `{ feature, id, text, check? }`——`id`/`text`/`check` 是
  D30-3 定稿三字段（来自 `features[].acceptance[]`），外加 `feature` 归属键（条目是功能的
  属性，条目 id 只保证功能内唯一，脱离功能无法定位）。条目无 check（人工验收条目）**不落
  check 键**（与协议 `skip_serializing_if` 同款「只在特定态出现」纪律）。`source` 是
  archmap 内部字段，不在 D30-3 定稿清单，不导出。序 = features.json 序 × acceptance[] 数组序。
- **boundaries**：挂载范围三来源段，条目形状按键自描述（不另设 kind 字段），序 =
  features 段 → specs 段 → tasks 段：
  - features 段：每功能一条 `{ feature, files }`——`features[].files` 原样（空文件集也是
    边界声明「该功能声明零文件」，如实映射不裁剪）；
  - specs 段：每条需求一条 `{ spec, mounts }`——挂载键**原样透传**（`feature:`/`file:`/
    `dir:` 前缀与手编值引擎不解释——D22「读取容忍」口径，导出是映射不是改写；无挂载需求
    如实空数组）；
  - tasks 段：每条任务一条 `{ task, planned }`——planned 功能 id 原样（引用存在性不校验，
    失联引用如实导出——covers/planned 读侧容忍的既有口径）。

错误：`bad_param`（缺 project）；`project_not_open`；`protocol_error`（协议文件损坏）；
`internal`。其他方法 → 405 `method_not_allowed`。**全程零写入**：只读项目（未初始化，
无 `.archmap/`）返回 200 三空段（同 GET /api/checks 只读分支先例——不因无档案而失败，
也绝不因导出而建骨架）；已初始化项目导出前后目标仓字节零变化。本端点零新增错误码
（错误面全部复用既有码表），方法表增 `GET /api/export/aegis` 一行。

### POST /api/dev/tool（第 5 轮 S1；**M1 实验性**——webmcp 最小控制通道，工具面只增不改）

单端点分发工具族，供 AI（webmcp）测试与操控本工具。请求 `{"name": "<工具名>", "args": {...}?}`（args 缺省 `{}`，必须是对象）。

- **内核执行的工具**：
  - `get_state`：当前图 meta + 计数，**不重复导出全图**（无 nodes/edges 数组）。响应 `{"project","mode","head","dirty","reanchor","reanchor_ratio","reanchor_mappings","features","files","dirs","modules","edges","camera","timings"}`——meta 字段与 graph 端点同源（惰性首扫 + K8 视图跟随，磁盘字节不动）；计数为 feature 层 + code 层按 key 去重后的各类节点数与边数（与 graph 响应一致口径）；`camera` 为 layout.json 持久相机（可为 null，与 GET /api/layout 同义）。`args.project` 缺省时：恰好一个已打开会话就用它；零个 → `project_not_open`；多个 → `bad_param` 要求指定。
  - `get_nodes`：`args {project?, kind?: "feature"|"file"|"dir"|"module", prefix?, limit?}` → `{"project","total","shown","nodes":[{"key","kind","label"}]}`。节点集合与顺序和 graph 一致（feature 层在前、code 层在后，按键去重）；`prefix` 按节点 key 的内容段（`kind:` 之后）前缀过滤（如 `src/` 命中 `file:src/…` 与 `dir:src`）；`limit` 缺省 200、上限 2000；`kind` 非法 → `bad_param`。
  - `create_feature` / `update_feature` / `delete_feature` / `reanchor_confirm`：`args` 即对应端点的请求体，**原样复用** `/api/feature/*` 与 `/api/reanchor/confirm` 的处理函数（同一套参数校验、写白名单 `ARCHMAP_WRITE_ALLOWLIST`、进程内写锁与事件追加）；响应体与错误也原样透传（写类工具照 §3 写仓纪律，走白名单与写锁）。
- **UI 态工具（内核不执行）**：`select` / `focus` / `toggle_layer` / `zoom` 由页桥直接驱动前端同一状态源；内核对这四个名字返回 400 `ui_tool`（工具名存在但不属内核执行域）。
- **错误**：未知工具名 → 404 `unknown_tool`；缺 `name` / `args` 非对象 → `bad_param`；工具级错误（`bad_param` / `project_not_open` / `write_forbidden` / `feature_not_found` / `protocol_error`…）按 §5 状态码与错误体原样返回。
- 传输层守卫照 §1 照旧生效（POST 须 `Content-Type: application/json`、跨源 `Origin` 白名单照常拦截），本端点无任何豁免。
- **页桥（前端约定，第 5 轮 S1）**：`window.__archmapDevBridge = { call(name, args?), getSnapshot() }`，shell 初始化后挂载，`createApp` 销毁时摘除。
  - `call`：UI 态工具本地执行——`select`（`args {project?, key}`，key 为完整节点 key `feature:F1` / `file:rel/path` / `dir:rel`；走与用户点击同一 `selectCard` 路径：选中 + 亮灯波及 + 详情抽屉；节点不在当前画布 → `{error:{code:"node_not_visible"}}`）、`focus`（`args {project?, key?}`：给 key 画布平移居中该节点（缩放不变，相机写回语义同「聚焦」按钮），不给 key 聚焦该项目帧）、`toggle_layer`（`args {layer?, on?}`：M1 只有 `code` 图层，与工具条开关同一实现，`on` 缺省取反）、`zoom`（`args {z? | factor? | to?: "fit"|"overview"}`：`z` 绝对缩放（钳制 0.25-2；S2 放宽下限让 LOD 色块档 z<30% 可达）、`factor` 相对、`to` 同工具条按钮——与缩放按钮同一入口，含相机写回语义）。其余名字 POST `/api/dev/tool`；`args.project` 缺省且恰好一个激活项目时由页桥注入（AI 看到和操作的就是用户看到的）。`get_state` 的响应由页桥合并 `ui` 字段（`{selected, camera, zoom, zoom_pct, zoom_level, mode, code_layer, active}`）——内核不知道 UI 态，选中态/实时缩放以页桥为准。`call` 永不 reject：失败一律以 `{"error":{"code","message"}}` resolve（内核契约错误透传 code）。
  - `getSnapshot()`：本地 UI 状态快照，不碰内核：`{ready, transport, mode, code_layer, camera, zoom, zoom_pct, zoom_level, active, projects:[{id,name,mode,active}], selected}`（selected 为 `{project, key, kind, id}` 或 null）。
  - mock 传输（`?mock=1`）未实现 `/api/dev/tool`：UI 态工具与 `getSnapshot` 可用，内核工具返回 `{error:{code:"not_found"}}`。

### 使用说明安装（0.2.0 P9 增补）——`GET /api/skill/status` 与 `POST /api/skill/install`

skill 面板（需求 F11）的内核侧：把仓库 `skill/` 目录三件自有文件（`SKILL.md` / `spyhop.py` / `README.md`）在编译期嵌入内核，安装=原样拷贝到用户主目录下各家工具的技能目录。**不带 project 参数**（全局面，与 `health` 同类）。

- **`GET /api/skill/status`**（只读零写入）→ `{"ok":true,"fingerprint":"<16位hex>","files":["SKILL.md","spyhop.py","README.md"],"targets":[…固定顺序四条…]}`
  - 条目形状：`{"id","tool_dir","parent","path","state","fingerprint"}`——`parent` 是工具目录绝对路径（`.claude`/`.zcode`/`.dsh`/`.agents`），`path` 是安装目录（`<parent>/skills/spyhop`）；`state` 取值：`no_parent`（工具目录不存在，指引态）/ `not_installed`（技能目录缺 SKILL.md）/ `installed`（已装且内容指纹与本体内嵌一致）/ `outdated`（已装但内容不一致——旧版或被改动）；`fingerprint` 是已装内容指纹（未装/指引态为 null）。
  - 「版本」= 内容指纹（FNV-1a-64，文件名+内容都参与），不引入版本号字段。
  - **内置包清单 `packages[]`**（2026-11-28 补加，只加键）：`[{id,name,origin,license,fingerprint,files}]`——首版恰一条自有的 `/spyhop`（`id`=`spyhop` = 安装目录名 = SKILL.md 头部 `name`；`name`=`/spyhop`；`origin`=`self`；`license`=`Apache-2.0`，与仓库 LICENSE 文件头一致，cargo 单测与契约各钉一条；`fingerprint`/`files` 与顶层同值）。**边界（拍板）**：首版不打包第三方包——要收第三方包须逐个核对过许可才入表，每条都必须带 `license`。旧界面不读该键零影响；旧内核不带该键时界面按顶层 `fingerprint`/`files` 兜底成一条（许可那一段不出）。
  - 目标条目补加 `existing`（整数，status 与 install 响应同形）：安装目录里已存在的同名文件数（安装会覆盖它们；目录不存在为 0；无关文件不计）。界面据此在「未装但位置上已有同名文件」时也先弹覆盖确认——写入前不静默盖掉任何东西。旧内核缺键按 0。
- **`POST /api/skill/install`** body `{"target":"claude|zcode|dsh|agents"}` → `{"ok":true,"target":{…刷新后条目…}}`。安装建 `<parent>/skills/spyhop/` 并原样落盘三件（覆盖幂等）；缺父目录不静默建工具目录。
  - 错误：缺/未知 `target` → 400 `bad_param`；工具目录不存在 → 404 `skill_parent_missing`（指引文案带父目录绝对路径）；IO 失败 → 500 `internal`。
- **写盘纪律（§3 增补）**：安装只写 `skill_home` 之下固定位置——`ARCHMAP_SKILL_HOME`（测试隔离，契约/e2e 一律注入临时目录）或缺省 `%USERPROFILE%`。目标是固定枚举、调用方不能指定任意路径，与项目写白名单 `ARCHMAP_WRITE_ALLOWLIST` **正交**（名单管项目仓写入；契约实测名单内核安装照常成功）。
- **内容新鲜度**：嵌入内容随内核二进制走——改仓库 `skill/` 须重建内核才会反映到安装内容（安装面不读仓库磁盘）。
- **标准位口径（兼容预研，2026-11-28 核实）**：第四目标 `agents` 落 `~/.agents/skills/spyhop/`（**复数** `.agents`）。依据两条：① Agent Skills 实现者指南（`agentskills.io/client-implementation/adding-skills-support`）把 `<project>/.agents/skills/` 与 `~/.agents/skills/` 列为跨工具互通位（原话 "The `.agents/skills/` paths have emerged as a widely-adopted convention for cross-client skill sharing"），并写明规范本身不强制目录位置、只定义目录里放什么；② OpenSpec #689 的标题写的是单数 `.agent/skills`，该提案 2026-08-03 结案时落地为复数（PR #1303，`.agents/skills/openspec-*`；讨论里点名 "the widely supported one is `.agents/skills`, not `.agent/skills`"）。`.agent` 单数位不单列目标（预研报告第四块 a 节沿用了那条 issue 标题的单数写法）。其余三目标（`.claude` / `.zcode` / `.dsh`）是各家工具自己的位置，照旧兼容。
- **包格式对齐**：装出的目录 = `spyhop/SKILL.md`（头部 `name: spyhop` 与 `description` 两项必备，`name` 等于所在目录名）+ 同目录的脚本与说明文件，符合 Agent Skills 规范「目录 + SKILL.md」的最小形态（规范允许 SKILL.md 之外放任意文件；`scripts/` 子目录只是推荐不是必需，`spyhop.py` 留在根目录不动——挪目录等于改既有安装布局与三处逐字断言）。

## 5. 错误码表

| code | HTTP | 语义 |
|---|---|---|
| bad_request | 400 | HTTP 报文不合法（请求行/头/Content-Length/Transfer-Encoding），回应后断开连接 |
| bad_json | 400 | body 缺失或不是合法 JSON |
| bad_param | 400 | 参数缺失或非法 |
| forbidden | 403 | 传输层守卫拦截（外来 Host、浏览器跨源写请求） |
| write_forbidden | 403 | 显式写操作的目标项目不在 `ARCHMAP_WRITE_ALLOWLIST` 白名单内（K6 起），零写入 |
| not_found | 404 | 未知路径 |
| method_not_allowed | 405 | 方法与路径不匹配 |
| path_not_found | 404 | 项目路径不存在 |
| project_not_open | 404 | 项目未注册会话 |
| already_initialized | 409 | 项目已有 `.archmap/`，拒绝覆盖 |
| feature_not_found | 404 | 功能 id 不存在（K6 起） |
| workspace_not_found | 404 | 工作区名不存在（workspace/load / workspace/delete，第 5 轮 S5 起） |
| task_not_found | 404 | 任务 id 不存在（task/update / task/delete，M2 第 2 轮起；项目未初始化时同报且不建骨架） |
| pit_not_found | 404 | 坑 id 不存在（pit/update / pit/delete，M2 第 3 轮起；项目未初始化时同报且不建骨架） |
| memory_not_found | 404 | 记忆 id 不存在（memory/update / memory/delete 任一 scope，M2 第 3 轮起；项目层项目未初始化时同报且不建骨架；个人层目录不存在或 id 找不到同报） |
| docs_unbound | 404 | 项目显式未绑定文档库目录（doc 读单篇，M2 第 2 轮起） |
| check_readonly | 403 | 只读项目拒绝体检域写操作（checks/run / checks/waive，M2 第 5 轮起 / M3 R1a 起；含未初始化项目，不建骨架、零写入） |
| acceptance_not_found | 404 | 点名的验收条目在该功能上不存在（checks/run / checks/waive 的 `acceptance` 参数，M3 R1a 起） |
| spec_not_found | 404 | 需求 id 不存在（spec/update / spec/delete，M3 R1b 起；项目未初始化时同报且不建骨架） |
| task_state_conflict | 409 | 任务状态前置不满足（task/claim：tri≠可派发 或已有经办人；task/submit：stage≠实现中 或 claimant 与 agent 不一致，M3 R3a 起）。**逐码绑定**：waive 前置不满足≠此码——waive 判定的是体检健康态不是任务态，按 D33 判定表落 `bad_param`/`acceptance_not_found` |
| diff_readonly | 403 | 只读项目拒绝改动影响分析（diff/affected，M2 第 9 轮起；含未初始化项目，不建骨架、零写入） |
| diff_no_git | 400 | 项目不是 git 仓或还没有提交，改动影响分析无法计算（diff/affected，M2 第 9 轮起） |
| history_not_found | 404 | 历史批次不存在或路径不在该批次内（history/item / history/restore，M2 第 5 轮·后半起；只读/未初始化项目无历史可恢复同报，零写入、不建骨架） |
| unknown_tool | 404 | /api/dev/tool 的未知工具名（第 5 轮 S1 起） |
| skill_parent_missing | 404 | skill 安装目标工具目录不存在（skill/install，0.2.0 P9 起）——不静默建工具目录，message 带父目录绝对路径指引 |
| ui_tool | 400 | /api/dev/tool 收到 UI 态工具（select/focus/toggle_layer/zoom）——须由页桥执行（第 5 轮 S1 起） |
| payload_too_large | 413 | body 超过 16 MiB，回应后断开连接 |
| unsupported_media_type | 415 | 写请求不是 `application/json` |
| protocol_error | 422 | 项目的协议文件损坏、不合法或版本不受支持（message 指明文件与原因） |
| internal | 500 | 服务器内部错误（含协议文件读写 IO 失败） |

## 6. 实现状态（随切片更新）

- **P1**：dsh 插件 host 半（`apps/dsh-plugin`）就绪，把本契约带给 dsh web
  （2026-11-13 改名：插件包名与路由前缀见 PLAN §10「改名落实清单」——包名 `dsh-spyhop`、路由 `/dsh-spyhop/*`；代理目标的 health 校验值 `service:"archmap"` 是内核内部代号，不随界面改名）：
  - 前缀路由 `/dsh-spyhop/app`（静态 ui 产物；其下 `/dsh-spyhop/app/api/*` 与下一条等价）、`/dsh-spyhop/api/*`（代理到内核 `/api/*`）；
  - 浏览器请求的 `Host` 被改写为内核地址、`Cookie`/`Origin` 被剥除（内核守卫因此只看到代理），`Content-Type` 与 body 原样透传；响应状态 / 体 / `Content-Type` 原样回传；
  - 内核地址发现按 §2（`ARCHMAP_KERNEL_URL` → `$ARCHMAP_HOME/config.json` → 缺省 8791），结果缓存、首次使用校验 health（`service:"archmap"`）；`KernelDown` 时重读配置重试一次：GET 在任一阶段重试，POST 只在「连接被拒、请求未发出」时重试；重试后仍不通 → 502 `{"error":{"code":"kernel_down"|"kernel_mismatch","message"}}`（读超时 504 `kernel_timeout`，响应超 64 MiB 502 `kernel_response_too_large`）；
  - 鉴权门同 dsh-hippo 做法：有 connection 服务走官方 `admit`（401/403），缺席时 GET 放行、写请求要求同源；
  - 插件零 `@deepseek-ai/*` import、零运行时依赖，不注册 agent 工具 / 斜杠命令，任何情况下不 spawn 内核。

- **K2**：health、project/open（注册会话 + readonly 模式）、graph（demo fixture + 已注册项目的空壳结构）、错误路径、keep-alive、端口退让与配置写回、传输层守卫。
- **K3**：project/init（骨架 + 会话 exclude 落盘 + 失败回滚）、open 读 sources.json、graph feature 层（features.json）、events 读取、`protocol_error`。协议读写（features/layout/sources/events/md frontmatter）在 archmap-core `protocol` 模块。
- **F1**：内核增补——Origin 白名单 + CORS 预检（上文守卫规则）；ui 包（`archmap-ui`）就绪：transport 三模式、应用壳（工具条/页面 rail/抽屉/状态条）、mock 数据、vite 静态产物与 esbuild `client.js` 双构建。
- **F2**：`GET /api/layout`、`POST /api/layout/save`（按 key 合并 + 相机 + 惰性建骨架）提前于 K7 落地，供画布拖动写回；K7 余下的内核侧布局合并（配合 K8 改名映射）仍按计划。
- **K4**：JS/TS 扫描器（D4 主路线：tree-sitter 0.27 Rust bindings + tree-sitter-javascript 0.25 + tree-sitter-typescript 0.23.2，本机 MSVC 编译通过）。`POST /api/scan` 与 `graph` code 层实装；四方言（显式 `.mjs` / NodeNext `.js`→`.ts` / vite 无后缀 / 显式 `.ts`）统一映射解析，动态 `import()` 与 `require` 均建 import 边，`dsh.client.inject` 补 inject 边；双层剪枝（默认清单含 `.archmap/`）+ 按仓 exclude；粗粒度计时与 `stats` 计数。扫描态只驻会话内存；Rust 方言（K5）、磁盘缓存与增量（K8）未实装。
- **K5**：Rust 方言（tree-sitter-rust 0.24 + toml 1.x 只读清单发现）。Cargo 清单按目录逐个发现（不依赖 workspace 成员表，workspace 外独立 crate 同样建树），每个编译目标独立 mod 树（`#[path]`/目录属主/内联子目录按 Rust 参考规则）；`use` / `crate::` / `super::` / `self::` / 正文与宏 token 流里的限定路径建 import 边（目标到 mod 级，剥尾部项段）；`mod` 声明边携带 `cfg` 谓词原文；cfg 对 Windows 宿主求值（`#[cfg(not(windows))]` 的外部模块不入树）；本地 path 依赖 / 本包 lib 自引用落到对方 lib 树，其余 crate 名 → module 节点；`stats` 增补 Rust 细分计数（见 scan 端点）。扫描只读。
- **K6**：`feature/create` / `feature/update` / `feature/delete` 实装（见上文端点节）。写回走 K3 协议层（版本头 + 确定性字节），每次写回追加 feature 事件；只读会话惰性建骨架（与 layout/save 同款、共用进程内写锁）；id 编号 `F<n>` 取现有数字最大值 + 1。新增写白名单 `ARCHMAP_WRITE_ALLOWLIST` 与错误码 `write_forbidden`，作用于全部显式写操作（含 project/init 与 layout/save）。
- **K7**：内核侧布局覆盖层合并实装——`archmap-core::layout::merge_overlay` 纯函数（存活节点保坐标 / 新节点挂连接最多的已定位存活邻居旁 / 孤儿只报告不删除 / 被引用节点缺失的边忽略），HTTP 面是 `GET /api/layout?merge=1`（见上文端点节），从不触发扫描也从不写仓；相机按项目持久化于 layout.json、open 即恢复（写侧 F2 已落地）。防重叠下推与更精细版式仍归前端（`ui/src/canvas/layout.ts`，F2/F3 已有）；K8 重锚跟随将复用该纯函数。
- **F4**：框选建功能落地（前端消费 K6 三端点）：Shift+拖空白出橡皮筋（世界坐标选框，与空白平移不冲突），命中 = 有面积重叠的文件卡（跨项目拒绝并提示）；建功能/编辑（改名、增删文件）/删除抽屉全部走 `feature/create|update|delete`，写后重读该项目的 graph 与布局。语义缩放配套变更：文件级的未归属文件从目录聚合卡展开成逐文件卡（模块级仍聚合），见 `ui/src/canvas/scene.ts`。mock 传输实现同款三端点（id 编号按当前列表 max+1，与内核 `next_feature_id` 一致）。
- **F5**：布局写回与多项目——拖动写回在语义缩放三级全量复核（新增模块级目录卡 `dir:<顶层>` 写回与换层级恢复；多项目帧下写回只落目标项目）；重锚横幅 UI 与状态接线就绪（`ui/src/reanchor.ts` 消费 graph meta，确认走 `reanchor/confirm`，见 §3 前端约定），引擎侧失效检测与端点已由 K8 实装；多项目帧等宽（原型 :924）与帧头摘要对齐原型口径。
- **K8**：保鲜与增量实装——①扫描缓存（`ARCHMAP_CACHE_HOME` 缺省 `<用户主目录>/.archmap/cache/<项目路径哈希>/cache.json`；mtime/size/内容 hash/HEAD 四样增量态；incremental 逐文件比对、单文件增量不再等效 full；full 重新解析全部但仍刷新缓存）；②rename 跟随（HEAD 变化时区间级 `git diff --name-status -M --diff-filter=R`，取代逐提交叠加；失效 ≤30% graph features 与 `layout?merge=1` 内存视图跟随、磁盘字节不动；映射 pending 存引擎缓存、跨内核重启存续、二段改名链式改写）；③重锚确认（>30% 视图不跟随、graph meta 报 `reanchor=true + reanchor_ratio + reanchor_mappings`；`POST /api/reanchor/confirm` 实装=落盘唯一路径：features files[] 原地替换 + layout `file:` key 迁移坐标保留、幂等、reanchor 事件、pending 清除；受写白名单约束）。`open`/`graph` 的 `head` 由保鲜填充（open 读一次、扫描后刷新；非 git 仓 null），`dirty` 恒 false（工作区脏检测未实装）。open/scan/graph/layout 读取依旧零写仓；三真实仓验收口径不变（hippo/anyfind 零新增写入）。
- **P1**：见上（dsh 插件 host 半）。
- **K9**：计时与预算表落地 `docs/bench-001.md`（`tools/bench.py` 入库可复跑，release 口径，实测于 HEAD b6d6622 重建产物）：内核就绪中位 53.4ms（预算 ≤300ms）；三真实仓首扫 whale-scout 228.9 / hippo 400.1 / anyfind 157.6ms（hippo 预算 ≤5000ms，余量 12.5x）；单文件增量引擎侧中位 22.3ms（预算 ≤50ms，hippo 临时副本、逐轮 `cache.parsed==1`）；loopback keep-alive 中位 0.091ms（health，n=3000）/ 0.565ms（graph 小项目，n=1000）（预算 ≤5ms/请求）。**冷启动未达标**：独立版 exe 启动→画布可交互（`.am-root[data-ready=1]`）中位 3669ms（全新 WebView2 profile）/ 3616ms（共享 profile），超 <1000ms 预算 3.6x——CDP 端口就绪即 3.1-3.6s（瓶颈在壳侧 WebView2/Tauri 初始化，profile 冷热无差），内核拉起仅 ~53ms；分解与优化方向待 D2 正式 e2e 口径确认，原样记录不改口径。
- **S1（第 5 轮）**：webmcp 最小控制通道实装（上文 §dev 端点节，M1 实验性）——`POST /api/dev/tool` 单端点分发：`get_state`（图 meta + 计数，与 graph 同源：惰性首扫 + K8 视图跟随；不导出全图）/ `get_nodes`（类型/前缀过滤 + limit 上限）/ 写类工具（feature CRUD、reanchor_confirm）把 args 原样转交既有处理函数（同一套校验、写白名单、写锁与事件）；UI 态工具（select/focus/toggle_layer/zoom）内核回 400 `ui_tool`、由页桥驱动前端同一状态源；未知工具 404 `unknown_tool`；传输层守卫照 §1 无豁免。graph 的惰性首扫块提取为 `ensure_scan` 供两条路径共用。页桥 `window.__archmapDevBridge = { call, getSnapshot }` 挂载于 shell 初始化后（ui/src/devbridge.ts），get_state 的 `ui` 字段（选中态/实时缩放）由页桥合并。
- **S5（第 5 轮）**：工作区实装（上文 §workspace 端点节）——`.archmap/workspace/<name>.json` 协议读写（`archmap-core::protocol::workspace`，version 头 + 确定性字节 + name↔文件名一致校验）、四个端点（list 只读 / save·delete 显式写走写白名单与写锁并追加 `workspace` 事件 / load 只读幂等）；events kind 枚举增补 `workspace`；错误码增补 `workspace_not_found`。前端 rail 底部工作区选择器（保存当前现场/切换/删除，S4 dialog 命名，未保存改动确认后切换）见 §3 前端约定。
- **P2（第 6 轮）**：库绑定 `POST /api/source/bind` 实装（见上文端点节）——libs 同名覆盖写回 sources.json（BTreeMap 键序 + 2 空格缩进的确定性字节），exclude 原样保留；写白名单 / 进程内写锁 / 惰性建骨架 / `source` 事件与既有显式写端点同款；`libs.*` 与 `exclude` 的路径校验收敛为协议层单一函数 `validate_relative`（P2 起禁反斜杠——剪枝与 docs 扫描都按 `/` 段对齐，带 `\` 的条目永远匹配不上，属隐性配置错误改为显式 `bad_param`）。契约回归 18/18 端点全覆盖。前端类型化客户端补 `bindSource`（fetch / tauri 透传即真内核链路，mock 同语义路由）；来源编辑 UI（「来源条」）M2 随 docs 扫描入图一起做，当前无 UI 消费者。
- **M2 第 2 轮（任务库 + 文档库）**：协议扩版与端点实装（上文任务库/文档库端点节，D12-2/D12-3/D12-4）——①`archmap-core::protocol::tasks`：Task 读侧缺字段兜底（`tri` 缺=待分诊、`stage` 缺=未开工、`agent` 缺=待派发，0.1.0 旧文件零迁移可读）、写侧确定性 compose 与只改已知字段行的 apply_update（未知字段/注释/正文逐字节保留）、id 白名单与 `t<n>` 编号单调递增；`md` 模块补 `compose`/`set_body`/`format_scalar`/`format_item` 公开函数；②`archmap-core::protocol::docsindex`：绑定目录只读索引（缺字段按文件名/一级子目录推断、损坏跳过计数、`read_doc` 越界拒绝段对齐前缀）；③`archmapd` 六端点：GET /api/tasks（stage/tri 白名单过滤）、POST task/create·update·delete（写白名单、写锁、惰性建骨架、确定性字节、`task` 事件、校验失败零写入）、GET /api/docs、GET /api/doc（越界 `bad_param`、未绑定 `docs_unbound`、损坏 `protocol_error`）；events kind 枚举增补 `task`；错误码增补 `task_not_found` / `docs_unbound`。cargo 单测含 0.1.0 旧文件兼容与 round-trip 夹具；contract.py 新增 check_tasks_docs 断言组（端点全覆盖 + 非法 payload 零写入 + 写白名单外 403 + 只读会话不建骨架 + 真实仓 docs 只读零写入）。前端任务库页/文档库页见 PLAN §11.4 M2-R3/R4。
- **M2 第 3 轮（坑库）**：协议扩版与端点实装（上文坑库端点节，D12-2/D12-3）——①`archmap-core::protocol::pit`：Pit 读侧缺字段兜底（`state` 缺=未修、`life` 缺=试用、`verify` 缺=0，0.1.0 旧文件与骨架期手编文件零迁移可读；裸功能 id 挂载原样返回）、写侧确定性 compose 与只改已知字段行的 apply_update、`p<n>` 编号单调递增、`safe_id` 文件名防御；②`archmapd` 四端点：GET /api/pits（state 白名单过滤）、POST pit/create·update·delete（写白名单、进程内写锁、惰性建骨架、确定性字节、`pit` 事件、校验失败零写入；`mounts` 三前缀形态校验——`dir:<relpath>`/`file:<relpath>`/可选 `feature:<id>`，PLAN §11.8-3 默认拍板；`vcmd` 三态缺省不动/null 清除/字符串设置）；events kind 枚举增补 `pit`；错误码增补 `pit_not_found`。cargo 单测含确定性字节、0.1.0 兼容、round-trip 与错误路径夹具；contract.py 新增 check_pits 断言组（bad_param→project_not_open→写白名单 403→惰性骨架→确定性字节→事件追加全流程 + 非法 payload 零写入 + 只读会话不建骨架）。前端坑库页与画布联动见 PLAN §11.4 M2-R5。
- **M2 第 3 轮（记忆，同轮增补）**：两层记忆协议与端点实装（上文记忆端点节，D12-2/D12-3）——①`archmap-core::protocol::memory`：Memory 读侧缺字段兜底（`kind` 缺=项目策略、`life` 缺=试用、`auth` 缺=用户、`inj` 缺=按需、`verify`/`ver` 缺=0/1，0.1.0 旧文件零迁移可读；裸功能 id 挂载原样返回）、写侧确定性 compose 与只改已知字段行的 apply_update、`m<n>` 编号单调递增、`safe_id` 文件名防御、两层目录读写（项目层 `.archmap/memory/` 与个人层 `ARCHMAP_USER_MEMORY` 同一套函数）、`memory.json` 开关读写（缺失按缺省兜底）；②`archmapd` 五端点：GET /api/memory（两层列表 + prefs）、POST memory/create（仅项目知识层；个人层不支持新建）、memory/update（`scope` 寻址两层；内容字段改动 `ver`+1、遗忘=`life` 落已作废且引擎记 `was`、恢复=改回且引擎清 `was`）、memory/delete（两层；软删的反面 = 永久删除）、memory/prefs（`.archmap/memory.json` 开关读写、惰性建骨架）；events kind 枚举增补 `memory`；错误码增补 `memory_not_found`；`ARCHMAP_USER_MEMORY` 环境变量（个人记忆目录覆盖，测试隔离纪律）。cargo 单测含确定性字节、0.1.0 兼容、遗忘/回滚 round-trip、两层寻址与只读口径夹具；contract.py 新增 check_memory 断言组。前端记忆页与时间线页见 PLAN §11.4 M2-R6/R7。
- **M2 第 4 轮（收件箱）**：候选现算端点与忽略记录实装（上文收件箱端点节，D13）——①`archmap-core::protocol::inbox`：`.archmap/inbox.json` 忽略记录读写（缺失按空表兜底、损坏/版本不符拒读、确定性字节、同 id 幂等覆盖）；②`archmapd::inbox`：provider 接口 + 确定性规则实现（五类候选：聚簇/绑定失联/文档引用失联/坑验证提醒/任务停滞；阈值 3 文件 · 14 天 · 7 天在本轮定稿；LLM provider 留接口位不实装）；③`archmapd` 两端点：GET /api/inbox（候选+忽略+待分诊现算，只读项目空表 200 而非错误、聚簇按会话扫描缓存与画布同源）、POST /api/inbox/dismiss（写白名单、写锁、惰性建骨架、`inbox` 事件、幂等）；④`source/bind` 增补 `dir:null` 解除绑定语义（加语义不加字段名，契约纪律「只加字段不改名」）。events kind 枚举增补 `inbox`（第 11 个）。cargo 单测含规则正反例与阈值边界（3 文件成簇/2 文件不成、恰好 N 天不超 N 天）、协议 round-trip 与端到端夹具；contract.py 新增 check_inbox 断言组（空态零写入、四规则正反例、采纳真链路落盘、忽略幂等、写白名单 403、只读项目空表）。前端收件箱页见 PLAN §11.4 M2-R8。
- **M2 第 5 轮（功能体检，同轮增补）**：体检与健康层实装（上文功能体检端点节，PLAN §11.9 / D16）——①`archmap-core::protocol::checks`：`.archmap/checks.jsonl` 只追加记录读写（缺失视为空、损坏行 `Format` 显式报错）；`features.json` 增可选 `check` 字段（0.1.0 旧文件零迁移可读）；`freshness::git_changes_since`（diff ∪ porcelain 含未跟踪，坏基准/非 git → None 走 mtime 退回）；②`archmapd::checks`：命令安全校验（元字符黑名单禁 shell 组合形态）、子进程执行（不经 shell、stdin 关闭、超时强杀、输出尾部 2 KiB 截断不落盘）、健康三态纯函数 `derive_health`（fail/pass/stale；改动三判据 = git∩挂载或 mtime 退回 ∪ 挂载集快照比对 ∪ 归属文档 mtime）；③两端点：GET /api/checks（尾部 ≤200 条记录 + 逐功能三态推导，只读项目空表 200）、POST /api/checks/run（点名或全部、校验先于任何子进程启动、写锁内落盘+事件、只读 403 `check_readonly`）；feature/create·update 增 `check` 三态写侧支持（声明时安全校验）；events kind 增补 `check`（第 12 个）；错误码增补 `check_readonly`。cargo 单测含协议 round-trip、三态判据边界、真进程通过/失败/超时/无法启动、端到端 guards（只读拒绝/未声明拒绝/手编注入形态拦截/记录损坏拒读）。contract.py check_checks 断言组随本轮补齐。
- **M2 第 5 轮·后半（版本管理 + /spyhop 薄版 skill，同轮增补）**：history 版本管理实装（上文版本管理端点节，PLAN §11.10 / D17-D19）——①`archmap-core::protocol::history`：`.archmap/history/` 写前快照读写（批次目录 + manifest.json；内容去重对最近快照；批次 id 穿越校验；manifest 损坏/越界显式暴露）；`freshness::git_status_count`（porcelain 非空行数，非 git → None）；②全部显式写端点挂写前快照 hook（写锁内、校验全部通过后、落盘/删除前；feature/layout/source/workspace/task/pit/memory/prefs/inbox 十六处；只追加文件与个人记忆层与新建文件不快照）；③三端点：GET /api/history（批次列表 + 逐文件 deleted_now 现算回收站态，只读项目空表 200）、GET /api/history/item（快照全文 + 当前磁盘全文）、POST /api/history/restore（写白名单 + 写锁 + 恢复前防误快照 + 已删文件重建）；graph meta 增 `uncommitted`（D20；引擎绝不自动 git 提交）；错误码增补 `history_not_found`；events kind 枚举不变。cargo 单测含快照/去重/清单 round-trip、穿越防护、损坏显式暴露、端到端恢复往返（恢复→防误批次→再恢复）与只读/白名单 guards。contract.py check_history 断言组随本轮补齐。/spyhop 薄版 skill（D21）：仓库根 `skill/` 分发产物三件（SKILL.md 触发说明 + spyhop.py 标准库薄脚本 + README 分发说明），四个只读子命令（status/where_is/context_pack/open）走既有 HTTP API，写类工具不做（完整版随派单轮）；冒烟 `tools/skill_smoke.py` 对真内核逐工具断言。
- **M2 第 9 轮（diff 自动点亮）**：改动影响端点实装（上文改动影响端点节，PLAN D14）——①`archmap-core::diff`：改动集收集（`worktree_changes` porcelain 全形态含未跟踪/改名 from+to、`commit_range_files` 提交范围，全部只读 git 且 `git -C <目标仓>`；`valid_ref` 引用形态闸门防 `--output=` 类选项逃逸）+ 下游 BFS `downstream`（逐条对齐 ui `downstreamHops`：跳数 1 起、起点不计、先到先定、成环安全、只取 import/mod file→file 边）；②`POST /api/diff/affected`（只读零写入）：改动集 → 未入图先走既有增量扫描（`rescan:true`，只写引擎缓存目录）→ 同一份会话图 BFS → 下游文件与层数 + 受影响功能（挂载命中改动集 0 层/下游其层数，取最小）；只读项目 403 `diff_readonly`、非 git 400 `diff_no_git`、无改动空集 200；错误码增补 `diff_readonly`/`diff_no_git`；events kind 枚举不变（分析不落事件——无写操作无事件）。cargo 单测含链/环/多源头先到先定/边类型边界/git 夹具与引用闸门；contract.py check_diff 断言组随本轮补齐（只读拒绝零写入、非 git 显式错、空集 200、worktree 未跟踪入图、commits 逐值、引用注入拒绝）；前端入口（选提交范围 / 分析工作区改动）复用亮灯渲染（PLAN §11.4 M2-R9）。**（M3 R7A 注记：BFS 方向已按 D34 反转为入边闭包，`downstream` 更名 `affected_closure`，见下文 M3 R7A 条目——本条保留 R9 实装原貌作历史记录。）**
- **M2 第 10 轮（功能 owner 视角）**：features.json 可选 `owner` 字段实装（上文功能归属节，PLAN D15）——
  feature/create·update 写回（update 三态：缺省不动 / `null` 或空白清除回无主 / 字符串设置；
  create trim 空白=无主），协议 version 不跳号（加字段不改名）；graph 读侧 `features[]` 原样透出；
  events kind 枚举不变。cargo 单测含 owner round-trip/旧文件零迁移/三态端点语义；contract.py
  check_owner 断言组随本轮补齐（round-trip 含缺省无主与清空回无主、字节确定性、graph 透出、
  零写入闸门）。前端：框选建功能与功能编辑抽屉增归属输入；总览页项目卡与画布工具条增
  「按人过滤」下拉——过滤是纯视图（图副本渲染），清除恢复全量（PLAN §11.4 M2-R10）。
- **M3 R1a（M3 第 1 轮切片 a，验收条目与豁免）**：D32+D33 协议与端点实装（上文「验收条目
  与红灯豁免」与「任务库 covers」节，PLAN §13.2/§13.3）——①`archmap-core::protocol::features`
  增 `Acceptance` 结构与 Feature 可选 `acceptance`（读侧校验条目 id 非空且功能内唯一；
  0.2.0 旧文件零迁移字节兼容）；②`archmap-core::protocol::tasks` 增可选 `covers`（未声明
  不落键、null 读侧归一、读侧容忍失联引用）；③`archmap-core::protocol::checks` 增
  `kind`（缺省 run，旧记录无键零迁移）/`acceptance` 字段、`WaiverRecord` 豁免记录
  （reason/by/ref 必填非空读侧校验）、`CheckEntry` 双形态读取（未知 kind 显式
  protocol_error）与 `entries_for` 子流切分；④`archmapd::checks` 健康推导增第四态
  `waived`（判定表：最近记录是豁免 → 无新改动已豁免/有新改动待复检；豁免分支判据①③、
  基准 = 被豁免红灯记录 ref）+ `health_base_commit`（豁免分支 git 基准 = ref 的 commit）；
  ⑤端点四处：feature/update `acceptance` 三态（数组整体替换、id 可省引擎编 `A<n>`、
  source 格式三规则写端点校验、null 清除、响应回 resolved 条目）、task create·update
  `covers`（格式 + 引用存在校验、update 三态）、checks/run `acceptance` 点名（条目级
  记录与事件、acceptance_not_found、条目命令运行前安全校验）、POST /api/checks/waive
  新端点（同一健康判定表前置四分支、豁免记录 + `waive` 事件第 13 个 kind、by 缺省落
  「用户」、只读 403 `check_readonly`）；错误码增补 `acceptance_not_found`（逐码绑定
  checks/run·waive 点名条目不存在）；graph features[] 原样透出 acceptance。cargo 单测
  含协议 round-trip/0.2.0 兼容/判定表边界（豁免前置四分支、已豁免再 waive 拒绝、新改动
  回待复检、复检归绿、ref 失联退回）/covers 三态与失联容忍/条目级点名与豁免全链路；
  contract.py `check_acceptance_waive` 断言组随本切片补齐（契约 §验收条目与红灯豁免）。
  当轮无新 UI 面（R1 轮末门禁口径：ui_smoke/e2e 不新增 GUI 场景）。
- **M3 R1b（M3 第 1 轮切片 b，工单协议与候选通道）**：D22/D23/D24 协议面实装（上文
  「需求库」「收件箱 submit」「task/workorder」三节，PLAN §13.2/§13.3）——
  ①`archmap-core::protocol::specs`：Spec 读侧缺字段兜底（type/status 空、mounts 空，
  读取容忍裸功能 id 挂载）、写侧确定性 compose 与只改已知字段行的 apply_update、
  `s<n>` 编号单调递增、safe_id 防御、specs 目录不进 init 骨架（0.2.0 骨架形态零变化，
  首个 create 惰性创建）；②`archmap-core::protocol::inbox` 增候选暂存：`InboxFile`
  加可选 `candidates` 数组（`SubmittedCandidate`：id 引擎编 `spec:<n>`/`harvest:<n>` 各类
  独立单调、kind 两类白名单、payload 须对象、by 缺省「agent」、引擎盖章 at；空表不落键
  ——dismiss-only 旧文件字节零变化；条目结构损坏读取显式 `Invalid`）；③`archmapd`
  六端点：GET /api/specs（type/feature 过滤）+ spec/create·update·delete（写白名单、写锁、
  惰性建骨架、确定性字节、写前快照、`spec` 事件第 14 个 kind、`spec_not_found` 404 且
  项目未初始化同报不建骨架）+ POST /api/inbox/submit（写白名单、写锁、写前快照、`inbox`
  事件复用、只读会话惰性骨架同 dismiss 先例）+ GET /api/task/workorder（只读现算：
  任务全文 + docs 存在性标注 + 路上的坑 [`pit_on_task` 纯函数：feature:/裸 id/planned∪actual、
  file: 精确、dir: 段对齐前缀；只列未修] + 体检基线 [planned∪actual 中配置 check 的功能
  与 GET /api/checks 同一推导纯函数]；两次 GET 逐字节一致）；④tasks `STAGES` 白名单增
  「待验收」一个值（D24 加值不改名；claim/submit 端点本体与 D31 判定随 R3a）；⑤GET
  /api/inbox 响应增 `submitted` 数组与 `count.submitted`（加字段不改名，total 语义不变；
  被忽略指纹同样从 submitted 剔除）；错误码增补 `spec_not_found`。cargo 单测含 specs
  round-trip 与确定性字节/手编容错/损坏显式暴露、inbox 旧文件零迁移与候选损坏七反例、
  stage 白名单加值、pit_on_task 命中矩阵、spec 四端点全流程守卫、inbox submit 守卫与
  忽略联动、workorder 聚合与现算确定性；contract.py `check_specs_inbox_workorder` 断言组
  随本切片补齐。当轮无新 UI 面（R1 轮末门禁口径同 R1a）；skill context_pack 改调
  workorder 端点随 skill 触碰轮落地（D23 预告的端点化，本切片零 skill/ 触碰）。

- **M3 R3a（M3 第 3 轮切片 a，派单流转）**：claim/submit 状态机与 D31 完工证据复跑判定
  实装（上文「POST /api/task/claim」「POST /api/task/submit」「任务库 evidence 字段」节，
  PLAN §13.2/§13.3）——①`archmap-core::protocol::tasks` 增可选 `evidence` 列表（只由
  submit 复跑全过落档，单行紧凑 JSON 对象键序 cmd/exit/at/ref/note、exit=引擎复跑值；
  未声明不落键，0.2.0 旧文件零迁移，读侧容忍手编任意字符串）；②`archmapd` 两端点：
  POST /api/task/claim（前置 tri=可派发 且 agent=待派发/空 → 409 `task_state_conflict`；
  通过写 agent+stage=实现中+`task` 事件「领取任务」，响应内嵌 workorder 现算工单包——
  与 GET /api/task/workorder 同一实现）+ POST /api/task/submit（前置 stage=实现中 且
  claimant 与 agent 一致；D31 严格清单：evidence 非空数组逐条 cmd/exit/note 校验、
  缺 note=无命令输出引用的声明行拒绝（反收据）、cmd 必须命中声明集=covers 现存条目
  check ∪ planned/actual 功能 check、声明集外命令拒绝、timeout_secs 1–600、全部校验
  先于任何子进程启动；引擎逐条复跑判定复用 checks/run 全套安全闸门与超时强杀——复跑即
  真实体检运行，checks.jsonl 照常追加（条目级带 acceptance）+ `check` 事件（refs.task
  追溯，申报与复跑不一致在 sum 标注「以引擎为准」）；全过才写 stage=待验收+evidence
  落档+`task` 事件「提交待验收」，失败/未运行/超时 200 accepted:false 状态不动任务 md
  零改动）；③checks/run 与 task/submit 复跑共用 `run_and_record_check` 落盘函数（改动
  基线/记录/事件同一口径）；④webmcp `claim_task`/`submit_result` 两工具转发同一处理
  函数（args 原样、响应与错误原样透传）；错误码增补 `task_state_conflict`（409，逐码
  绑定 claim/submit 的任务状态前置不满足）。cargo 单测含状态机前置反例零写入/清单校验
  十反例零子进程/失败行与复跑超时不置待验收/申报不一致标注/全过落档键序与条目级记录/
  dev/tool 转发；contract.py `check_task_claim_submit` 断言组随本切片补齐。skill
  `claim`/`submit` 写类子命令与任务看板/详情领取提交 UI 随本切片同轮落地（各自消费面）。

- **M3 R3b（M3 第 3 轮切片 b，任务卡风险预览）**：D25 三计数实装（上文「GET /api/tasks」
  `risk` 字段与「POST /api/task/claim」`risk` 内嵌，PLAN §13.2/§13.3）——①`archmapd`
  三计数纯函数 `task_risk_counts`（files = 任务 files ∪ planned 功能挂载去重；pits =
  未修坑 `pit_on_task` 命中 planned∪actual∪files，与工单包「路上的坑」同一集合；stale_docs
  = planned 功能归属文档 mtime 晚于最近一次通过记录，跨功能按路径去重；**无通过记录按
  0 计入**（D25 定稿），豁免记录不充通过基线；planned 失联引用容忍）+ 输入装配
  `task_risk_context`（每项目读一次 features/pits/checks/docs，逐任务复用）；②GET
  /api/tasks 逐任务注入可选 `risk`（加字段不改名，只读现算零落盘）；POST /api/task/claim
  响应同嵌 `risk`（与列表同一纯函数同源，领取前后值一致）；③cargo 单测
  `task_risk_counts_boundaries` 覆盖零挂载/无坑/无过期/无通过记录口径/文件与文档去重/
  已修坑不计/豁免不充基线/失联引用容忍；contract.py `check_task_risk` 断言组随本切片
  补齐（risk 确定性两次读取逐值一致、三计数边界正反例、claim 内嵌与列表同值、GET 零写入）。
  前端：任务看板卡风险角标（「动 N 文件 · N 坑 · N 文档过期」+ 定稿表 #10 悬停白话）与
  领取确认弹窗（claim 前三秒知险）随本切片同轮落地（ui_smoke 场景断言）。

- **M3 R4（M3 第 4 轮，需求即体检 v1 的验收呈现层）**：**零新端点、零新字段**——全部消费
  既有读写面（PLAN §13.3 R4 与本切片口径「尽量复用 GET /api/checks 与 spec 读端点」）：
  ①**验收结论矩阵**（spec 阅读页）：逐条目五态结论（定稿表 #6：通过 / 失败 / 还没跑 /
  人工验收 / 已豁免）由**前端纯函数从 GET /api/checks 的 `checks[]` 记录现算**——判定表与
  内核 `archmapd::checks::derive_health` 同一套口径（按序先命中先定：最近一条是豁免行 →
  已豁免；最近一条是运行记录 → 按结论 通过/失败；无记录 → 按声明分 还没跑/人工验收；旧
  记录无 `kind` 键按 run 读），不新造第二套判定语义；条目子流按 `feature + acceptance`
  双维过滤（与 `entries_for` 同口径，功能级与条目级互不混流）。**已知边界（如实）**：
  「改动后待复检」判据①②③要读盘上 git/mtime，前端无从现算且定稿五态没有这一列，仍由
  功能级健康徽标表达（D32：健康推导不纳入验收条目记录，徽标语义保持单一）；`checks[]`
  尾部 ≤200 条（`CHECKS_TAIL_LIMIT`）之外的更早记录不进矩阵数据源。
  ②**功能抽屉验收段**：条目清单 + 逐条结论胶囊 + 逐条「运行体检」真链路（POST
  `/api/checks/run` 的 `acceptance` 点名，R1a 已有端点）+ 红灯条目「看完放行」豁免入口
  （POST `/api/checks/waive` 的 `acceptance` 点名，**理由必填**——空理由前端不发请求；
  `by` 可选，引擎缺省落「用户」）；豁免后显示「已豁免」胶囊与理由/签字人/时刻明细
  （D33 不复绿，入口同时撤下）。
  ③**任务 covers 覆盖视图**：任务详情逐条列出 `covers` 成员（`parseCover` 与写端点同一
  格式口径：非空、恰一个 `:`、两段各自非空）+ 各条当前结论 + **失联引用如实标注**
  「条目已不存在」（D32 读取容忍人手直编形态）；矩阵行展开给「覆盖它的任务」回链
  （任务卡 ↔ 条目互链）。
  ④**时间线**：条目级 check 事件 pill 标「验收 A<n>」（绿/红按 `refs.result`，与既有体检
  条目同款渲染）；`waive` 事件 pill 标「豁免」（第三色独立档，`waive`/`spec` 两个 kind 的
  白话名随本轮补齐、`waive` 入里程碑集合——只加不改）；条目级记录不进功能级绿红转折
  （`checkTurns` 只看功能级记录，避免造出功能卡上不存在的假转折）。
  ⑤健康徽标第四态：`healthBadge` 增 `waived` 档（label「已豁免」、title = 定稿表 #5 整句，
  `features[].waiver` 摘要透传到画布卡与抽屉）。contract.py 新增 `check_acceptance_matrix_feed`
  断言组（读面①–⑩，零新端点：条目级运行行与豁免行原样在 `checks[]`、子流双向不混流、
  连续读取逐值确定性、GET 零写入）。

- **M3 R5a（M3 第 5 轮切片 a，回放）**：`GET /api/replay` 实装（上文「回放」节，PLAN
  §13.2-D26）——①`archmapd::replay`：批次选择纯函数 `latest_le`（最晚 ≤at，同秒取批次
  id 较大者）+ `keep_at`（checks/events 的 `at ≤ t` 过滤，无法解析的时刻保留不丢素材）+
  缺口分类纯函数 `gap_for`（`no_material`「该时段无留档」/ `no_snapshot` 逐路径「按口径
  不显示」）+ `build_replay` 装配（快照字节重建 features/layout/specs/tasks/pits/memory、
  历史三态 = 过滤记录跑同一 `derive_health`（当时 git/文档/mtime 素材没留档 → 空输入，
  不借用当前盘面）、events 过滤、`effective_at` 取最晚选取批次）；②端点：只读零写入，
  `gaps[]`+`notes[]` 缺口与覆盖口径如实标注，同 at 两次逐字节一致，只读/未初始化全空
  200，`at` 非法 bad_param、manifest/快照损坏 protocol_error（沿用 R1 口径）；③契约正文
  落上文「回放」节，contract.py `check_replay` 断言组与 CONTRACT_ENDPOINTS 随本切片
  （端点 51）；④ui：工具条与时间线页时刻选择器（可用快照批次时刻列表）+ 画布只读回放
  渲染（定稿表 #7 横幅「正在查看 <时刻> 的历史状态（只读）——点此返回当前」+ 缺口白话
  标注）+ 回放态写入口禁用（按钮 disabled + 写端点传输层不发请求）。cargo 单测含批次
  选择边界/时刻过滤/缺口分类/重建夹具（写前快照口径、早于首批次、晚于最新批次）/确定性/
  损坏 manifest 显式暴露/零写入，及端点守卫与只读空表夹具。

- **M3 R5b（M3 第 5 轮切片 b，冲突预警）**：D27 实装（上文「冲突预警」节，PLAN
  §13.2-D27）——**零新端点**，同一推导两处消费：①`archmapd::conflict` 纯函数
  `doc_conflicts`（归属文档集 ≥2 份 mtime > 最近一次功能级通过记录时刻 → 冲突信号；
  严格大于秒精度、无通过记录不警、≥2 是布尔阈值不按份数叠加、不参与 `derive_health`
  三态判定——判据③的叠加信号、复检通过基准前移即归零）；②`GET /api/checks` 的
  `features[]` 增可选 `conflict` 对象（`{docs, base_at}`，无信号无键——与 `waiver` 同款
  「只在特定态出现」纪律；画布功能卡黄条与功能抽屉说明的数据源）；③收件箱规则候选增
  `conflict:<feature id>` 第六类（判定输入由 `assemble_inbox` 装配——checks.jsonl + 文档库
  索引喂同一纯函数，采纳 = `POST /api/checks/run` 点名复检，可 dismiss）；④`GET /api/replay`
  的 `health[]` 不带 `conflict`（D26 回放范围 = 功能层三态，历史 mtime 不在快照素材——
  如实不带）。契约正文落上文「冲突预警」节 + §checks/§inbox 两节字段随更，
  contract.py `check_conflict` 断言组随本切片（端点数不变）。cargo 单测：conflict.rs
  正反例（1 份不警 / 2 份警 / 同秒不算 / 复检归零 / 无基准与未配 check 不警 / 条目级通过
  不作基准 / 三态恒 stale 不受冲突影响 / 3 份仍一个信号 / 共享文档各功能独立 / mtime 不可得
  不算 / 确定性）+ inbox 规则⑥候选呈现（id / D27 白话文案逐字 / 证据行 / 采纳复检）。

- **M3 R5c（M3 第 5 轮切片 c，巡视周报）**：`GET /api/report` 实装（上文「巡视周报」节，
  PLAN §13.2-D28）——①`archmapd::report` 纯函数：`summarize_health`（四态计数 + 失败清单 +
  最近通过/失败时刻）+ `stale_docs`（归属文档 >30 天，D28 v1 阈值，跨路径去重、mtime 不可得
  不臆断）+ `within_recent7`（「最近 7 天新增」窗口，阈值天数 < age ≤ 阈值 +7 天）；②端点：
  ②③④经 `assemble_inbox`（与 `/api/inbox` 共用同一装配函数）+ `provider_for().collect`
  **同一次推导**按 kind 取件（docref / pitverify / taskstall——引擎内不存在第二份判定），
  ①体检汇总与 `GET /api/checks` 共用 `derive_feature_healths` 同一装配；只读零写入、
  响应无墙钟字段（同参数两次调用逐字节一致）、只读与空项目四件全零、收件箱忽略不进周报
  过滤（时点快照口径）；③契约正文落上文「巡视周报」节，contract.py `check_report` 断言组
  与 CONTRACT_ENDPOINTS 随本切片（端点 52）；④ui：总览页「巡视」卡（定稿表 #8 文案
  「一键盘点：体检结果、过期文档、该复核的坑、停着的任务」+ 四件计数摘要 + 逐件点开明细 +
  手动「重新盘点」按钮）+ 时间线页侧栏「巡视」入口（同一渲染函数），打开现算 + 手动刷新，
  零定时器零后台。cargo 单测：report.rs 三纯函数边界（30 天严格大于 / 去重 / 7 天窗口两侧）
  + 端点守卫、只读与空项目全零、14 天与 7 天阈值两侧取件与 recent7、四态计数与最近通过/
  失败时刻、waive 翻转、三件与收件箱同源逐 id 一致、两次调用逐字节一致、零写入。

- **M3 R6b（M3 第 6 轮切片 b，会话采收）**：D30-1 实装（**零协议改动、零端点、零字段**——
  全走 R1b 已有 `POST /api/inbox/submit` kind=harvest 通道与既有显式写端点）——①skill
  `harvest` 子命令（写类第三只）：纯文本采收清单（`kind:` 行定界条目、字段一行一个、
  多值逗号分隔；kind 只认 decision/pit/todo、title 必填、坑状态白名单、字段集合按类型把关
  ——多余字段报错不静默丢）本地校验后 POST kind=harvest，候选暂存不落库；②前端收件箱
  「会话采收」区（与「需求起草」分排）：逐条目行（决策/坑/待办 + 归档去向白话）+ 逐条采纳
  （会话内「已归档」标记）+ 整包采纳（只跑未归档条目）+ 忽略；采纳映射（`ui/src/harvest.ts`
  纯函数单一口径）= 决策→memory/create（仅项目知识层，kind 定值「项目策略」白名单值）、
  坑→pit/create（状态/挂载/现象/解法/来源透传）、待办→task/create（不预设分诊阶段、无
  covers）——失败即停逐条报与 spec 采纳流同款语义，全部归档后对候选 id 调 dismiss；③SKILL.md
  采收指引（清单格式/字段口径/逐条或整包确认说明）。contract 零新断言组（引擎面零改动）；
  skill_smoke 增 harvest 真链路（清单送入/暂存透传/编号递增/五类坏清单本地拦）；ui_smoke
  增 `scenario_harvest_kernel`（整包采纳三类落盘+事件链 / 逐条采纳与已归档标记 / 中途真失败
  即停留痕 / 损坏候选采纳前判停零写入）+ mock 场景随更（演示种子 harvest:1 与采纳走查）。

- **M3 R6c（M3 第 6 轮切片 c，原型回填）**：D30-2 实装（文档库索引扩识别口径，零新端点、
  协议字段零新增）——①`archmap-core::protocol::docsindex`：绑定目录内 `.html`/`.htm` 且
  文件名含 `proto`（各自大小写不敏感）只读登记为类型「原型」（`PROTO_DOC_TYPE`）——内容
  不读不解析（`is_proto_html` 只看文件名；二进制/损坏 html 照样登记、不计 skipped），字段
  全部推断（title=stem、status=生效、mounts 空、inferred=true）；不含 proto 的 html 不登记；
  与 md 混排同一字典序（`proto_entry`/`collect_md` 扩双清单）；②前端：文档库「原型」类型
  自然进筛选器与类型胶囊；原型阅读面 = 文件信息 + 外部打开指引 + ⌖ 定位文件（`renderProtoReader`，
  不调 GET /api/doc、不内嵌渲染——规避任意 html 执行面）；③验收条目 source 指原型锚点：
  写端点格式三规则（D32 修订条款）**不因原型放宽**、不校验磁盘存在（契约 §验收条目 source
  行随更）；前端 `adoptSource` 对原型路径段（`.html`/`.htm` 结尾）**原样保留**、占位 spec
  路径照旧改写（`isProtoSourcePath` 单一口径）；SKILL.md 起草指引补原型锚点说明（路径段写
  绑定目录内原型路径、锚点段写交互标识）。契约正文 §文档库随更；contract.py 增
  `check_proto_docs` 断言组（正例四文件/反例不含 proto 的 html/二进制 html 不计 skipped/
  混排字典序/两次 GET 逐字节一致+零写入/source 三规则五反例坏值+幽灵原型存在性不校验+落盘
  原样保留）；cargo 单测 docsindex 增 `proto_html_files_are_registered_without_parsing`；
  ui_smoke 增 `scenario_proto_kernel`（类型筛选 3 篇/other.html 不登记/阅读面不渲染无 iframe/
  spec 采纳两口径对照落盘）。

- **M3 R6d（M3 第 6 轮切片 d，Aegis 导出）**：D30-3 实装（新端点 `GET /api/export/aegis`，
  只读单向导出——**不读 Aegis 文件、不引 Aegis 代码依赖**，Aegis 是外部 MIT 方法包，只做
  概念对齐与导出约定）——①`archmapd::export` 新模块：`assemble_aegis_export` 纯函数单一
  装配（cargo 单测与端点同源），三段映射 owners（features[].owner，只含有主功能）/ contracts
  （acceptance[] 的 feature+id/text/check，无 check 条目无 check 键）/ boundaries（features
  文件段 + specs mounts 段 + tasks planned 段，挂载键与失联引用原样透传不解释）；序 =
  features.json 数组序 × specs/tasks 目录字典序，无时间戳（两次调用逐字节一致）；②端点：
  只读项目 200 三空段（同 checks 只读分支先例，绝不因导出建骨架）、错误面全复用既有码表
  （bad_param/project_not_open/protocol_error，405 照 ROUTES 表）；③字段映射表落
  `docs/aegis-mapping.md`（Aegis 概念语义对照 + 消费方式，不复制 Aegis 文档内容）；
  contract.py 增 `check_export_aegis` 断言组 12 条（CONTRACT_ENDPOINTS 随本切片，端点 52→53）（三段逐值正反例/确定性两次逐字节一致/
  空项目三空段/只读 200 零写入不建骨架/缺参·未打开·405/映射现算随动/全程零写入）。
- **M3 R7A（0.2.1 收官·方向反转切片，2026-11-21 用户拍板，PLAN §13.2-D34）**：改动影响
  语义反转——**入边闭包**（改动文件点亮直接或间接 import 它的文件，谁依赖我谁受影响，
  层数 = 最短引用链长），上文「改动影响」节正文已随本切片改写。三处同语义消费方一并反转：
  ①`archmap-core::diff`：`downstream` → `affected_closure`（入边邻接 to ← [from]，
  跳数/先到先定/成环安全/边集 import/mod 不变；cargo 单测按新语义重写，断言数不变）；
  ②ui `downstreamHops` 同步反转（画布亮灯：点功能/文件卡点亮引用它的功能/文件；render
  波及边流向判定随翻——流向边亮「指向波及面/源头」方向、懒加载 import 边画
  `isForwardHop(hb, ha)`）；③skill `where_is`：入边方向 M2-R5b 起即已如此（首稿正向波及
  恒空，skill_smoke 暴露修正），本切片统一文案（「谁引用了它/谁间接受影响」）并把边集
  收敛为 import/mod（inject 边两端恒为 file→module，本就不参与 file 间传播——行为等价）。
  顺手修复潜伏偏差：`affected` 实际按 BTreeMap 路径序返回、契约正文写「按层数升序」，
  旧夹具两序恰好重合未暴露，本切片按契约正文对齐实现（层数升序、同层路径字典序）。
  断言全量按新语义重写零删减：contract check_diff（镜像反翻 + 夹具改触点 c.ts 使闭包
  非空逐值可断）、ui_smoke/e2e_desktop 的 python 镜像反翻 + mock 演示源改选被引用最多的
  卡（ui mock F4/watchlist→util；mock 端 diff 改动集改选入边最多文件）、说明句文案
  「只标下游」→「只标受影响面」。零新端点零新字段零新错误码（字段名 `affected`/`hop`
  不改名，词面不变、语义内涵 = 受影响面）。
- **0.1.0 主菜A（协议内核批，2026-11-22，需求正典 F1/F12/P7 内核支撑）**：①features.json
  可选顶层 `flowEdges[]`（上文「功能流程边」节）+ `POST /api/features/flow` 批量写端点
  （写白名单/写锁/写前快照/校验失败零写入全套同惯例；引用存在校验 bad_param、读侧失联
  容忍 graph `missing` 标注同 covers 先例）；②events kind 枚举增 `flow`（第 15 个，
  一次批量请求一条事件，批次惯例对齐 workspace/save）；③acceptance 条目可选 `level`
  两级标签（scenario|unit 缺省 unit 零迁移，非法 bad_param，checks/run·waive 语义不变，
  读面透传加字段不改名）；④`GET /api/generate/seed` 只读现算零落盘输入包（文件树深度
  6/条目 500 双常量上限截断如实标注）；⑤inbox/submit kind 白名单扩 `generate`（三数组
  轻量校验+上限 64/128/64 防滥用；采纳编排留 host 侧组合既有写端点，内核不加采纳端点）。
  CONTRACT_ENDPOINTS 随本切片端点 53→55；contract.py 增 `check_flow_generate` 断言组
  （含 0.1.0 前旧 features.json 读写回不添键逐字节兼容夹具）；fixture demo 图随增
  flowEdges 形态。零新错误码（沿用 bad_param/protocol_error 现行码表）。

- **0.1.1 铺垫·事件归因与外部消费面（2026-11-25，为 0.2.0 多智能体铺地基；零破坏落地）**：
  全部是既有端点的**加可选字段/加可选参数**——端点数不变（56）、错误码不新增、协议
  version 不动、`.archmap/` 文件格式零变化。①**写端点可选 `actor`**（上文 §3「事件署名
  `actor`」）：26 个会追加事件的写端点请求体接受可选 `actor` 落进事件署名，缺省与空白仍
  「你」——不带该字段的旧客户端（两壳 UI、/spyhop skill 既有子命令）写入的事件逐字节
  同形；`inbox/submit` 沿用既有 `by` 不动。②**`GET /api/events` 可选 `kind` 过滤**（上文
  events 节）：纯读扩展，`total` 口径不变；同节补「游标消费纪律（外部消费者应按 since
  游标轮询）」。③**领取事件带经办人**：`task/claim` 的 task 事件 `refs.agent` = claimant
  （缺省「agent」），事件 refs 自由键值面加键零协议版本变化。④**并发领取语义钉死**：
  contract.py 新增双客户端并发 claim 断言组（两条独立连接栅栏对齐同时领取同一工单 →
  恰一 200、恰一 409 `task_state_conflict`、工单只记赢家、领取事件恰一条），0.2.0 的跨
  进程互斥落地后这条断言原样不退化即达标——**本次只钉单进程内语义，不做锁、不做推送
  通道、不做认证、不加协议字段**（那些是 0.2.0 按里程碑做的事）。实读勘误：预研清单列的
  硬编码署名调用点是 12 处，实读为 14 处（另两处是 `reanchor/confirm` 的内联事件与
  `source/bind` 解除绑定分支的内联事件），本次 14 处全部改为透传。断言只加不删：
  cargo 单测 +3（archmapd 122→125）、contract 1071→1137（+66：并发 claim 9 + 领取事件
  2 + 新组 `check_event_attribution` 55）、skill_smoke +2（文档教的读法对真内核成立）。

- **P9 对标 comet init 补强·管理 + 内置精选（2026-11-28；拍板：skill 面板=管理+内置精选，
  首版只内置自有的 /spyhop、不打包第三方包；零破坏落地）**：全是既有端点的**加可选键**——
  端点数不变（60）、错误码不新增、安装布局与目标枚举不动、与 `.archmap/` 文件格式零关系。
  ①`GET /api/skill/status` 补 `packages[]`（内置包清单，恰一条
  `{id,name,origin,license,fingerprint,files}`；见上文 §使用说明安装）；②status 与 install
  响应的目标条目补 `existing`（安装目录里已有的同名文件数，界面据此在残留位置先确认再写）；
  ③标准位口径核实入档（`~/.agents/skills/` 复数为跨工具互通位，`.agent` 单数不单列目标）。
  旧内核不带新键时界面兜底（清单一条、许可段不出、`existing` 按 0）；旧界面不读新键零影响。
  断言只加不删：cargo 单测 +3（archmapd 143→146）、contract 1189→1201（+12 新组
  `check_skill_builtin_packages`，真写临时技能基准目录再清）、ui test 506→514（+8）、
  ui_smoke 1039→1074（+35，两个新场景）。
