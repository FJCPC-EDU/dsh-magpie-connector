![magpie 连接器设置页](preview.svg)

# magpie 连接器

DeepSeek Harness 与远端 magpie 之间的桥。

需要 DSH 0.2.3+；插件 HTTP 路由使用宿主原生鉴权。

## 为什么需要它

magpie 只给**装在自己这台电脑上的** agent 补本地能力：Artifact、资源库技能、MCP 服务器。
当 magpie 跑在另一台机器（比如 Docker）里时，这些能力默认过不来 —— magpie 的 artifacts 与 settings
MCP 服务器明确只回答本机的 agent（`answers the agents on this computer alone`）。

这个插件用 magpie **对外的那一层**把这些能力接过来：

| 能力 | 用到的接口 |
| --- | --- |
| 网关身份、版本、密钥范围 | `/api/hello`、`/api/version`、`/v1/magpie/limit` |
| 模型目录、路由映射 | `/v1/models` |
| 供应商额度 | `/v1/magpie/quotas` |
| MCP 服务器清单 | `/v1/magpie/mcp` |
| 资源库技能 | `/v1/magpie/skills.tar.gz` |
| Artifact 与工具调用 | `/mcp/magpie/hub/dsh?tools=on-demand`（Streamable HTTP MCP） |
| 记忆 | `/mcp/magpie/memory`（`memory_search` / `memory_save` / `memory_forget` / `memory_context`） |

hub 不限制来源，各服务器自己限制来源 —— 所以工具走 hub，技能走整包。

## 怎么用

设置 → **magpie 连接器** → 连接：

1. 网关地址填到端口为止，例如 `http://magpie.local:3425`（末尾的 `/v1` 会自动去掉）。
2. 网关密钥在 magpie 那台机器的网关设置里创建；没填时会读环境变量 `MAGPIE_API_KEY`。
3. 网关管理端口填 magpie Web 管理端的端口（默认 `3430`），Web 密钥填 `/config` 页登录用的 `?k=` 后面那串
   （或 docker 里的 `MAGPIE_WEB_KEY`）。**页面地址不用填**：主机取网关地址的 IP，端口用这里的管理端口自动拼；
   两把密钥分别存进本机凭据库，留空即沿用已存的。保存时自动去取一次供应商图标（取不到就静默降级）。
4. Hub 身份固定写死为 `dsh` —— magpie 自带的 DeepSeek Harness 适配器（`internal/agent`），
   按需加载工具，面板上没有这一项配置。

连上后七个标签页：连接、额度、模型、Artifact、技能、记忆、MCP。

## 侧边栏额度条

额度嵌在左侧栏里、「新会话」按钮上方（借 `sidebar.session.action` 这个包裹槽位，
原来的按钮照常渲染），是侧边栏自己的排版，不浮在任何面板之上，也不会遮住别的插件的图标；
跟随「刷新时间」的设置更新，折叠成窄栏时不渲染。

- 头部：标题用「连接」里填的供应商名称（没填就写 Magpie 额度）、一个「剩余 / 已用」按钮（点一下切换，不会两个同时显示）、刷新、展开收起。
- 展开后列出**全部**供应商，每家两行：第一行是图标 + 名称，第二行是横条。图标与名称同行；钱包型供应商的余额也同行显示。**一个供应商只写一处额度**：
  能算出绝对量的（有 `limit` 的积分 / 金额）写在名称那一行（「已用 / 总 单位」），横条上不再重复百分比；
  只有百分比的窗口（ChatGPT 的 `5h` / `7d`）在各自那一行写百分比（窗口名写在横条左边）；
  钱包型只有余额，就与图标、名称写在同一行，不另起额度行，也不画横条。不会再出现重复额度。
- 图标取 `/v1/magpie/quotas/cards` 里的 `icon` 名：内置供应商那套 SVG 随插件打包
  （`icons/`，来源是 magpie 仓库的 `internal/gui/assets/icons/`），同源由
  `/api/magpie-connector/icon?name=` 发出，浏览器不会去远端取图。
