<p align="center"><img src="https://raw.githubusercontent.com/DaBinBinah/cloudbase-bridge/main/docs/images/logo.png" width="110" alt="CloudBase Bridge logo"></p>

# CloudBase Bridge

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>
<p align="center">👋 作者 <b>DaBin</b>，欢迎在 X（推特）关注我，第一时间获取插件更新，也欢迎交流和反馈！</p>

<p align="center">⭐ 觉得好用，请到 <a href="https://github.com/DaBinBinah/cloudbase-bridge"><b>GitHub 点个 Star</b></a>（页面右上角的五角星），这是对我最大的支持！</p>

<p align="center">[English](README.md) | [简体中文](README.zh-CN.md) · **GitHub**：[DaBinBinah/cloudbase-bridge](https://github.com/DaBinBinah/cloudbase-bridge)</p>

一句话：把腾讯云开发 CloudBase 的模型接进 [Magpie](https://usemagpie.ai)。

**登录只填两样：API 地址和 API Key。** 你开通了哪些模型，插件自己去查，自动列出来。回复边生成边显示，不用部署任何东西。

> 社区项目：不是腾讯或 Magpie 的官方项目。API Key 只保存在你自己的电脑上。

## 三步就能用

**1. 打开模型的「套餐抵扣」**

云开发控制台 → AI → 生文模型 → 打开想用的模型（推荐 `hy4-flash`），最长 5 分钟生效。需要资源点套餐。

![在云开发控制台打开模型的「套餐抵扣」](https://raw.githubusercontent.com/DaBinBinah/cloudbase-bridge/main/docs/images/plan-deduction.png)

**2. 安装插件并登录**

在 Magpie 的「插件」里搜 CloudBase Bridge 安装，或者用命令：

```bash
magpie plugin add opencode-cloudbase-bridge
magpie plugin login cloudbase
```

登录时填：

| 要填的 | 填什么 |
| --- | --- |
| API 地址 | `https://你的环境ID.api.tcloudbasegateway.com/v1/ai/cloudbase`。整段粘贴即可，只填环境 ID 也行（国际站请粘贴完整地址） |
| API Key | 在控制台「环境设置 → [API Key](https://tcb.cloud.tencent.com/dev?#/identity/token-management)」创建的服务端 Key |

填错了会当场告诉你是地址不对还是 Key 不对。

**3. 选模型，开始用**

在 Cherry Studio、DSH 或其他 agent 里选 `cloudbase/hy4-flash`。以后在控制台新开了模型，到 Magpie 点「重新获取模型」就会出现。

> API Key 是整个环境的最高权限凭证，不要写进文件或发给别人。

## 从旧版升级

- **原来的登录继续有效**，更新插件后点一次「重新获取模型」即可。
- **0.4.0 去掉了云函数和生图。** 聊天从 0.3.0 起就不再需要 `aiProxy` 云函数，确认没有别的地方在用就可以删掉。如果你靠自己的云函数生图，请留在 0.3.0：`magpie plugin add opencode-cloudbase-bridge@0.3.0`。
- `hy3`（2026-12-30 下线）和 `hy4-preview`（已由 `hy4` 接替）不再列出，请改选 `hy4-flash` 或 `hy4`。

## 能用哪些模型

[官方列表](https://docs.cloudbase.net/ai/available-models)里的通用文本模型都支持：混元 `hy4-flash`、`hy4`，以及 DeepSeek、GLM、Kimi、MiniMax、MiMo、Step。能开通哪些取决于你的套餐，**没打开「套餐抵扣」的不会显示**。

插件查询时，会给每个模型发一个不带内容的请求，云开发只检查开关就返回，不会生成内容。

**默认关闭思考**，混元和 DeepSeek 会直接回答。实测同一道题，`hy4` 从 14～15 秒降到约 3 秒，`hy4-flash` 从约 4 秒降到约 1.4 秒，输出 Token 也少很多。遇到难题想让它思考，可在插件面板打开「允许模型思考」，再刷新模型列表，就能选思考档位。GLM、`kimi-k3` 和 Step 不支持关闭思考；其余模型插件不发思考设置。

**4 万资源点大约能用多少 Token？**

| 模型 | 单价（资源点 / 百万 Token） | 全部算输入 | 全部算输出 | 日常估算（95% 输入 + 5% 输出） |
| --- | --- | --- | --- | --- |
| `hy4-flash`（推荐） | 输入 500，输出 2000 | 8000 万 | 2000 万 | **约 7000 万** |
| `hy4` | 输入 3000，输出 9000 | 约 1333 万 | 约 444 万 | **约 1200 万** |

按 2026-12-24 控制台价格计算，未计缓存优惠；`hy4` 为当时的折后价。套餐里的其他云开发服务也会消耗同一份资源点，实际用量请以控制台为准。见[官方公告](https://docs.cloudbase.net/ai/ai-inspire-plan-usage-governance)。

## 出错了怎么办

| 看到的错误 | 怎么办 |
| --- | --- |
| 403 `AI_CHANNEL_NOT_ALLOWED`、404 `AI_MODEL_NOT_SUPPORTED` | 这个模型没打开「套餐抵扣」，或者套餐不支持。打开后最长等 5 分钟，再重新获取模型 |
| 401 `INVALID_CREDENTIALS` | API Key 不对，或者是别的环境的 Key，请重新登录 |
| 429 `EXCEED_CONCURRENT_REQUEST_LIMIT` | 同时跑的请求太多。插件会自动重试（依次约 1、2、4、8 秒） |
| 429 `EXCEED_TOKEN_QUOTA_LIMIT` | 套餐资源点用完了 |
| 429 `LOCAL_QUEUE_BUSY` | 前面的请求还没跑完，稍等再试 |

更多排查办法见 [`docs/troubleshooting.md`](docs/troubleshooting.md)。

## 需要知道的

- 最多同时跑 3 个请求，再多就排队。个人版实测同时 3 个（每个约 3 万 Token 的对话）没有被限流；
- agent 每走一步都会重发整段对话，很耗资源点。对话太长时请压缩上下文；
- Magpie 的账号卡片会显示本期资源点用量、重置时间和套餐到期日。数据来自腾讯云账单，会有延迟，以控制台为准；国际站暂不支持。读取时，插件用 API Key 向云开发换一个约 30 分钟的临时凭证，只查询、不保存；
- 支持图片输入（模型支持的话），整个请求最大约 13 MB；不支持视频和文件；
- 只在中国大陆的个人版环境、用混元模型实测过。国际站和其他厂商的模型按官方文档接入，还没有实测。

## 高级选项（一般不用动）

用 `magpie plugin options opencode-cloudbase-bridge '{"选项": 值}'` 设置。

| 选项 | 作用 | 默认 |
| --- | --- | --- |
| `rate_limit_fallback` | `hy4` 连续被限流 2 次后，改用更便宜的 `hy4-flash` 重试；反过来不会切。插件面板里也有这个开关 | 开启 |
| `thinking` | 允许混元和 DeepSeek 先思考再回答，更慢、更耗资源点。插件面板里也有这个开关 | 关闭 |
| `maxConcurrency` | 同时进行的请求数，可填 1～10。经常被限流就调小 | 3 |
| `timeoutMs` | 多久没收到新内容算超时。一直在输出的长回复不会被掐断 | 150000 |
| `queueTimeoutMs` | 排队最久等多长时间，`0` 表示不限 | 90000 |
| `historyImages` | 历史里保留几张 agent 自己截的图，你发的图始终保留；`0` 表示全部保留 | 2 |
| `apiUrl` | 登录里没有地址时用它兜底（给不显示登录提问的 OpenCode 用） | 不设置 |

## 本地开发

```bash
npm install
npm run check     # 类型检查、构建、单元测试、模拟加载，不用网络和真实 Key
```

## 作者

作者 **DaBin**，欢迎在 GitHub 或 X（推特）上找我反馈问题、交流想法，我会持续更新。也可以直接[提 issue](https://github.com/DaBinBinah/cloudbase-bridge/issues)。

- GitHub：[@DaBinBinah](https://github.com/DaBinBinah)
- X（推特）：[@yedabinbinah](https://x.com/yedabinbinah)

## 许可证

[MIT](LICENSE)
