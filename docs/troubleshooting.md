# Troubleshooting

Errors come back as OpenAI-style `{ error: { message, type, code, requestId } }`. They never contain your API Key or conversation; keep the `requestId` for a support ticket.

This page covers plugin 0.4.0 and later. For the cloud-function route of older versions, see [the 0.3.0 page](https://github.com/DaBinBinah/cloudbase-bridge/blob/v0.3.0/docs/troubleshooting.md).

## Sign-in fails

| Message | What to do |
| --- | --- |
| API 地址里的环境不存在 (the environment does not exist) | Copy the address from the CloudBase console again. It looks like `https://YOUR-ENV-ID.api.tcloudbasegateway.com/v1/ai/cloudbase` |
| API Key 不对 (the key is wrong) | Create a **server-side** key under [Environment settings → API Key](https://tcb.cloud.tencent.com/dev?#/identity/token-management), in the same environment as the address |
| 连不上云开发 (could not reach CloudBase) | Check your network and the proxy Magpie uses |

## A model is missing, or answers `AI_CHANNEL_NOT_ALLOWED` / `AI_MODEL_NOT_SUPPORTED`

Plan deduction (套餐抵扣) is off for it. In the console, open AI → 生文模型, turn it on, wait up to 5 minutes, then refresh models in Magpie. If the switch cannot be turned on, your plan does not cover that model.

Since 2026-12-24, calls from Magpie [cannot use the growth-plan gift quota](https://docs.cloudbase.net/ai/ai-inspire-plan-usage-governance); they use plan resource points.

## HTTP 401 while chatting

The key was deleted, replaced, or belongs to another environment. Sign in again. If a key may have leaked, replace it in the console first.

## HTTP 429

- `EXCEED_TOKEN_QUOTA_LIMIT`, `EXCEED_QUOTA`: the plan's points are used up. Check the balance in the console.
- `EXCEED_CONCURRENT_REQUEST_LIMIT` and other limits: the plugin retries four times, or waits as long as CloudBase asks. Three requests at once were not rate-limited on the personal plan in testing; if you see this often, lower `maxConcurrency` to 1, and remember that other programs using the same environment count too.
- `LOCAL_RATE_LIMIT_COOLDOWN`: CloudBase asked for a pause that has not passed yet; the request was not sent.
- `LOCAL_QUEUE_BUSY`: the request waited 90 s for earlier ones and was not sent. Change the limit with `queueTimeoutMs`.
- Large requests are limited more often. Compact the conversation or start a new session when it passes about 100k tokens.

## Timeouts and broken replies

- `INVOKE_TIMEOUT` (504): nothing arrived for 150 s. Retry, or raise `timeoutMs`. A long reply that keeps arriving is never cut off.
- `NETWORK_ERROR` (502): the connection failed. Check the network and proxy.

## `PAYLOAD_TOO_LARGE` (413)

A request can be about 13 MB, images included. Start a new session or continue from an earlier message; a session already over the limit cannot compact itself.

## Check the address and key without Magpie

```bash
curl -s "https://YOUR-ENV-ID.api.tcloudbasegateway.com/v1/ai/cloudbase/chat/completions" \
  -H "Authorization: Bearer YOUR-API-KEY" -H "content-type: application/json" \
  -d '{"model":"hy4-flash","messages":[{"role":"user","content":"hi"}]}'
```