- 上游给的是 `file:<hash>`（你在 magpie 里自己上传的图标）时，图标字节只在 magpie 的 Web 页面那边：
  网关 `:3425` 没有图标路由，`/v1/magpie/admin/*` 也没有（管理权限给的是网关写权限，不是页面会话），
  存图标的接口 `/api/icons/<name>` 属于设置页，要 `MAGPIE_WEB_KEY`。
  **不再有单独的「供应商图标」模块**：在「连接」页填一次「网关管理端口」（默认 3430）和「Web 密钥」，
  保存连接时就会自动去取一次，把 `<hash>.<ext>` 存进插件自己的 `icons/`；插件启动时也会自动再取一次。
  取不到（没填 Web 密钥、端口不通、密钥不对）就**静默降级**成首字母方块，不弹错误、不拦连接。
  也可以手工把文件按 `file:<供应商 id>.png` 放进 `icons/`（`resolveIcon` 会认）。
- 点刷新时按钮转圈，结果（`已刷新 15:04` 或「刷新失败：…」）落在卡片正中间，1.8 秒后消失。
- 侧边栏窄，数量 1000 以下原样写，1000 以上用 `k`（`52.5k`），100 万以上用 `M`；
  设置页里给的是带千分位的完整数字。
- 一个供应商只有百分比、且有两个以上这种窗口（ChatGPT 的 5 hours + 7 days）时，
  不合并成一个数字，按窗口分开：每个窗口一条横条，窗口名（`5h` / `7d`）在横条左边，
  百分比贴在横条最右端。
- 钱包型额度（`/v1/magpie/quotas` 里 `kind: balance`、`windows` 为空、金额在条目级 `balance`，
 例如 OM白嫖日200）没有百分比可算：**不画横条**，金额（`200`、`$12.34`）写在图标、名称所在行的右侧，
  余额同行显示；窄屏时名称允许收缩并省略，余额保持单行。
- 卡片底边有一条抓手：按住上下拖就能改列表高度（96–560 px，跟手，松手后记住到本机）。
- 「连接」标签页里有一个开关控制它显不显示，状态存在本机，关掉后这一条完全不渲染。

## 额度

`/v1/magpie/quotas` 是按账号给的，面板聚合到**供应商**，而且是这个供应商**全部账号的加总**，
不是挑某个账号、也不是取最坏情况：

- 窗口带 `limit`（积分、金额这类有总量的）：各账号的剩余量、已用量、额度分别相加，
  百分比 = 合计剩余 / 合计额度，显示成「245 / 1750 积分」这种绝对量。
- 窗口没给 `limit`、但给了 `balance`（余额）和 `spent`（已花）的（QwenWork 这种「1418.26 credits」）：
  上限按 `balance + spent` 反推，于是它和 WorkBuddy 一样有真实百分比和「已用 / 总」绝对量。
- 整条没有 `windows`、只给了条目级 `balance` 的（OM白嫖日200 这种钱包型账号）：
  直接把 `balance` 当金额显示，不编造百分比；卡片上不画横条，横条那一行换成一句等高的
  「钱包型余额 · 按面额结算，没有百分比」，所以卡片高度、留白和旁边带横条的供应商一致。
  缺金额时写「—」，不造数；按窗口百分比的那类照旧画横条。
- 窗口只有百分比（按小时 / 按天的限额，没有绝对量可加）：取各账号平均，并标注「（平均）」。
- 一个供应商有多个窗口时，横条和百分比看主窗口（非补充窗口里剩余最低的那个），
  其余窗口列在下面，各自也是合计值；`aside: true` 的赠送 / 额外额度标为「补充」。
- 每行标注账号数；不展开到单个账号，也不显示用户名。
- 「剩余 / 已用」可以切换（设置页和侧边栏头部是同一个开关），网关本身没有这个偏好字段，
  所以由插件记在本地；已用模式按合计已用量显示。
- 额度是**缓存**读的：设置页「刷新时间」可选按间隔（默认 30 分钟）或每天固定时间（默认 09:00）
  去网关取一次，「刷新」按钮立刻取一次；缓存时间写在卡片上（`fetchedAt`）。
