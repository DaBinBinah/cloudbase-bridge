# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/) and the project uses
[SemVer](https://semver.org/).

## [0.4.2] - 2026-12-29

- **Thinking is off by default for Hunyuan and DeepSeek**, whatever level the agent asks for. Before, a request without a level left it to the model, and `hy4` and `hy4-flash` spent most of their output on thinking. In testing the same question took `hy4` about 3 s instead of 14–15 s, and `hy4-flash` about 1.4 s instead of 4 s.
- New toggle **Let models think** (`thinking`, off by default) brings the thinking levels back. Refresh the model list after changing it.
- **Up to 3 requests run at once, instead of 1.** The queue was the plugin's own: on the personal plan, three conversations of about 30,000 tokens at once were not rate-limited, on `hy4-flash` or `hy4`. Three short replies on `hy4-flash` finished in 4 s instead of 12 s. Set `maxConcurrency` to 1 for the old behaviour.

## [0.4.1] - 2026-12-29

- **Magpie now shows your resource points**: used and total for this billing cycle, when they reset, and when the plan ends. It works with the API Key you already saved; no new sign-in is needed. The figures come from Tencent Cloud's billing data and can lag behind by a while. Mainland China environments only for now.

## [0.4.0] - 2026-12-29

- **Signing in asks only for the API address and the API Key.** Paste the address as the console shows it, or just the environment ID; region and function name are gone. The pair is checked before it is saved, and the error says whether the address or the key is wrong. Existing logins keep working.
- **The model list is your own.** The plugin asks CloudBase which models have plan deduction turned on and shows those. DeepSeek, GLM, Kimi, MiniMax, MiMo and Step models from the official list now appear once you turn them on; before, only Hunyuan and two DeepSeek versions could be used. The check sends a request without content and generates nothing.
- **Removed: the cloud-function route and image generation**, with their five plugin options. Since 2026-12-24 image calls are refused, and chat has not needed the function since 0.3.0. If you generate images through your own function, stay on 0.3.0.
- `hy3` (offline on 2026-12-30), `hy4-preview` (replaced by `hy4`), `deepseek-v4.1-flash` and `deepseek-v4.1-flash-1017` (refuse API calls) are no longer listed.
- Model ids the plugin does not know are passed on to CloudBase instead of being refused locally.

## [0.3.0] - 2026-12-24

- **Chat no longer needs a cloud function.** The plugin calls the CloudBase AI API directly with the environment ID and API Key you already saved. Since plugin calls are now paid with plan points either way, the `aiProxy` step only added cost and delay. Existing users update the plugin and refresh models; no new sign-in is needed.
- **Replies stream as they are generated.** Before, nothing appeared until the whole reply was finished. A stream that breaks off early is reported as an error instead of looking like a short answer, and a reply that keeps arriving is not cut off by `timeoutMs`.
- `hy4-flash`, `hy4` and `hy4-preview` gain a **Low** thinking level, and thinking levels no longer depend on the deployed function.
- The request limit rises from 6 MiB to about 13 MB, images included.
- When rate-limited, `hy4-flash` no longer switches to `hy4`, which costs about 5–6 times as many points. `hy4` → `hy4-flash` and the DeepSeek pair still switch.
- A request holds its place in the queue until its stream ends, because the personal plan ran only one request at a time in testing.
- New toggle **Chat through the cloud function** (`use_cloud_function`, off by default) restores the 0.2.x route. Image generation still uses the function.

## [0.2.26] - 2026-12-24

- Docs only: the READMEs now start with how to turn on plan deduction (套餐抵扣), and estimate what 40,000 resource points buy: about 70M tokens on `hy4-flash` or 12M on `hy4` in typical use.

## [0.2.25] - 2026-12-24

- Since 10:25 on 2026-12-24 CloudBase refuses plugin calls that would use the growth-plan gift quota (`AI_CHANNEL_NOT_ALLOWED`). Plugin calls now need a resource-point plan with plan deduction (套餐抵扣) turned on for the model, and use plan points. The docs are updated, and the free-token statement from 0.2.24 is removed.
- DeepSeek and image models are hidden by default. On the personal plan only `hy4-flash`, `hy4`, `hy4-preview` and `hy3` answered in testing. New plugin toggle **Show DeepSeek and image models** (`show_restricted_models`, off by default) lists them again.
- Refused calls are reported as HTTP 403 with the reason and what to do. They used to appear as a vague 502, which agents kept resending. Plugin-only update.

## [0.2.24] - 2026-12-24

- Docs only. Its billing statement was withdrawn in 0.2.25.

## [0.2.23] - 2026-12-20

- Rate-limit model switching now covers Hunyuan 4: `hy4` ⇄ `hy4-flash`, and `hy4-preview` → `hy4` (its official successor). Switching stays within one model line: DeepSeek to DeepSeek, Hunyuan 4 to Hunyuan 4. `hy3` never switches (smaller context, no image input). The switch follows the models the deployed function serves, not the models ticked in Magpie; turn it off with **Switch model when rate-limited**.

## [0.2.22] - 2026-12-20

- Rate-limited DeepSeek requests switch models. After two 429s on `deepseek-v4.1-flash-1017` or `deepseek-v4.1-flash`, the request moves to the other one; CloudBase gives each model its own resource pool and suggests switching models when one is full. The agent still sees the model it asked for, and the log names the switch. A sibling the function does not list or serve is skipped, and the original 429 is returned. New plugin toggle **Switch model when rate-limited** (`rate_limit_fallback`, on by default).
- Outdated `aiProxy` is flagged. When the deployed function reports a version below 1.3.1, the log warns that replies longer than about 15 s will fail, and `ESOCKETTIMEDOUT` errors now say to redeploy `aiProxy`.
- Docs: `hy3` and `hy4-preview` are marked retired in growth-plan phase 2 but still answered on 2026-12-20, so they stay in the catalog; larger requests are rate-limited more often.

## [0.2.21] - 2026-12-20

- Shorter waits on CloudBase 429s. Tests on 2026-12-20 showed these 429s are brief capacity blips: they carry no `Retry-After` and do not follow request count, concurrency or tokens per minute, and most clear within a second or two. Retries without a hint now wait about 1, 2, 4 and 8 s (was 2.5, 5 and 10 s); the default `rateLimitMaxRetries` goes from 3 to 4, so the total time before giving up stays about the same. Upstream `Retry-After` hints are still followed. Plugin-only update.

## [0.2.20] - 2026-12-20

- Faster agent loops that read screenshots back. Every step used to re-send every earlier screenshot, with no cache to absorb it, so a draw-render-inspect loop slowed down with each step. The plugin now forwards only the 2 newest tool-loop images and replaces older ones with a one-line note; images the user attached are always kept. New `historyImages` option (`0` keeps all, also `CLOUDBASE_BRIDGE_HISTORY_IMAGES`). No function redeploy is needed.

## [0.2.19] - 2026-12-19

- Long sessions no longer stall behind one request. During a 429 backoff the plugin releases its concurrency slot, so requests for other models keep moving; the cooldown is still recorded before the slot is released.
- Image generation runs in its own lane, so a 20-second generation never blocks chat.
- New `queueTimeoutMs` option (default 90 s, `0` = unlimited). A request that cannot get a slot in time returns `429 LOCAL_QUEUE_BUSY` with `Retry-After` and is never sent, instead of spinning indefinitely.
- Codex chat no longer fails with `event.tools must be an array of at most 128 function tools`. The plugin drops invalid or duplicate tools and, above 128, keeps the forced tool and tools already used in the conversation, then the rest in order. No function redeploy is needed.

## [0.2.18] - 2026-12-19

- New plugin icon on Magpie's Plugins page.
- The README shows the author's X (Twitter) and GitHub links at the top, and an Author section near the end.

## [0.2.17] - 2026-12-19

- Codex image replies now display. Codex blocks remote images, so for a Codex conversation the plugin downloads the generated image (checked to be PNG/JPEG/WebP/GIF, 40 MiB cap, 60 s timeout) into `~/Downloads/CloudBase` and replies with a Markdown image of the absolute local path, a local file link and the original link. A failed download still returns the original link and never triggers another generation.
- In Codex conversations, injected context (`<environment_context>`, skills, AGENTS.md, developer messages) is never sent as the image prompt; an ambiguous turn is rejected before any billable call.
- New option **Save images for all clients** (`image_save_local`, off by default) and `imageDownloadDir`. Other clients keep their reply format and gain one line with the saved path.

## [0.2.16] - 2026-12-17

- Export only the plugin function from the package's public entrypoint, matching the OpenCode 1.x loader contract. The internal test surface remains available only by directly importing `dist/index.js` in the repository; it is not the package entry.
- Clarify in package metadata that the bridge is unofficial, feature availability depends on the deployed function and options, and CloudBase quota/billing rules apply.

## [0.2.15] - 2026-12-01

- Preserve model HTTP 429 (including numeric codes) and its request ID. Do not retry quota exhaustion or unrelated errors.
- Share a cooldown per endpoint, environment and model in each plugin process; capability probes share their own endpoint cooldown. Honor `Retry-After`; use local backoff when absent. Return longer waits immediately and recommend one concurrent request for new Magpie accounts.
- Plugin rate-limit protection needs no cloud function update. Optional `aiProxy` 1.3.3 keeps a billed DeepSeek `length` completion if text recovery fails, and never switches a tool-enabled turn out of thinking for recovery.

## [0.2.14] - 2026-11-30

- Ships `aiProxy` 1.3.2 in the npm package and the unified release ZIP. The chat SDK now waits up to 90 seconds. If DeepSeek spends its output budget entirely on reasoning, the function makes at most one additional billable request without thinking. Set `AI_PROXY_REASONING_RECOVERY=off` to disable that retry. Updating the plugin alone does not update a deployed function.

## [0.2.13] - 2026-11-30

- Queue requests per account and back off on transient 429s. Quota exhaustion is returned without retrying.

## [0.2.12] - 2026-11-28

- Magpie can now offer model-specific thinking levels from `aiProxy`. DSH **Off** explicitly disables thinking; **High** requests it. Disabling the level selector in Magpie instead leaves thinking up to the model.
- To use this feature, update the plugin, deploy the [unified `aiProxy` ZIP](https://github.com/DaBinBinah/cloudbase-bridge/releases/download/v0.2.12/aiProxy-unified-with-deps.zip), and refresh models. With no reasoning fields in a chat request the existing behavior is unchanged, including for 0.2.4 clients. Image generation does not receive reasoning fields.

## [0.2.11] - 2026-11-27

- Deploy a single `aiProxy` ZIP for chat, image input and optional image generation. Existing split deployments keep working. The plugin checks capabilities before sending an image prompt; it never retries a submitted generation against another function.
- Explicit canvas ratios set image dimensions (5:2 → 1600×640); otherwise the bundled function requests 1024×1024. Use `{"action":"checkImage"}` for a model-free self-test.
- Chat-only users, including plugin 0.2.4, do not need to change anything. Keep the separate `generateImage` for older image-enabled clients.

## [0.2.10] - 2026-11-25

- DSH web image replies now show an inline preview and an **打开原图**
  link. Enable **Always show image previews** if the gateway strips DSH
  markers. Other clients still receive a bare URL by default.
- The separate `generateImage` release ZIP supports `IMAGE_FOOTNOTE_MODE`
  (`empty`, `space`, `omit`) and a non-generating `{"action":"check"}`.
  Image generation remains opt-in; chat and `aiProxy` are unchanged.

## [0.2.9] - 2026-11-25

- Optional DSH text-to-image: enable **Image generation**, select
  `cloudbase/hy-image-v3.5-preview`, and open the returned image link.
  Only the current text prompt goes to the separate `generateImage`
  function. DSH title requests and runtime context are not image prompts.
- Image generation is off by default. Chat still uses the configured
  `aiProxy`; its code and deployment package are unchanged from 0.2.8.
  Users on plugin 0.2.4 need neither an upgrade nor a redeploy for chat.

## [0.2.8] - 2026-11-24

- Image input: aiProxy 1.3.0 forwards OpenAI `image_url` parts on user
  messages (an `http(s)` link or a `data:image/...;base64` URL) to the
  model instead of answering `IMAGE_INPUT_NOT_SUPPORTED` (HTTP 400). The
  official model list marks `hy4`, `hy4-flash`, `deepseek-v4.1-flash` and
  `deepseek-v4.1-flash-1017` as image-capable. `hy3` takes text only and
  still gets `IMAGE_INPUT_NOT_SUPPORTED`, now with a message that names
  the image-capable models. **Redeploy the function**
  (`tcb fn deploy aiProxy --force`); plugins 0.2.4 to 0.2.7 already pass
  the parts through, so the function update alone enables images.
  Checked on a live environment with `hy4`, `hy4-flash`,
  `deepseek-v4.1-flash` and `deepseek-v4.1-flash-1017` (data URLs up to
  5.2 MB, `https` links, images kept in history, images with tool calls);
  `hy4-preview` could not be checked.
- The model catalog declares `modalities` per model, so the host stops
  offering image input for `hy3`.

## [0.2.7] - 2026-11-24

- Request size: the plugin forwards requests of up to 6 MiB (was 512 KiB)
  and aiProxy 1.2.1 accepts up to 10 000 messages and 6 MiB of message
  text (was 128 messages / 400 000 chars). 6 MB is the synchronous event
  size CloudBase functions accept. The old limits were far below the 1M
  context the catalog declares, so agents hit `PAYLOAD_TOO_LARGE` (HTTP
  413) long before they would compact their history. **Redeploy the
  function** (`tcb fn deploy aiProxy --force`): with aiProxy 1.2.0 or
  older, a request over the old limits is still rejected by the function.

## [0.2.6] - 2026-11-24

- Thinking-mode tool turns: `reasoning_content` is now returned by aiProxy
  and the plugin (JSON and synthesized SSE), and aiProxy forwards it back
  to the model on assistant messages. It was dropped in both directions
  before.
- A reply that ends at the token limit while carrying tool calls now keeps
  `finish_reason: "length"` instead of being reported as `"tool_calls"`,
  and the plugin drops a tool call whose arguments were cut off.
- aiProxy 1.2.0, from #1 by @ryanuo: `topP: 0` is accepted (the range is
  `[0, 1]`), and failures from the SDK or the model keep their `code` but
  return a generic message; the original message goes to the function log.
  Errors raised by aiProxy itself keep their text. **Redeploy the
  function** (`tcb fn deploy aiProxy --force`) to get these; aiProxy 1.2.0
  still works with plugin 0.2.4 and 0.2.5.

## [0.2.5] - 2026-11-24

- Tool calling: the plugin now forwards `tools`, `tool_choice` and
  `max_tokens` / `max_completion_tokens` to aiProxy instead of dropping
  them, and returns the model's `tool_calls` (JSON and synthesized SSE,
  `finish_reason: "tool_calls"`). The catalog declares `tool_call: true`.
