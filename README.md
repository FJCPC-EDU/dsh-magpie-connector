# dsh-magpie-connector

把 [magpie](https://usemagpie.ai) 网关接到 DeepSeek Harness：模型目录注入、额度显示、资源库技能下载/上传、Artifact、MCP 工具与共享记忆，都在「设置 → Magpie连接器」里。

需要 DSH 0.2.3+；插件 HTTP 路由使用宿主原生鉴权。

![连接页](assets/screenshot-1.png)

## 它做什么

magpie 只接通它自己那台电脑上的 agent，所以这个插件不装着 magpie，而是通过网关的 HTTP 接口把它的能力借过来：

| 能力 | 走哪个接口 | 面板位置 |
| --- | --- | --- |
| 模型目录 + 注入到聊天 | `GET /v1/models`、写 DSH 的 `llm-pi-ai` 供应商行 | 模型 |
| 供应商额度 | `GET /v1/magpie/quotas/cards` | 额度 / 侧边栏额度条 |
| 资源库技能（读/下载/上传/删除） | `GET /v1/magpie/skills.tar.gz`、`POST /api/library/skills/create|save|remove` | 技能 |
| Artifact 页面 | `POST /mcp/magpie/hub/dsh`（`publish_artifact` 等） | Artifact |
| Library 里的 MCP 服务器与工具 | `GET /v1/magpie/mcp`、hub 的 on-demand 工具 | MCP |
| 共享记忆 | `/mcp/magpie/memory` | 记忆 |
| 用量 | `GET /v1/magpie/usage` | `/magpie-usage` |

额度卡片按网关给的形态展示：有上限的窗口画百分比小横条，钱包型（只给一笔余额、没有上限，例如「日 200 次」）直接显示余额数值并带单位，缺数据显示 `—`，不补零。

![额度页](assets/screenshot-3.png)

## 安装

### 交给 agent 装（推荐）

把仓库地址原样发给 agent，并说这句：

> 装这个插件：https://github.com/FJCPC-EDU/dsh-magpie-connector

agent 按下面几步做即可（都是普通 shell 命令，不需要手动改配置文件）：

1. 确认环境：需要 DSH 0.2.3+（桌面版自带；CLI 版需在 `PATH` 里）。
2. 从 GitHub 安装：
   ```
   dsh plugin add FJCPC-EDU/dsh-magpie-connector
   ```
   离线或要走预构建包时，改用 Release 里的 tarball：
   ```
   dsh plugin add https://github.com/FJCPC-EDU/dsh-magpie-connector/releases/download/v0.10.2/dsh-magpie-connector-0.10.2.tgz
   ```
3. 重启 DSH（桌面版退出再打开；CLI 重启进程），让它加载 `cordis.patch.yml` 里的补丁。
4. 打开「设置 → Magpie连接器 → 连接」，填 magpie 网关地址（例：`http://magpie.local:3425`）和网关密钥，点「保存并连接」。连接成功后右上角会显示网关版本与服务器数量。

前置条件：

- 需要 DSH 的插件目录已启用（设置 → 插件）。插件只声明 `dsh.bundle.patch`，没有额外 npm 依赖。
- 需要一台能访问 magpie 网关的机器；网关密钥在 magpie 侧创建，带 `Bearer` 使用。

### 密钥怎么放

- **网关密钥**：面板里填一次，插件自己写进 DSH 凭据服务（`MAGPIE_API_KEY`），配置文件里不落明文；也可以预先设同名环境变量，面板留空即读取。
- **magpie Web UI 密钥**：只在你本机的请求里用，用来登录 magpie 的设置页（`GET /?k=<key>` 换 cookie）拿图标、写资源库。推荐放在环境变量 `DSH_SECRET_MAGPIE_WEB_KEY`，面板里粘贴时也是一次性使用，不写进仓库或日志。

## 面板

连接成功后，「连接」页会显示网关版本、模型数和 MCP 服务器数：

![状态](assets/screenshot-2.png)

![模型页](assets/screenshot-4.png)

- **模型**：读到网关目录后可以按供应商批量操作 ——「一键移除」把该供应商里已注入的模型条目全部拿掉，「一键更新」按网关当前目录整份重建（一次原子写入，不出现半成品配置）。执行前会二次确认，执行后回报移除/注入数量与失败项。
- **技能**：远端资源库可预览、下载；本机技能行末可上传。上传时自动判断资源库是否已有同名技能：已存在则用乐观锁覆盖，不存在则新建；只上传 `SKILL.md`，附属文件会列出但跳过。远端条目的垃圾桶只移除本机已下载副本。对本机上传且远端正文哈希仍匹配的条目，另显示「从资源库删除」；需二次确认，默认移入备份，可取消备份。来源由本机上传记录中的 SHA-256 判断，正文变化、缺记录或资源库自带技能均不开放该按钮。
- **记忆**：搜 magpie 共享记忆，可把摘要作为一条动态上下文放进提示词。

![技能页](assets/screenshot-5.png)

## 命令

| 命令 | 作用 |
| --- | --- |
| `/magpie` | 网关状态：版本、密钥名、模型数、MCP 服务器数 |
| `/magpie-memory [查询词]` | 搜共享记忆，不带词就列最近的 |
| `/magpie-usage today\|7d\|30d\|all` | 用量 |

## 开发

纯 ESM，无构建：

```
index.js       宿主半边（路由、MCP/HTTP 调用、配置编辑、技能打包）
client.js      浏览器半边（设置页与侧边栏额度条）
cordis.patch.yml  挂载补丁
icons/         供应商图标
locale/        文案
docs/DETAIL.md 接口与实现细节
```

测试（离线可跑，React 只给渲染检查用）：

```
npm i --no-save react react-dom   # 装到 %TEMP%\mgc-react，供 render-check
node test/source-audit.cjs   # 源码守卫：重复声明 / 乱码 / 硬编码版本
node test/self-check.mjs     # 宿主逻辑 + 失败响应透传
node test/memory-check.mjs   # 记忆路由与上下文
node test/skill-route.mjs    # 资源库技能注册
node test/render-check.mjs   # 面板七个标签页 SSR 渲染
node test/cleanup-audit.cjs  # 配置清理
node test/css-audit.cjs      # 样式类未使用检查
node test/e2e.mjs            # 端到端（需要真实网关）
```

## 许可

未声明许可证前按「保留所有权利」处理；要开源请先补 LICENSE。