- 上游有时把 `remaining` 给成 `"75%"` 这样的字符串，插件统一转成数字再合计。

## 模型：参数与注入

「模型」标签页打开就自己把目录读出来，「注入」这一步才写配置：

1. **读目录** —— 只读网关的 `/v1/models`，把每个模型的路由类型、上游、上下文窗口、最大输出、
   输入模态、是否支持工具、推理档位列出来。这一步不写任何东西。首次打开自动读，之后命中
   宿主 **5 分钟缓存**（卡片上写着「读于 …（缓存）」），点「刷新目录」或「刷新」才真的再问网关。
   读取失败不清空旧目录，只在上面挂一条「网关这次没读成：…」；空目录、读取中、失败都有各自的占位。
2. **注入** —— 供应商名称在「连接 → 远端网关」里填（侧边栏额度条的标题也用这个名字），
   这里点某个模型的「注入」或顶部的「注入全部未注入」。只有这一下才写配置。

注入写在 profile 里 `llm-pi-ai` 那一行的 `providers.<你填的名称>`：

- 名称还不存在 → 新建这个供应商：`displayName` 用你填的名字，`api: openai-completions`，
  `baseURL` 填当前网关的 `/v1`，`apiKeyEnv: MAGPIE_API_KEY`（插件连上时已经把密钥写进凭据服务）；
  如果旁边已经有 `magpie` 供应商，它的 `compat` 会被照抄一份（只读，不改它）。
- 名称已存在 → 只往它的 `models` 列表后面追加，其它字段一律不动。

所以「设置 → 模型 → 你填的那个名称」里会出现这些模型，聊天的模型选择器里就能选到。
固定的 `magpie` 供应商不会被写，`agent-default-model` 之类的引用也就不会被动到。

已注入的模型按钮变成「移除」，拿掉一个模型没问题；要清空整个供应商请去「设置 → 模型」里删。

模型页支持定时同步：启用后按设定分钟间隔读取网关目录，成功且目录非空时原子重建目标供应商模型列表；网关失败或暂时返回空目录时保留旧配置。可在模型页选择默认回退模型；若当前聊天默认模型已从新目录消失，会切换到该回退模型。

顶部还有两个批量按钮，走的都是单条「注入 / 移除」那一套逻辑，不写第二份实现：

- **一键移除** —— 把当前供应商里已注入的模型条目全部移除；全空了就把这个供应商条目一起删掉
  （`llm-pi-ai` 那一行里不会留下空壳）。执行前弹确认「从供应商「X」移除已注入的 N 个模型？」。
- **一键更新** —— 先全移除，再按当前目录全量重新注入，用来一把对齐网关最新的目录；
  确认文案会先报出要移除几个、再注入几个。

执行完在标签页顶部留一行结果（「移除 3 个；注入 3 个。」），失败的逐项列出名字和原因；
中途失败不会留半成品：移除和注入是同一个写配置的动作，要么这一批写完，要么保持原样。

## 路由 → 模型

magpie 没有查询路由成员的接口（`/v1/magpie/routes` 之类都是 404，`/v1/magpie/route?session=`
只回答某个会话当前选了谁），所以映射按模型名的前缀归类，只陈述事实、不臆造成员表：

| 前缀 | 含义 |
| --- | --- |
| `group/…` | 自定义路由组，按magpie 资源库里那组的成员分流 |
| `agent-router/…` | 自动选路，模型自己挑供应商 |
| 其它 `上游/模型` | 直连该供应商 |

## 模型也能直接调用

保存连接时会把这台机器的 MCP 管理器挂上一个叫 `magpie` 的服务器，地址是
`<网关>/mcp/magpie/hub/dsh?tools=on-demand`，密钥走凭据模板
`Bearer ${credential:MAGPIE_API_KEY}`，所以配置文件里没有明文。