- aiProxy 1.1.0: accepts `tools`, `toolChoice`, `maxTokens`, `tool`
  messages and assistant `tool_calls`; calls `generateText` with
  `maxSteps: 1` so the model's tool calls go back to the agent; keeps the
  upstream `finish_reason` (e.g. `length`). **Redeploy the function**
  (`tcb fn deploy aiProxy --force`) — aiProxy 1.0.0 ignores `tools` and
  rejects tool messages.
- `scripts/check-plugin.mjs`: the config-hook check is awaited and no
  longer expects `hy4` to be disabled.

## [0.2.4] - 2026-11-23

- Model refresh (2026-11-23, from my environment's current list): add
  `hy4-flash` and enable `hy4` — the catalog is now six text models
  (`hy4-flash`, `hy4`, `hy4-preview`, `hy3`, `deepseek-v4.1-flash`,
  `deepseek-v4.1-flash-1017`), all enabled by default. aiProxy's default
  allowlist matches. `hy-image-v3.5-preview` (image generation) is out of
  scope for this text-chat bridge.
- Overall review pass: the model catalog now matches the README table —
  `hy4` and `deepseek-v4.1-flash-1017` context documented as 1M in code
  too (was a conservative 128K placeholder); a unit test locks the
  catalog to the documented table.
- Project logo added to the top of both READMEs and to
  `examples/registry-entry.json` (`icon` field) for the community
  registry listing; local `cloudbaserc.json` is now gitignored.

## [0.2.3] - 2026-11-12

- Replace the shields.io image badge with a plain text link to the
  repository — Magpie's detail page does not reliably render remote
  images, so the GitHub link was invisible there.

## [0.2.2] - 2026-11-12

- Add a GitHub badge to both READMEs (renders as a button in Magpie's plugin
  detail page and on npm, linking to the repository).

## [0.2.1] - 2026-11-10

- Replace the plugin icon with the project logo (sprout + network) in
  `magpie.icon` — used by Magpie's discovery cards and installed list
  (GitHub-topic and npm sources alike).

## [0.2.0] - 2026-11-09

- **Enable `deepseek-v4.1-flash-1017` by default.** I verified it
  end-to-end through aiProxy in my own CloudBase environment (2026-11).
  It is not part of the official growth-plan notice; availability may differ
  per environment — CloudBase answers `AI_MODEL_NOT_SUPPORTED` where it is
  unavailable. `hy4` remains an unverified, disabled placeholder.
- `provider.models` no longer leaks a stale `disabled: true` for models the
  deployed aiProxy allowlist explicitly returns in its `ping` reply (the
  flag is stripped for every ping-allowed id).
- The request payload size limit now measures real UTF-8 bytes
  (`new TextEncoder().encode(payload).byteLength`) instead of JavaScript
  string length, which under-counted CJK content (each CJK char is typically
  3 UTF-8 bytes but 1 UTF-16 code unit). The 413 error message and the
  debug log's `bytes=` field now report accurate byte counts.
- Tests: new cases for the 1017 default-enabled state, disabled-flag
  stripping on ping, UTF-8 byte accounting for CJK payloads, `hy4` staying
  disabled, and the aiProxy allowlist containing `deepseek-v4.1-flash-1017`.

## [0.1.0] - 2026-11-09

Initial release.

- Magpie/OpenCode provider plugin (`cloudbase` provider id) that invokes the
  user-deployed `aiProxy` CloudBase cloud function through the official
  CloudBase HTTP function-invocation endpoint
  (`POST https://{envId}.api.tcloudbasegateway.com/v1/functions/{name}`).
- Adapts the one-shot cloud-function JSON reply into an OpenAI Chat
  Completions response and synthesizes SSE frames (role chunk, content
  chunks, final chunk, `[DONE]`) when the agent requests `stream: true`.
- Login flow collects environment ID, region (domestic/international) and
  cloud-function name; the CloudBase server-side API Key is stored only in
  Magpie's local auth store (`plugin-auth.json`, mode 600).
- Model catalog (official growth-plan notice, verified 2026-11-09):
  `hy3`, `hy4-preview`, `deepseek-v4.1-flash` enabled;
  `hy4`, `deepseek-v4.1-flash-1017` shipped as disabled placeholders.
- Cloud function `aiProxy` (Event Function, `index.main`) using
  `@cloudbase/node-sdk` `ai.createModel("cloudbase")` + `generateText`,
  env ID read from `TCB_ENV`, model allowlist via `AI_PROXY_ALLOWED_MODELS`.
- Unit tests (`node --test`), plugin load check script and a local mock
  aiProxy server for sandbox testing.
