<p align="center"><img src="https://raw.githubusercontent.com/DaBinBinah/cloudbase-bridge/main/docs/images/logo.png" width="110" alt="CloudBase Bridge logo"></p>

# CloudBase Bridge

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>
<p align="center">👋 作者 <b>DaBin</b>，欢迎在 X（推特）关注我，第一时间获取插件更新，也欢迎交流和反馈！</p>

<p align="center">[English](README.md) | [简体中文](README.zh-CN.md) · **GitHub**：[DaBinBinah/cloudbase-bridge](https://github.com/DaBinBinah/cloudbase-bridge)</p>

一句话：把腾讯云开发 CloudBase 的模型接进 [Magpie](https://usemagpie.ai)。

填好云开发的环境 ID 和 API Key，Magpie 就能把混元 4 提供给各种 AI 客户端，用起来和普通的 OpenAI 兼容接口一样。**从 0.3.0 起，聊天直接调用 CloudBase AI 接口：不用再部署云函数，回复边生成边显示。**

> 社区项目：不是腾讯或 Magpie 的官方项目。API Key 只保存在你自己的电脑上。

### ⚠️ 使用前请先打开模型的「套餐抵扣」

2026 年 12 月 24 日起，经插件的调用不再使用小程序成长计划的赠送额度，改为消耗套餐资源点（个人版每月 **4 万点**）。没打开开关，调用会直接失败（403）。

**怎么打开：** 云开发控制台 → AI → 生文模型 → 打开 `hy4-flash`、`hy4` 的「套餐抵扣」，最长 5 分钟生效。

![在云开发控制台打开模型的「套餐抵扣」](https://raw.githubusercontent.com/DaBinBinah/cloudbase-bridge/main/docs/images/plan-deduction.png)

**4 万资源点大约能用多少 Token？**

| 模型 | 单价（资源点 / 百万 Token） | 全部算输入 | 全部算输出 | 日常估算（95% 输入 + 5% 输出） |
| --- | --- | --- | --- | --- |
| `hy4-flash`（推荐） | 输入 500，输出 2000 | 8000 万 | 2000 万 | **约 7000 万** |
| `hy4` | 输入 3000，输出 9000 | 约 1333 万 | 约 444 万 | **约 1200 万** |

按 2026-12-24 控制台价格计算，未计缓存优惠；`hy4` 为当时的折后价。套餐里的其他云开发服务也会消耗同一份资源点，实际用量请以控制台为准。个人版目前可用混元模型，DeepSeek 和生图默认不显示。见[官方公告](https://docs.cloudbase.net/ai/ai-inspire-plan-usage-governance)。

## 三步就能用

1. 在云开发控制台打开 `hy4-flash` 的「套餐抵扣」（见上图）；
2. 在 Magpie 里安装这个插件，填环境 ID 和 API Key；
3. 在 Cherry Studio、DSH 或其他 agent 里选用 `cloudbase/hy4-flash`。

**从 0.2.x 升级？** 更新插件，再到 Magpie 点「重新获取模型」就行。原来的环境 ID 和 API Key 继续有效，不用重新登录。聊天不再使用 `aiProxy` 云函数：建议先留着，等 0.3.0 用稳了，确认没有别的地方在用再删。

## 工作方式

```
Agent ─► magpie 网关 ─► 插件 ─► CloudBase AI 接口 ─► 模型
```

插件用你的 API Key 调用 `https://<环境ID>.api.tcloudbasegateway.com/v1/ai/cloudbase/chat/completions`，收到多少就转发多少。腾讯的[官方公告](https://docs.cloudbase.net/ai/ai-inspire-plan-usage-governance)允许这种调用，费用从套餐资源点里扣。

## 思考档位（可选）

请求不带思考参数时，插件不会自己加，模型按自己的默认方式回答（`hy4-flash` 默认会思考）。档位越低，回答越快，输出 Token 也越省。

| 模型 | 可选档位 |
|---|---|
| `hy4-flash`、`hy4`、`hy4-preview` | 不思考、低、高 |
| `hy3` | 不思考、低、高 |
| `deepseek-v4.1-flash`、`deepseek-v4.1-flash-1017` | 不思考、低、高、最高 |

在 Magpie 里勾选档位，是「允许用户选」，不会强制使用某一档。DSH 的 **Off** 对应 `none`；部分 DSH 配置会让 **Default** 也发 `none`，想用模型自己的默认值，可在 Magpie 关闭该模型的档位转发。

## 模型

| 模型 ID | 上下文长度 | 图片输入 |
| --- | --- | --- |
| `hy4-flash` | 1M | 支持 |
| `hy4` | 1M | 支持 |
| `hy4-preview` | 1M | 官方列表未注明，图片会照常转发。成长计划二期已标为下线（之后按 `hy4` 提供），2026-12-20 实测仍可调用，随时可能停用 |
| `hy3` | 256K | 不支持。控制台公告：2026-12-30 0 点下线，请改用 `hy4-flash` 或 `hy4` |
| `deepseek-v4.1-flash` | 1M | 支持。**默认不显示**，个人版无法开启套餐抵扣 |
| `deepseek-v4.1-flash-1017` | 1M | 支持。**默认不显示**，个人版无法开启套餐抵扣 |

套餐支持 DeepSeek 抵扣，或自己的云函数接了其他生图服务？在插件选项里打开「显示 DeepSeek 和生图模型」。

图片输入以[官方模型列表](https://docs.cloudbase.net/ai/available-models)为准。图片放在 user 消息里，用 OpenAI 的 `image_url` 格式（`http(s)` 链接或 `data:image/...;base64` 地址）。整个请求连同图片最大约 13 MB。

模型和计费以当前环境为准。实测：2026-12-24 上午之前，经本插件的调用扣的是赠送 token；当天 10:25 起被平台拒绝（`AI_CHANNEL_NOT_ALLOWED`）。腾讯的[官方调用来源规则](https://docs.cloudbase.net/ai/ai-inspire-plan-usage-governance)写明只有小程序发起的调用等来源才抵扣赠送额度，其他来源改扣套餐资源点，请以云开发控制台的实际扣费记录为准。

**生图现状：** 2026-12-24 起，经插件生图不能再使用赠送额度，[套餐资源点也不能抵扣生图](https://docs.cloudbase.net/ai/ai-inspire-plan)，所以生图会被拒绝，模型默认不显示。生图始终走云函数。以下说明只适用于自行接入其他生图服务的云函数，并需要同时打开「显示 DeepSeek 和生图模型」。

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

1. 一个使用资源点套餐的 CloudBase 环境，并给要用的模型打开「套餐抵扣」；
2. 一个服务端 API Key：在控制台「环境设置 → API Key」创建。

> API Key 是整个环境的最高权限凭证，只保存在你本机的 Magpie 认证存储里（`~/.config/magpie/plugin-auth.json`，权限 600），不要写进任何文件或交给别人。

## 安装和登录

**为什么显示「非官方 / 未审核」：** 从 2026-12-19 起，Magpie 官方列表只收录 `magpie-community` 自己维护的插件。放在作者自己仓库里的插件，只要仓库带有 `magpie-plugin` topic，就会显示在「插件 → 发现 → 非官方插件 · GitHub」。本项目已经按要求配置；这个标识不影响安装、登录、使用或更新。

```bash
magpie plugin add DaBinBinah/cloudbase-bridge   # 也可：npm 包 opencode-cloudbase-bridge，或 ./cloudbase-bridge 本地加载
magpie plugin login cloudbase
```

登录时会依次问：API Key、环境 ID、区域（中国大陆 / 国际站）、云函数名（直连用不到，直接回车）。之后模型就会出现在供应商列表里，名字是 `cloudbase/hy4-flash`、`cloudbase/hy4` 这样（如果 `cloudbase` 这个 id 被占了，Magpie 会自动改叫 `cloudbase-plugin`，两种前缀都能用）。CloudBase 没有查询模型列表的接口，所以插件显示的是内置列表；没打开「套餐抵扣」的模型，调用时会返回 403。

登出：`magpie plugin logout cloudbase`。

## 先在沙盒里试试

不会碰你正在用的 magpie 配置和登录信息：

```bash
sb=$(mktemp -d)
m() { env HOME=$sb XDG_CONFIG_HOME=$sb/.config XDG_CACHE_HOME=$sb/.cache MAGPIE_ADDR=127.0.0.1:3499 magpie "$@"; }
m plugin add ./cloudbase-bridge </dev/null
m plugin login cloudbase
m provider test cloudbase        # 或只测一个模型：m provider test cloudbase hy4-flash
```

还没有 CloudBase 环境？可以先对着仓库自带的 mock 网关把流程走一遍（它模拟的是云函数，所以下面的选项会切到云函数模式）：

```bash
node scripts/mock-ai-proxy.mjs --port 8787
m plugin options cloudbase-bridge '{"gatewayBaseUrl":"http://127.0.0.1:8787","use_cloud_function":true}'
```

`gatewayBaseUrl` 只用于测试——它会把所有请求（包括 API Key 请求头）都发到这个地址。用完记得清掉：`m plugin options cloudbase-bridge off`。

## 可调的选项

| 选项 | 作用 | 默认 |
| --- | --- | --- |
| `use_cloud_function` | 像 0.2.x 那样，让聊天经过你自己的 `aiProxy` 云函数。也可在插件面板打开「通过云函数聊天」 | false |
| `envId` / `region` / `functionName` | 登录信息之外的后备值（纯 OpenCode 环境下登录提问不一定有，可以用它兜底） | — / `cn` / `aiProxy` |
| `timeoutMs` | 等第一段数据、以及流式回复中每两段数据之间的最长等待。只要还在持续输出，再长的回复也不会被掐断 | 150000 |
| `maxConcurrency` | 同一环境同时进行的聊天请求数。个人版请保持 1：实测第二个并行请求会立刻被拒 | 1 |
| `queueTimeoutMs` | 排队等空位的最长时间，超时立即返回 `429 LOCAL_QUEUE_BUSY`，不再一直转圈；`0` 表示不限 | 90000 |
| `show_restricted_models` | 在模型列表里显示 DeepSeek 和生图模型（个人版会被拒绝） | false |
| `rate_limit_fallback` | 同一模型连续被限流 2 次后，换用同系列的另一个版本重试：`deepseek-v4.1-flash-1017` ⇄ `deepseek-v4.1-flash`，`hy4` → `hy4-flash`，`hy4-preview` → `hy4`。`hy4-flash` 不会切到贵 5–6 倍左右的 `hy4`，`hy3` 不切换。也可在插件面板里关掉「限流时换用同系列模型」 | 开启 |
| `historyImages` | 历史里保留几张 agent 工具读回的截图，更早的换成一行文字说明。你自己发的图始终保留；`0` 表示全部保留 | 2 |
| `gatewayBaseUrl` | 测试用的网关地址覆盖 | 不设置 |

## 出错了怎么办

错误会以 OpenAI 风格的 `{ error: { message, code } }` 返回，message 里通常已经写清该怎么做。

| 看到的错误 | 意思和处理办法 |
| --- | --- |
| 403 `AI_CHANNEL_NOT_ALLOWED` | 这个模型没打开「套餐抵扣」。打开后最长等 5 分钟 |
| 401 `INVALID_CREDENTIALS` / `PERMISSION_DENIED` | API Key 不对，或者是别的环境的 Key |
| 403 / 404 `AI_MODEL_NOT_SUPPORTED` | 你的环境不支持这个模型 |
| 429 `EXCEED_CONCURRENT_REQUEST_LIMIT` | 还有别的请求在跑，`maxConcurrency` 请保持 1 |
| 429 `EXCEED_TOKEN_QUOTA_LIMIT` | 套餐资源点用完了 |
| 400 `IMAGE_INPUT_NOT_SUPPORTED` | `hy3` 只接受文字，请换 `hy4-flash` 或 `hy4` |

更多排查办法见 [`docs/troubleshooting.md`](docs/troubleshooting.md)。短暂的 `429` 会自动重试（依次等约 1、2、4、8 秒，腾讯给了等待时间就按它的来）。

## 已知限制

- 实测个人版同一时间只能跑 1 个请求，多个 agent 同时用时会排队；
- agent 每走一步都会重发整段对话，资源点消耗很快。对话太长时请压缩上下文；不需要截图自检时，在提示词里写明「生成一次即可」。插件默认只发最近 2 张工具截图（`historyImages`）；
- 插件里看不到剩余资源点，请到云开发控制台查看；
- 不转发视频和文件输入；
- 直连只在中国大陆的个人版环境实测过，国际站还没有测试。

## 可选：aiProxy 云函数

大多数人可以跳过。只有自己的云函数接了其他生图服务，或者想用回 0.2.x 的老路径时才需要。部署[合并 ZIP](https://github.com/DaBinBinah/cloudbase-bridge/releases/download/v0.2.15/aiProxy-unified-with-deps.zip)，或按[函数操作指南](cloudfunctions/aiProxy/README.md)操作；想让聊天也走它，再到插件面板打开「通过云函数聊天」。这条路径同样要打开「套餐抵扣」，云函数本身还会额外消耗资源点，而且不是边生成边显示。

## 本地开发

```bash
npm install
npm run check     # 类型检查 + 构建 + 单元测试 + 模拟宿主加载检查，全程不用网络和真实凭证
```

发布与收录的步骤见 [`docs/publish-checklist.md`](docs/publish-checklist.md)。

## 作者

作者 **DaBin**，欢迎在 GitHub 或 X（推特）上找我反馈问题、交流想法，我会持续更新。也可以直接[提 issue](https://github.com/DaBinBinah/cloudbase-bridge/issues)。

- GitHub：[@DaBinBinah](https://github.com/DaBinBinah)
- X（推特）：[@yedabinbinah](https://x.com/yedabinbinah)

## 许可证

[MIT](LICENSE)
