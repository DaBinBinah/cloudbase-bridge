# Troubleshooting

Every error below is what the agent actually sees (an OpenAI-style
`{ error: { message, type, code, requestId } }` payload). The plugin maps
CloudBase gateway/function errors to HTTP statuses following the Magpie
plugin conventions: **401 only for genuinely bad credentials** (it marks the
account for re-login), **403/404 for model/channel problems** (treated as
model rejections, no account marking), **429 for quota/concurrency**, 502/504
for failures. Error messages never contain your API Key, conversation
content, or full headers; `requestId` is preserved for support tickets.

Since aiProxy 1.2.0, failures from the SDK or the model keep their `code`
but carry a generic message. The original message is in the function log
(CloudBase console → 云函数 → aiProxy → 日志), under
`[aiProxy] model call failed` with the same `requestId`.

---

## 1. `FUNCTIONS_NOT_FOUND` (HTTP 404)

**Meaning.** The CloudBase function-invocation endpoint found no function
with that name in that environment (from the
[functions OpenAPI](https://docs.cloudbase.net/openapi/functions.v1.openapi.yaml):
“未找到指定函数”). `FUNCTIONS_QUALIFIER_NOT_FOUND` maps the same way.

**Fix.**
- Deploy aiProxy first: [`cloudfunctions/aiProxy/README.md`](../cloudfunctions/aiProxy/README.md).
- Check the environment ID you entered at `magpie plugin login cloudbase`
  matches the environment the function lives in — the plugin and the
  function **must be in the same environment**.
- Check the function name (default `aiProxy`); re-login to change it, or set
  the `functionName` plugin option.
- Verify remotely: `tcb fn list` and `tcb fn invoke aiProxy --params '{"action":"ping"}'`.

## 2. `AI_CHANNEL_NOT_ALLOWED` (HTTP 403)

**Since 2026-12-24 the usual cause is the caller, not the function.** Calls from
Magpie do not start from a mini program, so they [cannot use the gift quota](https://docs.cloudbase.net/ai/ai-inspire-plan-usage-governance).
With a resource-point plan, turn on 套餐抵扣 for the model under AI → 生文模型 in
the CloudBase console; usage then consumes plan points. Plugins before 0.2.25
show this as `The model call failed (403)` with HTTP 502.

**Meaning.** CloudBase refused the AI channel. Growth-plan gift quota is only
spendable from CloudBase SDK channels; the
[official notice](https://docs.cloudbase.net/ai/ai-inspire-plan-new-models)
requires `createModel("cloudbase")` + the listed model ids. If aiProxy was
copied from older sample code that calls `/v1/ai/*` over HTTP or uses the
legacy default group (`hunyuan-v3`), the channel check rejects it.

**Fix.**
- Redeploy the aiProxy from this repository — it uses
  `ai.createModel("cloudbase").generateText(...)` via `@cloudbase/node-sdk`
  (an allowed channel).
- Make sure the function runs **inside CloudBase** (an Event Function in the
  same environment), not from a random external host.
- Direct HTTP calls to `/v1/ai/*` will keep failing with this code — that is
  the channel restriction this whole project routes around.

## 3. `AI_MODEL_NOT_SUPPORTED` / `MODEL_NOT_ALLOWED` (HTTP 404)

**Meaning.** The requested model is not callable in this environment. Three
possible layers:
1. The **plugin's static catalog** rejected it (message says
   “not in the CloudBase Bridge catalog” — typo or truly unknown id);
2. **aiProxy's allowlist** rejected it (message mentions
   `AI_PROXY_ALLOWED_MODELS`);
3. **CloudBase itself** rejected it (upstream code `AI_MODEL_NOT_SUPPORTED`
   / `AI_MODEL_DISABLED` / `AI_MODEL_NOT_FOUND` — e.g. the disabled
   placeholder `hy4`, or a model your environment does not support, which
   can also happen for `deepseek-v4.1-flash-1017` in environments that
   don't have it).

**Fix.**
- Use a confirmed growth-plan id: `hy3`, `hy4-preview`, `deepseek-v4.1-flash`
  (checked 2026-11-09; re-check the official notice).
  `deepseek-v4.1-flash-1017` is enabled by default because I verified it in
  my own environment (2026-11); it is not in the official notice — if your
  environment answers `AI_MODEL_NOT_SUPPORTED`, trust your environment, not
  this catalog.
- If you intentionally enabled an extra model in your environment, add it to
  the function env var `AI_PROXY_ALLOWED_MODELS` (comma-separated) and
  enable it in your Magpie/OpenCode provider config.
- `m provider test cloudbase <model>` is the quickest way to isolate one model.

## 4. Authentication failures (HTTP 401: `PERMISSION_DENIED`, `ACTION_FORBIDDEN`)

**Meaning.** The gateway rejected the identity — usually an invalid/expired/
wrong-type API Key (`PERMISSION_DENIED`), or an intercepted call
(`ACTION_FORBIDDEN`). A 401 marks the Magpie account as needing re-login.

**Fix.**
- Make sure you created a **server-side API Key** (not a publishable key):
  [console → Environment settings → API Key](https://tcb.cloud.tencent.com/dev?#/identity/token-management).
  Server API Keys carry administrator permissions, which is what the
  function-invocation endpoint requires.
- Re-login: `magpie plugin logout cloudbase && magpie plugin login cloudbase`.
- If the key is correct but you still see `EXCEED_AUTHORITY` (HTTP 403), that
  is the **cloud function security rule** rejecting the caller — review the
  aiProxy function security rules in the console (云函数 → aiProxy → 安全规则).
- The key is high-privilege; if you suspect leakage, rotate it in the console
  and re-login.

## 5. Timeouts

**Which timeout fired?**
- A Magpie `502` saying the **whole output was spent on reasoning** is not a
  timeout. From `aiProxy` 1.3.2, a DeepSeek `length` reply with only reasoning
  (no answer or tool calls) gets one more attempt with thinking disabled.
  This is a second billable model call with the original per-call token cap;
  usage on success includes both. Set `AI_PROXY_REASONING_RECOVERY=off` to
  require the original reasoning mode or a strict single-call budget.
- `ESOCKETTIMEDOUT` (HTTP 502) at roughly 15 s in `aiProxy` logs — older
  chat functions use the Node SDK's default socket timeout. Redeploy the
  matching chat-only or unified `aiProxy` with version 1.3.1 or later;
  confirm with `{"action":"ping"}`. Chat now waits up to 90 s for upstream
  socket activity. Increasing the function timeout alone or updating the
  Magpie plugin does not change the SDK in an already deployed function.
- Error code `INVOKE_TIMEOUT` (HTTP 504) — the **plugin** gave up waiting for
  the gateway (default 150 s). Raise the option `timeoutMs` — but first fix
  the function timeout, which is usually the real bottleneck.
- `FUNCTIONS_TIME_LIMIT_EXCEEDED` (HTTP 504) — **CloudBase killed the
  function**. The default function timeout (20 s, and as low as 3 s for some functions created in the console) is far too short for AI
  text generation; set it to **120 s** (console or
  `cloudbaserc.json` → `"timeout": 120` → `tcb fn config update aiProxy`).
- Agent-side aborts (user pressed escape) simply cancel the request — no
  error payload, nothing to fix.

**Also remember:** this bridge is one-shot upstream — long generations run to
completion inside one function invocation. Very long outputs may still hit
the 120 s ceiling; use a faster model (`deepseek-v4.1-flash`) or trim
context.

## 6. Quota / concurrency (HTTP 429)

**Meaning.**
- `EXCEED_TOKEN_QUOTA_LIMIT` — the AI quota is exhausted (gift pack used up
  or expired — the growth-plan grant lasts 6 months — or you're now billing
  an empty Token Credits pack).
- `EXCEED_CONCURRENT_REQUEST_LIMIT` — too many simultaneous requests. This is not a token balance or timeout error.
- If `aiProxy` reports only `The model call failed (429)`, the SDK hasn't identified the limit. Plugin 0.2.12 can misreport this as HTTP 502. In CloudBase logs, find the model trace for the failed invocation time and model, then match its **model requestId** to the `accesslog` entry to read `code`. The function request ID is separate.

**Fix.**
- For a confirmed quota error, check the billed plan and its balance. A bare 429 is not evidence that you need to buy tokens.
- From plugin 0.2.22, a request rate-limited twice moves to another version of the same model (`deepseek-v4.1-flash-1017` ⇄ `deepseek-v4.1-flash`; from 0.2.23 also `hy4` ⇄ `hy4-flash` and `hy4-preview` → `hy4`): CloudBase gives each model its own resource pool and [suggests switching models](https://docs.cloudbase.net/ai/ai-inspire-plan) when one is full. The log says `retrying on sibling model`. Turn it off with the plugin option **Switch model when rate-limited** (`rate_limit_fallback: false`).
- Bigger requests are rate-limited more often (in one long DSH session: about 37 % of attempts under 500 KB, 64 % above 800 KB). Compact the conversation or start a new session when it passes about 100k tokens.
- For a concurrency error, set the CloudBase account's concurrency to **1** in Magpie so requests wait their turn. If multiple gateways or clients use the same environment, their in-flight calls still add up; one gateway's queue cannot serialize the others.

## 7. `INVALID_FUNCTION_JSON` / `INVALID_FUNCTION_RESPONSE` (HTTP 502)

**Meaning.** aiProxy answered with something this plugin can't parse — the
deployed function is not the one from this repository, or an older version.

**Fix.** Redeploy `cloudfunctions/aiProxy/` and confirm with
`tcb fn invoke aiProxy --params '{"action":"ping"}'` — the reply must be
`{"ok":true,"service":"aiProxy",...}`.

## 8. `TCB_ENV_MISSING` (HTTP 502)

**Meaning.** The function ran without `TCB_ENV`. Inside CloudBase the runtime
injects it automatically; outside (e.g. a mis-configured web function or
local `tcb fn run` quirk) it's absent.

**Fix.** Deploy as a normal **Event Function** in CloudBase. Do not manually
add or edit `TCB_ENV` in the CloudBase console: it is a reserved variable and
doing so can fail function creation with `Reserved environment variables
cannot be modified`. If the console already shows `TCB_ENV` on a working
function, leave it untouched — that is the runtime-injected value. Only set
`TCB_ENV` yourself when simulating the function locally outside CloudBase.

## 9. Request too large (HTTP 413 `PAYLOAD_TOO_LARGE`, or `INVALID_REQUEST` "Conversation too large" / "Too many messages")

**Meaning.** The conversation is over a size limit. Plugin 0.2.7 with
aiProxy 1.2.1 take up to 6 MiB per request (the CloudBase synchronous event
size) and 10 000 messages. Plugin 0.2.6 and older stop at 512 KiB; aiProxy
1.2.0 and older stop at 128 messages / 400 000 chars.

**Fix.** Update the plugin and redeploy `cloudfunctions/aiProxy/`. A session
that is already over the limit cannot compact itself (the compaction request
carries the same history): start a new session or fork from an earlier
message.

## 10. Other gateway errors

| Code | Status | What to do |
| --- | --- | --- |
| `FUNCTIONS_PARAM_INVALID` | 400 | Upgrade the plugin (request contract changed) |
| `FUNCTIONS_INVOCATION_FAILED` | 502 | Read the function logs: console → 云函数 → 日志, or `tcb fn log aiProxy` |
| `FUNCTIONS_MEMORY_LIMIT_EXCEEDED` | 502 | Raise function memory (256 MB is plenty for this code; check for runaway input) |
| `FUNCTIONS_STATUS_ABNORMAL` | 502 | Function is paused/frozen — check console |
| `FUNCTIONS_EXCEED_RESOURCE_LIMIT` | 429 | Concurrency headroom exhausted — retry later |
| anything else | passthrough | The upstream `message` is included; search it in the [CloudBase error-code list](https://docs.cloudbase.net/error-code/service) |

## Quick diagnosis recipe

```bash
# 1. Does the function exist and answer?
tcb fn invoke aiProxy --params '{"action":"ping"}'

# 2. Does the gateway accept your key? (use a throwaway copy, then delete it)
curl -s "https://YOUR-ENV-ID.api.tcloudbasegateway.com/v1/functions/aiProxy" \
  -H "Authorization: Bearer YOUR-API-KEY" -H "content-type: application/json" \
  -d '{"action":"ping"}'

# 3. What does Magpie think of the plugin?
magpie plugin --json
m provider test cloudbase hy3   # inside the sandbox recipe from the README
```