按需加载模式下模型只看到 5 个工具（全量是 160 个，约 5 万 token）：
`find_tools` 负责按关键词找工具，`call_tool` 按名字执行，另有
`magpie-artifacts__publish_artifact`、`magpie-artifacts__artifact_guide` 和
`run_code`（在 DSH 里分别叫 `mcp__magpie__find_tools` 等）。
地址变了或者断开连接，管理器里的这一项会跟着变或撤掉，不用重启。

## 技能：模型单技能路由 + 资源库下载/上传

模型侧现在使用官方式单技能路由：每个 Agent 只注册一个模型可见技能 `magpie-skills`。它的内容由 `/mcp/magpie/hub/<agent>` 的 `get_skill` 实时生成，列出远端技能名、用途和取用方式；模型真正需要某项技能时，再通过已连接的 Magpie MCP 调 `get_skill` 读取该技能的 `SKILL.md` 或附属文件。技能正文留在网关，本机不会预先创建 `$DSH_HOME/skills/` 目录，也不会把远端技能整包落地。连接恢复或 Agent 重启后会重新发现目录；本次改动按宿主语义需要重启 Agent 后生效。

「技能」标签页有两张卡：**远端资源库**（`/v1/magpie/skills.tar.gz` 里的技能）和**本机技能**
（`$DSH_HOME/skills/` 下的文件夹）。下载是远端 → 本机；上传是本机 → 远端。

远端资源库行提供预览、下载，以及仅针对本机已下载副本的移除操作；移除要求确认，只删除带 `.magpie-pulled` 标记的本地目录。本机上传且远端 `SKILL.md` 哈希仍匹配的条目，额外提供「从资源库删除」；这会通过 Magpie Web UI 的 `POST /api/library/skills/remove` 删除条目，并在删除前二次确认，默认移入备份，可取消备份。本机技能行只提供上传操作。
每次上传先读取远端清单并读取对应 `SKILL.md` 正文：同名已存在则直接覆盖，不存在则先创建再保存；保存请求携带读到的正文作为 `was` 乐观锁值。响应标明 `create` 或 `overwrite`；读取失败时暂停上传，避免误判。
Web 密钥沿用「连接」页保存的那一把。错误反馈保留**真实**状态码和响应体原文。

- **下载**：把资源库那个技能的文件夹整套写进 `$DSH_HOME/skills/<名字>/`，并写入 `.magpie-pulled`
  标记（记下来源网关和技能名）。本机没有同名文件夹时直接写；这份本来是资源库下载的，再点就是
  **重新下载**，先把旧文件夹改名成 `<名字>.bak-<时间戳>` 再整套替换，旧的不删。
- **本机已有同名技能**（不是从资源库下载的）：下载按钮直接禁用，按钮上写明「本机已有同名技能」。
  用户原本就有的技能目录绝不覆盖、不移动、不复制。
- **全部下载**：把远端每个技能过一遍，同名且非资源库来源的跳过并给出原因。
- **远端资源库**的垃圾桶在确认后删除本机资源库下载副本，要求目标是普通目录且含 `.magpie-pulled` 标记；本机自有技能目录会保留。另一个「从资源库删除」按钮只对本机上传记录与远端正文 SHA-256 一致的技能显示；二次确认后默认移入 Magpie backups，可取消备份以永久删除。
- **本机技能**把本机所有技能都列出来（包括从来没从资源库下载过的），从资源库下载来的名字后面带「资源库」标签；每个条目只提供单项「上传到资源库」操作。
- **上传本机技能到远端**：每个本机技能行的按钮直接上传该文件夹里的 `SKILL.md`（Web 密钥沿用「连接」页保存的那把，
  即 `/config` 页登录用的 `?k=` 后面那串，或 docker 环境里的 `MAGPIE_WEB_KEY`），
  就把它写进远端资源库；之后别的电脑经 `magpie-skills` 的 `get_skill` 即可读到。写入走远端 magpie
   Web UI 的接口（网关的 `/v1/magpie/library` 只读）：先 `GET /api/library/skill?name=&file=SKILL.md` 读取正文；已有条目直接 `POST /api/library/skills/save {name,file,text,was}` 覆盖，不存在时先 `POST /api/library/skills/create {name,description,agents}`，再 GET 正文并 save。`was` 用当前内容做乐观锁。**已知上限**：
  网页端只能改已存在的文件、不能新增文件，所以本版只上传 `SKILL.md`；技能里其它文件会列出来但不传，
  要整套文件夹需在 magpie 本机用 `magpie library skill update`。
