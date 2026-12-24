<p align="center"><img src="https://raw.githubusercontent.com/DaBinBinah/cloudbase-bridge/main/docs/images/logo.png" width="110" alt="CloudBase Bridge logo"></p>

# CloudBase Bridge

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>
<p align="center">👋 作者 <b>DaBin</b>，欢迎在 X（推特）关注我，第一时间获取插件更新，也欢迎交流和反馈！</p>

<p align="center">[English](README.md) | [简体中文](README.zh-CN.md) · **GitHub**：[DaBinBinah/cloudbase-bridge](https://github.com/DaBinBinah/cloudbase-bridge)</p>

一句话：把腾讯云开发 CloudBase 的模型接进 [Magpie](https://usemagpie.ai)。

你在自己的 CloudBase 环境里放一个 `aiProxy` 小云函数，Magpie 就能把混元、DeepSeek 这些模型提供给各种 AI 客户端。对客户端来说，它就像一个普通的 OpenAI 兼容接口。

> 社区项目：不是腾讯或 Magpie 的官方项目。云函数和 API Key 都在你自己的账号里。

### ⚠️ 使用前请先打开模型的「套餐抵扣」

2026 年 12 月 24 日起，经插件的调用不再使用小程序成长计划的赠送额度，改为消耗套餐资源点（个人版每月 **4 万点**）。没打开开关，调用会直接失败（403）。

**怎么打开：** 云开发控制台 → AI → 生文模型 → 打开 `hy4-flash`、`hy4` 的「套餐抵扣」，最长 5 分钟生效。

![在云开发控制台打开模型的「套餐抵扣」](https://raw.githubusercontent.com/DaBinBinah/cloudbase-bridge/main/docs/images/plan-deduction.png)

**4 万资源点大约能用多少 Token？**

| 模型 | 单价（资源点 / 百万 Token） | 全部算输入 | 全部算输出 | 日常估算（95% 输入 + 5% 输出） |
| --- | --- | --- | --- | --- |
| `hy4-flash`（推荐） | 输入 500，输出 2000 | 8000 万 | 2000 万 | **约 7000 万** |
| `hy4` | 输入 3000，输出 9000 | 约 1333 万 | 约 444 万 | **约 1200 万** |

按 2026-12-24 控制台价格计算，未计缓存优惠；`hy4` 为当时的折后价。云函数、日志等也会消耗同一份资源点，实际会少一些，请以控制台为准。个人版目前可用混元模型，DeepSeek 和生图默认不显示。见[官方公告](https://docs.cloudbase.net/ai/ai-inspire-plan-usage-governance)。

## 先别被名词吓到

其实就三步：

1. 下载最新的 [aiProxy 云函数 ZIP](https://github.com/DaBinBinah/cloudbase-bridge/releases/download/v0.2.15/aiProxy-unified-with-deps.zip)，在 CloudBase 里上传一次；
2. 在 Magpie 里安装这个插件，填环境 ID 和 API Key；
3. 在 Cherry Studio、DSH 或其他 agent 里选用 `cloudbase/...` 模型。

只想聊天的话，到这里就够了。图片输入、生图、思考档位都是可选项，后面用到哪项再看哪项。

## 思考档位（0.2.12 起，可选）

**只想照常聊天？这一节可以先跳过。** 聊天请求不带思考参数时，插件不会自己加，模型按自己的默认方式回答。

**想让客户端手动选档位？** 先更新插件，然后在 `aiProxy` 运行 `{"action":"ping"}`。如果结果里没有 `reasoningLevels`，就部署最新的[合并云函数 ZIP](https://github.com/DaBinBinah/cloudbase-bridge/releases/download/v0.2.15/aiProxy-unified-with-deps.zip)，再回 Magpie 点「重新获取模型」。

Cherry Studio 检测时报 `REASONING_UNAVAILABLE`，大多不是 key 错了，而是这个环境里的 `aiProxy` 还是旧版。升级函数后再试；暂时不想用档位，也可以在 Magpie 关闭对应模型的 reasoning 转发。

在 Magpie 模型设置里勾选档位，是「允许用户选」，不是把几档同时打开。DSH 里选 **Off** 是明确要求不思考，选 **High** 是请求高档思考。同一道题两档可能答得一样，区别看有没有返回思考内容。在 Magpie 关闭档位转发则是不传参数，不等同于关闭模型自己的默认思考。

| 模型 | 提供给客户端的档位 |
|---|---|
| `hy4-flash`、`hy4`、`hy4-preview` | 不思考、高 |
| `hy3` | 不思考、低、高（带工具时，低可能被上游映射为高） |
| `deepseek-v4.1-flash`、`deepseek-v4.1-flash-1017` | 不思考、低、高、最高 |

生图模型不传思考参数。DSH 使用自定义模型时，`Off` 对应的 API 值应为 `none`，`High` 为 `high`。部分 DSH 配置会让 **Default** 和 **Off** 都发 `none`；想使用云端默认值，可在 Magpie 关闭该模型的档位转发。参考：[CloudBase 模型表](https://docs.cloudbase.net/ai/available-models)、[腾讯混元逐型号参数](https://cloud.tencent.com/document/product/1823/131208)、[DeepSeek 思考模式](https://api-docs.deepseek.com/zh-cn/guides/thinking_mode/)。

## 为什么要经过一个云函数？

插件不直连 `/v1/ai/*` 模型端点，而是调用你环境里的 `aiProxy` 云函数，由函数用 `@cloudbase/node-sdk` 调模型。使用 SDK 不会改变原请求的额度适用范围。

```
Agent ─► magpie 网关 ─► 插件 ── POST /v1/functions/aiProxy ──► aiProxy（你的环境）── SDK ──► 模型
```

云函数一次性返回完整结果，插件把它整理成 OpenAI Chat Completions 格式；agent 要流式输出时，插件在本地合成 SSE。

## 模型

| 模型 ID | 上下文长度 | 图片输入 |
| --- | --- | --- |
| `hy4-flash` | 1M | 支持 |
| `hy4` | 1M | 支持 |
| `hy4-preview` | 1M | 官方列表未注明，图片会照常转发。成长计划二期已标为下线（之后按 `hy4` 提供），2026-12-20 实测仍可调用，随时可能停用 |
| `hy3` | 256K | 不支持。控制台公告：2026-12-30 0 点下线，请改用 `hy4-flash` 或 `hy4` |
| `deepseek-v4.1-flash` | 1M | 支持。**默认不显示**，个人版无法开启套餐抵扣 |
| `deepseek-v4.1-flash-1017` | 1M | 支持。**默认不显示**，个人版无法开启套餐抵扣 |

套餐支持 DeepSeek 抵扣，或云函数接了其他生图服务？在插件选项里打开「显示 DeepSeek 和生图模型」。

图片输入以[官方模型列表](https://docs.cloudbase.net/ai/available-models)为准，需要 aiProxy 1.3.0 及以上。图片放在 user 消息里，用 OpenAI 的 `image_url` 格式（`http(s)` 链接或 `data:image/...;base64` 地址），大小计入 6 MiB 的请求上限。

模型和计费以当前环境为准。实测：2026-12-24 上午之前，经本插件的调用扣的是赠送 token；当天 10:25 起被平台拒绝（`AI_CHANNEL_NOT_ALLOWED`）。腾讯的[官方调用来源规则](https://docs.cloudbase.net/ai/ai-inspire-plan-usage-governance)写明只有小程序发起的调用等来源才抵扣赠送额度，其他来源改扣套餐资源点，请以云开发控制台的实际扣费记录为准。

**生图现状：** 2026-12-24 起，经插件生图不能再使用赠送额度，[套餐资源点也不能抵扣生图](https://docs.cloudbase.net/ai/ai-inspire-plan)，所以默认云函数的生图会被拒绝，模型默认不显示。以下说明只适用于自行接入其他生图服务的云函数，并需要同时打开「显示 DeepSeek 和生图模型」。

**DSH 生图（插件 0.2.9 起支持，默认关闭）：** 只用聊天的用户，包括仍在用 0.2.4 的用户，都不用改配置、升级插件或重新部署。

1. **新用户只部署一个 `aiProxy`**：下载[聊天＋生图合并 ZIP](https://github.com/DaBinBinah/cloudbase-bridge/releases/download/v0.2.15/aiProxy-unified-with-deps.zip)，上传到普通云函数 `aiProxy`（Node.js 20、`index.main`、关闭自动安装依赖，生图建议超时 600 秒）。在函数测试中执行 `{"action":"checkImage","prompt":"画猫，2K，5:2"}`，应返回 `requestedSize: "2560x1024"`、`modelCalled: false`；不指定比例和分辨率时默认 `1024x1024`。
2. 在 Magpie 插件选项中打开「启用 DSH 生图」，在 DSH 选择 `cloudbase/hy-image-v3.5-preview`，输入文字提示词。
3. 从 0.2.10 起，DSH 网页版的新回复直接显示图片，也可点「打开原图」另存。如果仍只看到网址，打开 Magpie 插件选项「始终显示图片预览」并保存；即使请求不带 DSH 标记，插件也会返回 Markdown 图片。此开关影响所有经该配置生图的客户端，不改变聊天或旧回复。需要原始 HTTPS 链接的非 DSH 客户端请保持此项关闭。
4. **Codex 桌面 App**（插件 0.2.17 起）：Codex 会屏蔽远程图片，所以插件生图后会先把图片下载到 `~/Downloads/CloudBase`，回复里直接显示本机副本，点击图片可放大预览，下面还附有本地文件链接和「打开原图」。下载失败时仍返回原图链接，不会重新生图。保存目录可用插件选项 `imageDownloadDir` 修改；想让其他客户端也自动下载，打开「所有客户端都自动下载图片」，这些回复末尾会多一行保存路径。

**老用户不必迁移。** 插件 0.2.11 在生图前用 `ping` 检查已配置的聊天函数；支持生图就调用它，未声明支持就沿用独立 `generateImage`。探测失败不会生图，生图失败不会换函数重发。插件 0.2.9/0.2.10 仍依赖独立函数，仍有旧客户端时不要删除它。Magpie 的生图开关不代替云端鉴权；有权直接调用合并函数的客户端也有权发起生图。

**2K / 4K：** 使用上面的新版云函数 ZIP 即可，`0.2.11` 用户不必为了图片尺寸升级插件。把 `2K` 或 `4K` 用逗号单独隔开，例如 `画猫，4K，5:2`。方图边长分别为 2048、4096 像素；非方图长边分别为 2560、3840 像素，短边按比例取最接近的整数。不写分辨率，尺寸沿用原规则。先用 `checkImage` 查看实际请求尺寸，不会消耗生图额度。

**生图标识（可选）：** 把 `IMAGE_FOOTNOTE_MODE` 设在实际生图的函数上（环境变量不会从 `generateImage` 自动复制到 `aiProxy`）。`empty`（默认）传空字符串，`space` 传一个半角空格，`omit` 不传字段。合并包用 `{"action":"checkImage"}`，独立函数用 `{"action":"check"}` 查看 `footnoteMode`，均不调用模型。[CloudBase 文档](https://docs.cloudbase.net/ai/image-model/custom-watermark)只定义了自定义水印，不保证空格的效果；发布或分享时仍须遵守[生成内容标识要求](https://cloud.tencent.com/document/product/301/97822)。

想保留图片就在链接过期前下载。每个新提示词单独生成一张图，不传聊天历史、参考图或工具。不要把此模型用于自动路由、后台任务或「测试模型」，每次调用都可能产生生图费用。

## 准备工作

1. 有对应模型权限、且有适用于当前调用来源的额度的 CloudBase 环境；
2. 在这个环境里部署 `aiProxy` 云函数（见下一节）；
3. 一个服务端 API Key：在控制台「环境设置 → API Key」创建。

> API Key 是整个环境的最高权限凭证，只保存在你本机的 Magpie 认证存储里（`~/.config/magpie/plugin-auth.json`，权限 600），不要写进任何文件或交给别人。

## 部署 aiProxy

需要聊天和生图时，使用上面的合并 ZIP 即可。**以下 CLI 仅部署聊天／看图函数，不要用它覆盖合并包。** [聊天函数操作指南](cloudfunctions/aiProxy/README.md)：

```bash
cp cloudbaserc.example.json cloudbaserc.json   # 把 envId 改成你的
tcb login
tcb fn deploy aiProxy --force
tcb fn invoke aiProxy --params '{"action":"ping"}'   # 应返回 {"ok":true,...}
```

几个要点：普通事件函数（不是 HTTP 函数）、Nodejs18.15 及以上、超时设 120 秒、开云端安装依赖。环境 ID 不用配，运行时会自动注入 `TCB_ENV`；想增减模型就改函数的环境变量 `AI_PROXY_ALLOWED_MODELS`（逗号分隔）。

## 安装和登录

**为什么显示「非官方 / 未审核」：** 从 2026-12-19 起，Magpie 官方列表只收录 `magpie-community` 自己维护的插件。放在作者自己仓库里的插件，只要仓库带有 `magpie-plugin` topic，就会显示在「插件 → 发现 → 非官方插件 · GitHub」。本项目已经按要求配置；这个标识不影响安装、登录、使用或更新。

```bash
magpie plugin add DaBinBinah/cloudbase-bridge   # 也可：npm 包 opencode-cloudbase-bridge，或 ./cloudbase-bridge 本地加载
magpie plugin login cloudbase
```

登录时会依次问：API Key、环境 ID、区域（中国大陆 / 国际站）、云函数名（直接回车就是 `aiProxy`）。之后模型就会出现在供应商列表里，名字是 `cloudbase/hy3`、`cloudbase/hy4-preview` 这样（如果 `cloudbase` 这个 id 被占了，Magpie 会自动改叫 `cloudbase-plugin`，两种前缀都能用）。每个账号实际可选哪些模型，以你部署的函数白名单为准——插件登录后会自动去问它。

登出：`magpie plugin logout cloudbase`。

## 先在沙盒里试试

不会碰你正在用的 magpie 配置和登录信息：

```bash
sb=$(mktemp -d)
m() { env HOME=$sb XDG_CONFIG_HOME=$sb/.config XDG_CACHE_HOME=$sb/.cache MAGPIE_ADDR=127.0.0.1:3499 magpie "$@"; }
m plugin add ./cloudbase-bridge </dev/null
m plugin login cloudbase
m provider test cloudbase        # 或只测一个模型：m provider test cloudbase hy3
```

还没有 CloudBase 环境？可以先对着仓库自带的 mock 网关把流程走一遍：

```bash
node scripts/mock-ai-proxy.mjs --port 8787
m plugin options cloudbase-bridge '{"gatewayBaseUrl":"http://127.0.0.1:8787"}'
```

`gatewayBaseUrl` 只用于测试——它会把所有请求（包括 API Key 请求头）都发到这个地址。用完记得清掉：`m plugin options cloudbase-bridge off`。

## 可调的选项

| 选项 | 作用 | 默认 |
| --- | --- | --- |
| `envId` / `region` / `functionName` | 登录信息之外的后备值（纯 OpenCode 环境下登录提问不一定有，可以用它兜底） | — / `cn` / `aiProxy` |
| `timeoutMs` | 单次调用云函数的最长等待 | 150000 |
| `maxConcurrency` | 同一环境同时发往云函数的聊天请求数（生图另走一条队列）。新账号建议保持 1 | 1 |
| `queueTimeoutMs` | 排队等空位的最长时间，超时立即返回 `429 LOCAL_QUEUE_BUSY`，不再一直转圈；`0` 表示不限 | 90000 |
| `show_restricted_models` | 在模型列表里显示 DeepSeek 和生图模型（个人版会被拒绝） | false |
| `rate_limit_fallback` | 同一模型连续被限流 2 次后，换用同系列的另一个版本重试：`deepseek-v4.1-flash-1017` ⇄ `deepseek-v4.1-flash`，`hy4` ⇄ `hy4-flash`，`hy4-preview` → `hy4`（`hy3` 不切换，也不会跨系列）。看的是云函数支持的模型，不看 Magpie 面板里勾选了哪些。腾讯说明各模型资源池相互独立。也可在插件面板里关掉「限流时换用同系列模型」 | 开启 |
| `historyImages` | 历史里保留几张 agent 工具读回的截图，更早的换成一行文字说明。你自己发的图始终保留；`0` 表示全部保留 | 2 |
| `gatewayBaseUrl` | 测试用的网关地址覆盖 | 不设置 |

## 出错了怎么办

错误会以 OpenAI 风格的 `{ error: { message, code } }` 返回，message 里通常已经写清原因。常见的几种：`FUNCTIONS_NOT_FOUND`（函数没部署或环境不对）、`AI_CHANNEL_NOT_ALLOWED`（函数必须走 Node SDK 调模型）、`AI_MODEL_NOT_SUPPORTED`（你的环境不支持这个模型）、401 `PERMISSION_DENIED`（API Key 不对或类型不对）、超时、`EXCEED_TOKEN_QUOTA_LIMIT`（额度用完或过期）。逐条的排查办法见 [`docs/troubleshooting.md`](docs/troubleshooting.md)。

遇到临时 `429`，插件优先采用腾讯给的等待时间，没有提示才自行退避（从 0.2.21 起依次等约 1、2、4、8 秒，最多重试 4 次；实测这类 429 多数一两秒内就能恢复）。例如腾讯要求等 60 秒，插件会立即返回 `429`；即使 DSH 一秒后又试，同一插件进程也会在本地告诉它「还要等约 59 秒」，不会再调用这个环境的同一模型。冷却到期自动恢复；不同 Magpie 实例不共享冷却。从 0.2.19 起，退避等待期间会让出并发位，其他模型的请求照常进行。新账号建议并发为 `1`，不是提高腾讯配额。仅为限流保护，更新插件就行。需要 DeepSeek 补答修复时再部署 `aiProxy` 1.3.3。

## 已知限制

- 没有真流式：上游是一次性返回，SSE 在本地合成，所以首 token 要等整段生成完。对话越长等得越久（实测请求体超过 1 MB 时中位数约 17 秒），觉得变慢时请压缩上下文或开新会话；
- 请求越大越容易被腾讯限流（一次长 DSH 会话实测：请求体 500KB 以下约 37% 的尝试被限流，800KB 以上 64%），上下文超过约 10 万 token 时建议压缩或开新会话；
- agent 多步循环会把耗时成倍放大：比如画 SVG 后反复截图自检，每一步都要整段等完。插件默认只把最近 2 张工具截图发给模型（`historyImages`），但最省时的办法仍是在提示词里写明「生成一次即可，不要截图自检」，并把推理等级调低；
- 工具调用需要 aiProxy 1.1.0 及以上——插件从 0.2.4 或更早版本升级后，要重新部署一次云函数（`tcb fn deploy aiProxy --force`）；
- 图片输入需要 aiProxy 1.3.0 及以上，且只能放在 user 消息里；`hy3` 只接受文字，视频和文件输入不转发；
- 特别长的输出可能撞上云函数 120 秒超时；
- 没有额度展示（官方没给查询 API）；赠送额度本身有期限（6 个月）。

## 本地开发

```bash
npm install
npm run check     # 类型检查 + 构建 + 34 个单元测试 + 模拟宿主加载检查，全程不用网络和真实凭证
```

发布与收录的步骤见 [`docs/publish-checklist.md`](docs/publish-checklist.md)。

## 作者

作者 **DaBin**，欢迎在 GitHub 或 X（推特）上找我反馈问题、交流想法，我会持续更新。也可以直接[提 issue](https://github.com/DaBinBinah/cloudbase-bridge/issues)。

- GitHub：[@DaBinBinah](https://github.com/DaBinBinah)
- X（推特）：[@yedabinbinah](https://x.com/yedabinbinah)

## 许可证

[MIT](LICENSE)
