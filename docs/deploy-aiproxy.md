# Deploy aiProxy (detailed guide)

> **Since plugin 0.3.0, chat does not need this function.** The plugin calls the CloudBase AI API directly. This page is only for people who turn on **Chat through the cloud function** or connect their own image provider.

The canonical, self-contained deployment guide lives with the function:
**[`cloudfunctions/aiProxy/README.md`](../cloudfunctions/aiProxy/README.md)**
(console upload + CLI + verification + security notes). This page is the
short version plus the checklist of things people commonly get wrong.

## TL;DR

For chat **and** optional image generation, upload the [unified ZIP](https://github.com/DaBinBinah/cloudbase-bridge/releases/download/v0.2.15/aiProxy-unified-with-deps.zip) as an event function (`index.main`, Node.js 20, dependencies already bundled). A `ping` should advertise `reasoningLevels` and `capabilities.generateImage: true`; `{"action":"checkImage"}` tests the image SDK without generating.

The CLI procedure below deploys **only chat and image input**. Do not run it over a unified deployment.

```bash
# from the repository root
cp cloudbaserc.example.json cloudbaserc.json     # then set "envId"
tcb login
tcb fn deploy aiProxy --force                    # Event Function — no --httpFn
tcb fn invoke aiProxy --params '{"action":"ping"}'
# expect: {"ok":true,"service":"aiProxy","version":"1.3.3","env":"<your-env>","models":[...]}
```

## Checklist

| Item | Value | Why |
| --- | --- | --- |
| Function type | **Event Function** (`exports.main`) | The plugin invokes it through the function-invocation endpoint, not HTTP triggers |
| Runtime | `Nodejs18.15`+ (locked after creation) | `@cloudbase/node-sdk` AI features need ≥ 3.16 |
| Timeout | **120 s** | One-shot generation runs inside one invocation; the 20 s default truncates |
| Memory | 256 MB | Ample for validation + one SDK call |
| Dependencies | `installDependency: true` (or zip `node_modules`) | Platform installs `@cloudbase/node-sdk@^3.16.0`; don't do both |
| Entry | `index.main` | Matches `exports.main(event, context)` |
| Env vars | none required (`TCB_ENV` is runtime-injected); optional `AI_PROXY_ALLOWED_MODELS` | No personal environment id is baked into the code |
| Same environment | The API Key used by the plugin must belong to **this environment** | Gateway URL is derived from the login envId |

## After deploying

1. In Magpie: `magpie plugin add …` + `magpie plugin login cloudbase`
   (env ID = this environment).
2. `magpie provider test cloudbase` — one tiny round-trip.
3. The provider model list now reflects the function's allowlist (via
   `{"action":"ping"}`).

If anything fails, match the error code against
[`docs/troubleshooting.md`](troubleshooting.md).