- **真机核对过的接口边界**（magpie v0.1.6250，`GET /api/hello` 自报；2026-12-12）：
  - 网关 `:3425` 只有读：`GET /v1/magpie/library` 返回整个 Library（`skills[].files` 是 base64），
    `GET /v1/magpie/skills.tar.gz` 返回 tar.gz（`<name>/SKILL.md` + `.magpie-skills` 清单）。
    写方法在服务端没注册：`POST/PUT/PATCH` 到 `skills.tar.gz`、`skills`、`library`、`library/save`、
    `library/skills/{save,add,upload}` 全部 404；`/v1/magpie/admin/*` 只有 providers / gateway-keys /
    account-groups / routing-groups / signin，`/admin/library` 是 Go 默认 404。
  - 写入只在 Web UI `:3430`：`GET /?k=<web key>`（303 + cookie）→ `GET /api/library/skill?name=&file=`
    （技能还不存在时 400 `lstat … no such file or directory`，插件按「不存在」处理）→
    `POST /api/library/skills/create {name,description,agents}` → `POST /api/library/skills/save {name,file,text,was}`。
    `save` 对不存在的文件返回 400 `lstat …`，即无法新增附属文件。
    - 远端删除复用 Magpie Web UI 的单技能路由 `POST /api/library/skills/remove`；默认 `{ name }` 移入备份，`noBackup: true` 不留备份。`{ name, delete: true }` 是还回原 agent 的路径，本插件不使用。
    - 上传来源保存在插件 `state.json` 的 `skillUploads`，每项含技能名键、`SKILL.md` SHA-256、上传时间与 Web UI 来源地址。远端 API 未提供可用的来源元数据，因此仅当资源库来源地址一致且远端正文哈希仍与本机记录相符时认定为本机上传；不匹配、缺少来源地址或无记录均按非本机上传处理。覆盖资源库原有条目不会取得删除资格。哈希校验与删除请求之间仍存在远端并发修改窗口，服务端删除端点没有 `was` 乐观锁字段。
    - 上传 create/overwrite 与 `was` 乐观锁由 fixture gateway 自动化检查覆盖；来源识别、删除前哈希复核、确认/备份选择与真实错误原文由本地单测和 UI handler 检查覆盖；没有对真实远端资源执行删除。

## Artifact：读取与打开

- **读取** 走 hub 的 `read_artifact`，把 HTML 源码贴到下面的详情区（只显示源码，不内联执行远端 HTML）。
- **打开** 由插件拼出真实地址 `<网关>/a/<id>/` 交给**本机浏览器** `window.open`。早先直接调
  `magpie-artifacts__open_artifact`，但那个工具只开 magpie 那台机器的浏览器，远端调用者只拿回一句
  「magpie runs on another computer than yours… give the user the address」。现在打开与复制地址都不再
  调它，地址同时显示在提示里，可手动复制。

## 记忆

magpie 的记忆服务是它自己的 MCP 服务器，地址 `<网关>/mcp/magpie/memory`，
插件直接走这条 Streamable HTTP 通道，**不在本机另存一份**：搜、写、忘记都实时打到 magpie。

- 官方限制只放本机 agent，且要求 magpie 处于局域网共享状态；网关密钥必须是「允许使用记忆」那种
  （magpie 里 `magpie gateway-key memory <id> on`，App 里在该密钥 › 高级 › Magpie Memory 勾上）。
  共享密钥、只读密钥、签发的短期密钥一律不行 —— 连不上时错误会原样带回来。
- 远程调用没有本地目录可指，项目身份由 MCP 的 `initialize` 客户端名给出（这里叫 `dsh`），
  所以记忆落在 agent 范围（`memory_context` 会写明「which project this is」）。
- 「记忆」标签页：搜索框 + 类型（`profile` / `preference` / `rule` / `fact` / `procedure` /
  `reference` / `episode`）+ 范围（全部 / 本项目 / 全局），命中列表每条右侧一个「忘记」
  （magpie 那边是归档，不是物理删除）；下面一块写新记忆（选类型、写一句话、记下来）。
- `memory_search` 的返回是纯文本，不是 JSON —— 每行 `[m_…] kind, scope, tags, 时间: 内容`，
  末尾一行 `(looked in: …)`。插件按这个格式拆成条目显示，并在拆之前去掉那行来源注记。

### 记忆摘要进提示词

「提示词里加一份记忆摘要」默认开着（存在本机 state 里，标签页上有开关）：

- `apply()` 时用 `ctx.systemPrompt.context({ name: 'magpie:memory', order: 350, text })`
  挂一段上下文，内容是 `memory_search` 取回的最多 12 条，写成 `- ` 开头的一行一条。
- 宿主每轮渲染提示词时同步取一次这段文本，所以真正的取回是**缓存**的：10 分钟一次，
  写完一条新记忆会立刻重取；关掉开关时这段文本是空串，宿主不会留空标题。
- 网关没连、记忆服务没开、或一条都没有时，这段就整体不出现，不会往提示词里塞空话。

## 斜杠命令

三个命令直接给 UI 回文本，不经过模型（也就不会花 token）：

| 命令 | 作用 |
| --- | --- |
| `/magpie` | 网关地址、版本、密钥名、模型数、Library MCP 服务器数、记忆摘要状态 |
| `/magpie-memory [查询词]` | 搜记忆；不带参数列最近 10 条 |
| `/magpie-usage [today\|7d\|30d\|all]` | `/v1/magpie/usage` 的调用数、错误数、token、成本、额度 |

`/magpie-usage` 的返回在网关不同版本里形状不一样：有 `total` / `totals` / `summary` 就取那一层，
顶层直接给标量的（现在的 `0.12.x` 就是）按已知字段名读，认不出来就原样贴前 1200 字符。

## 自检

插件跑起来后，在源码目录里执行（端口换成当前 GUI 的）：

```sh
node test/self-check.mjs     # tar 解包、技能目录、额度合计
node test/render-check.mjs   # 界面能否挂载、首屏能否渲染、额度条未连接时不渲染
node test/css-audit.cjs      # 样式表里没有用到 / 用了没定义的类
node test/memory-check.mjs   # 记忆路由 + 三个斜杠命令 + 提示词上下文（打真网关，只读）
node test/e2e.mjs http://127.0.0.1:49930   # 全部 61 项线上功能检查
```

`memory-check` 不需要 DSH：它拿一个桩 context 调 `apply()`，把注册出来的 HTTP 路由、
命令定义和提示词上下文原样取回，再对着 `state.json` 里那个真网关跑一遍
（`--save` 会额外写一条标着「自检」的记忆，验证写完能读回）。

`e2e` 会真发一个 artifact 再删掉、用一个本地假网关试技能安装/卸载、
试断开再连回，最后把连接恢复原样。

## 数据落在哪

- 连接信息：`$DSH_HOME/magpie-connector/state.json` 只存地址、断开状态与显示开关。
- 网关密钥：宿主凭据服务 `MAGPIE_API_KEY`；旧版连接文件中的密钥在启动时先存入凭据服务，再从连接文件移除。凭据写入失败会中止迁移，保留原配置。断开只停用插件连接，保留共用模型供应商的凭据。
- 技能：`$DSH_HOME/skills/<技能名>/`，带 `.magpie-pulled` 标记。

自己写的同名技能目录不会被覆盖，卸载也只删带标记的目录。

## 注意

- 技能装好后要新开会话才会被读到。
- Artifact 页面在 magpie 那台机器上渲染，插件只显示它的源码，不内联执行远端 HTML。
- 网关的 `:3430` 网页管理端能改一切配置，只给本机开放，别暴露到公网。
