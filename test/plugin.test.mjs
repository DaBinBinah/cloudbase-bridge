/**
 * Sign-in, model discovery, options and rate-limit behaviour. The public
 * artifact Magpie loads is dist/plugin.js; dist/index.js keeps the internal
 * test surface. Chat translation and streaming are in direct.test.mjs.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as publicModule from "../dist/plugin.js";
import { CloudbaseBridge, _internal, PLUGIN_VERSION } from "../dist/index.js";

const KEY = "test-apikey-not-a-real-secret";
const FELL_BACK = Symbol.for("magpie.fellBack");
const WHY = Symbol.for("magpie.fellBackWhy");
const login = (envId, metadata = {}) => ({ type: "api", key: KEY, metadata: { envId, region: "cn", ...metadata } });

const reply = (content = "ok") => Response.json({
  id: "c1", object: "chat.completion", created: 1, model: "m",
  choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
  usage: { prompt_tokens: 9, completion_tokens: 5, total_tokens: 14 },
});
const fail = (status, code, headers = {}, requestId = "r1") => Response.json({ code, message: `upstream ${code}`, requestId }, { status, headers });
/** What the live API answers a request without messages for a model that is on. */
const noMessages = () => Response.json({ error: { type: "invalid_request_error", code: "400002", message: "messages invalid", param: "messages" } }, { status: 400 });

/** Mock upstream on globalThis.fetch; the handler gets the parsed body. */
function mock(handler) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const call = { url: String(url), headers: init.headers, body: JSON.parse(init.body) };
    calls.push(call);
    return handler(call.body, calls, init);
  };
  return { calls, restore() { globalThis.fetch = original; } };
}

/** CloudBase with the given models turned on. */
const environment = (on) => mock(({ model }) => on.includes(model) ? noMessages() : fail(403, "AI_MODEL_NOT_SUPPORTED"));

const chat = (overrides = {}) => ({ model: "hy4-flash", messages: [{ role: "user", content: "hi" }], ...overrides });
async function sender(auth, options = {}, input = {}) {
  const { fetch: bridge } = await (await CloudbaseBridge(input, options)).auth.loader(async () => auth);
  return (body = chat(), init = {}) => bridge("https://placeholder/v1/chat/completions", { method: "POST", body: JSON.stringify(body), ...init });
}

/* ---------------- module and sign-in ---------------- */

test("public entry exports only the plugin function; versions agree", async () => {
  assert.deepEqual(Object.keys(publicModule), ["CloudbaseBridge"]);
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, PLUGIN_VERSION);
  for (const text of Object.values(pkg.magpie.summary)) assert.ok(Buffer.byteLength(text) <= 300, "Magpie ignores longer summaries");
});

test("sign-in asks for the API address and the API Key, nothing else", async () => {
  const { auth } = await CloudbaseBridge();
  assert.equal(auth.methods.length, 1);
  assert.deepEqual(auth.methods[0].prompts.map(p => [p.key, p.type]), [["apiUrl", "text"], ["apiKey", "password"]]);
  const [address, key] = auth.methods[0].prompts;
  assert.equal(address.validate("https://my-env-1a2b.api.tcloudbasegateway.com/v1/ai/cloudbase"), undefined);
  assert.match(address.validate("https://api.openai.com/v1"), /环境 ID/);
  assert.equal(key.validate(KEY), undefined);
  assert.match(key.validate("  "), /API Key/);
});

test("the API address is read however it was pasted, and only for CloudBase hosts", () => {
  const cn = { envId: "my-env-1a2b", region: "cn" };
  for (const text of [
    "https://my-env-1a2b.api.tcloudbasegateway.com/v1/ai/cloudbase",
    " https://my-env-1a2b.api.tcloudbasegateway.com/v1/ai/cloudbase/chat/completions\n",
    "http://MY-ENV-1a2b.api.tcloudbasegateway.com/",
    "my-env-1a2b.api.tcloudbasegateway.com",
    "\"https://my-env-1a2b.api.tcloudbasegateway.com/v1\",",
    "my-env-1a2b",
  ]) assert.deepEqual(_internal.parseAddress(text), cn, text);
  assert.deepEqual(_internal.parseAddress("https://my-env-1a2b.api.intl.tcloudbasegateway.com/v1/ai/cloudbase"), { envId: "my-env-1a2b", region: "intl" });
  for (const text of [
    "", undefined, "ab", "https://api.tcloudbasegateway.com/v1", "https://evil.com/my-env.api.tcloudbasegateway.com",
    "https://my-env.api.tcloudbasegateway.com.evil.com", "https://my-env.api.tcloudbasegateway.com@evil.com/", "eyJhbGciOi.eyJhdWQi.c2ln",
  ]) assert.equal(_internal.parseAddress(text), null, String(text));
  assert.equal(_internal.cleanKey(" Bearer abc\n def \""), "abcdef");
});

test("authorize checks the pair and saves only the environment beside the key", async () => {
  const { auth, provider } = await CloudbaseBridge();
  const { authorize } = auth.methods[0];
  const gw = environment(["hy4-flash"]);
  try {
    const inputs = { apiUrl: "https://my-env-1a2b.api.tcloudbasegateway.com/v1/ai/cloudbase", apiKey: `Bearer ${KEY}\n` };
    const saved = await authorize(inputs);
    assert.deepEqual(saved, { type: "success", key: KEY, metadata: { envId: "my-env-1a2b", region: "cn", email: "my-env-1a2b" } });
    assert.equal(gw.calls[0].url, "https://my-env-1a2b.api.tcloudbasegateway.com/v1/ai/cloudbase/chat/completions");
    assert.equal(gw.calls[0].headers.authorization, `Bearer ${KEY}`);
    assert.deepEqual(gw.calls[0].body.messages, [], "the check generates nothing");
    assert.equal((await authorize({ apiUrl: "nope!", apiKey: KEY })).type, "failed");
    assert.equal((await authorize({ apiUrl: inputs.apiUrl })).type, "failed");
    // The saved login works as it is.
    assert.deepEqual(Object.keys(await provider.models({ models: {} }, { auth: { type: "api", ...saved } })), ["hy4-flash"]);
  } finally { gw.restore(); }
});

test("authorize names what is wrong; a model that is merely off does not block sign-in", async () => {
  const { authorize } = (await CloudbaseBridge()).auth.methods[0];
  const inputs = { apiUrl: "my-env-1a2b", apiKey: KEY };
  for (const [handler, error] of [
    [() => fail(401, "INVALID_CREDENTIALS"), /API Key 不对/],
    [() => fail(404, "INVALID_ENV"), /环境不存在/],
    [() => fail(500, "BUSY"), /500 BUSY/],
    [() => { throw new TypeError("offline"); }, /连不上云开发.*offline/],
  ]) {
    const gw = mock(handler);
    try {
      const result = await authorize(inputs);
      assert.equal(result.type, "failed");
      assert.match(result.error, error);
      assert.ok(!result.error.includes(KEY));
    } finally { gw.restore(); }
  }
  const off = environment([]);
  try { assert.equal((await authorize(inputs)).type, "success"); } finally { off.restore(); }
  const cancelled = mock((_b, _c, init) => { init.signal.throwIfAborted(); });
  try { await assert.rejects(authorize(inputs, { signal: AbortSignal.abort(new Error("cancelled")) }), /cancelled/); } finally { cancelled.restore(); }
});

test("logins saved by older versions, and plugin options, still resolve", () => {
  const of = (metadata, options) => {
    const cfg = _internal.resolveAccountConfig({ type: "api", key: KEY, metadata }, options);
    return cfg && _internal.directUrl(cfg);
  };
  const url = (env, intl = "") => `https://${env}.api.${intl}tcloudbasegateway.com/v1/ai/cloudbase/chat/completions`;
  assert.equal(of({ envId: "env-old", region: "cn", functionName: "aiProxy" }), url("env-old"));
  assert.equal(of({ envId: "env-old", region: "intl", functionName: "" }), url("env-old", "intl."));
  assert.equal(of({ apiUrl: url("env-raw") }), url("env-raw"), "hosts that save the answers themselves");
  assert.equal(of(undefined, { apiUrl: url("env-opt") }), url("env-opt"));
  assert.equal(of(undefined, { envId: "env-opt", region: "intl" }), url("env-opt", "intl."));
  assert.equal(of({ envId: "env-login" }, { envId: "env-opt" }), url("env-login"));
  assert.equal(of(undefined), null);
  assert.equal(_internal.resolveAccountConfig({ metadata: { envId: "env-a" } }), null);
  const cfg = _internal.resolveAccountConfig(login("env-a"), { timeoutMs: 5, maxConcurrency: 3, historyImages: 0 });
  assert.deepEqual([cfg.timeoutMs, cfg.maxConcurrency, cfg.historyImages, cfg.rateLimitMaxRetries], [150_000, 3, 0, 4]);
  const slots = maxConcurrency => _internal.resolveAccountConfig(login("env-a"), { maxConcurrency }).maxConcurrency;
  assert.deepEqual([undefined, 1, 2, 11].map(slots), [3, 1, 2, 3], "3 by default, 1 to 10 allowed");
});

test("loader gives nothing when not signed in", async () => {
  const { auth } = await CloudbaseBridge();
  assert.deepEqual(await auth.loader(async () => undefined), {});
  assert.deepEqual(await auth.loader(async () => { throw new Error("x"); }), {});
  assert.equal((await auth.loader(async () => login("env-a"))).baseURL, "https://env-a.api.tcloudbasegateway.com");
});

/* ---------------- models ---------------- */

/** The host's own model shape, as provider.models receives it. */
const hostModel = id => ({
  id, name: id, api: { id, url: "https://x", npm: "@ai-sdk/openai-compatible" }, status: "active",
  capabilities: { reasoning: false, toolcall: true, input: { text: true, image: true }, output: { text: true } },
  cost: { input: 1, output: 2, cache: { read: 3, write: 4 } }, limit: { context: 1, output: 1 }, options: { a: 1 }, headers: { b: "1" }, variants: {},
});

test("config declares the two default models and keeps the user's own provider entry", async () => {
  const hooks = await CloudbaseBridge();
  const cfg = {};
  await hooks.config(cfg);
  assert.deepEqual(Object.keys(cfg.provider.cloudbase.models), ["hy4-flash", "hy4"]);
  const own = { provider: { cloudbase: { name: "mine" } } };
  await hooks.config(own);
  assert.deepEqual(own.provider.cloudbase, { name: "mine" });
});

test("the model list is exactly what is turned on, in the host's shape", async () => {
  const { provider } = await CloudbaseBridge();
  const base = { "hy4-flash": hostModel("hy4-flash"), "hy4": hostModel("hy4") };
  const snapshot = structuredClone(base);
  const gw = environment(["hy4", "glm-5.3", "kimi-k2.8-preview"]);
  try {
    const models = await provider.models({ models: base }, { auth: login("env-list") });
    assert.deepEqual(Object.keys(models), ["hy4", "glm-5.3", "kimi-k2.8-preview"]);
    assert.equal(models[FELL_BACK], undefined);
    assert.deepEqual([models.hy4.variants, models.hy4.capabilities.reasoning], [{}, false], "thinking is off, so no levels are offered");
    const glm = models["glm-5.3"];
    assert.deepEqual([glm.id, glm.name, glm.api.id, glm.capabilities.input.image, glm.capabilities.reasoning], ["glm-5.3", "GLM-5.3", "glm-5.3", false, true]);
    assert.deepEqual([glm.cost, glm.options, glm.headers], [{ input: 0, output: 0, cache: { read: 0, write: 0 } }, {}, {}]);
    assert.deepEqual(models["kimi-k2.8-preview"].variants, {});
    assert.deepEqual(base, snapshot, "the host's list is not mutated");
    assert.equal(gw.calls.length, Object.keys(_internal.MODEL_CATALOG).length, "one check per model");
    assert.ok(gw.calls.every(c => c.body.messages.length === 0));
  } finally { gw.restore(); }
});

test("the thinking switch reaches requests and the model list", async () => {
  const run = async (options, input) => {
    const auth = login("env-think");
    const list = environment(["hy4"]);
    let models;
    const stale = { ...hostModel("hy4"), variants: { high: { reasoningEffort: "high" } } };
    try { models = await (await CloudbaseBridge(input, options)).provider.models({ models: { hy4: stale } }, { auth }); } finally { list.restore(); }
    const send = await sender(auth, options, input);
    const gw = mock(() => reply());
    try {
      await send(chat({ model: "hy4", reasoning_effort: "low" }));
      return [gw.calls[0].body.thinking.type, Object.keys(models.hy4.variants)];
    } finally { gw.restore(); }
  };
  const off = ["disabled", []];
  const on = ["enabled", ["none", "low", "high"]];
  const panel = value => ({ magpie: { option: (_provider, key) => key === "thinking" ? value : undefined } });
  assert.deepEqual(await run(), off);
  assert.deepEqual(await run({ thinking: true }), on);
  assert.deepEqual(await run({}, panel(true)), on);
  assert.deepEqual(await run({ thinking: true }, panel(false)), off, "the panel switch wins");
});

test("a list that cannot be read keeps the host's one and says why", async () => {
  const { provider } = await CloudbaseBridge();
  const base = { "hy4-flash": hostModel("hy4-flash") };
  for (const [handler, why, calls] of [
    [() => fail(401, "INVALID_CREDENTIALS"), /API Key 不对/, 1],
    [() => { throw new TypeError("offline"); }, /连不上/, 1],
    [() => fail(403, "AI_MODEL_NOT_SUPPORTED"), /套餐抵扣/, Object.keys(_internal.MODEL_CATALOG).length],
  ]) {
    const gw = mock(handler);
    try {
      const kept = await provider.models({ models: base }, { auth: login("env-kept") });
      assert.deepEqual(Object.keys(kept), ["hy4-flash"]);
      assert.equal(kept[FELL_BACK], true);
      assert.match(kept[WHY], why);
      assert.equal(gw.calls.length, calls);
    } finally { gw.restore(); }
  }
  assert.equal(await provider.models({ models: base }, {}), base, "not signed in");
});

test("one failed check neither hides a default model nor invents another", async () => {
  const { provider } = await CloudbaseBridge();
  const gw = mock(({ model }) => model === "hy4-flash" ? noMessages() : model === "hy4" || model === "glm-5.4" ? fail(503, "BUSY") : fail(403, "AI_CHANNEL_NOT_ALLOWED"));
  try {
    assert.deepEqual(Object.keys(await provider.models({ models: {} }, { auth: login("env-partial") })), ["hy4-flash", "hy4"]);
  } finally { gw.restore(); }
});

test("provider prefixes are stripped; models missing from the catalog are forwarded", async () => {
  assert.equal(_internal.normalizeModel("cloudbase/cloudbase-plugin/hy4"), "hy4");
  assert.equal(_internal.normalizeModel("cloudbase/deepseek/deepseek-flash"), "deepseek/deepseek-flash");
  assert.equal(_internal.normalizeModel("cloudbase/"), null);
  const send = await sender(login("env-forward"));
  const gw = mock(() => reply());
  try {
    assert.equal((await send(chat({ model: "cloudbase/brand-new-model" }))).status, 200);
    assert.equal(gw.calls[0].body.model, "brand-new-model");
  } finally { gw.restore(); }
});

/* ---------------- requests ---------------- */

test("malformed requests are answered locally", async () => {
  const { fetch: bridge } = await (await CloudbaseBridge()).auth.loader(async () => login("env-local"));
  const gw = mock(() => reply());
  try {
    assert.equal((await bridge("https://x", { method: "GET" })).status, 405);
    assert.equal((await bridge("https://x", { method: "POST", body: "{" })).status, 400);
    assert.equal((await bridge("https://x", { method: "POST", body: "{}" })).status, 400);
    assert.equal(gw.calls.length, 0);
  } finally { gw.restore(); }
});

test("the size limit counts UTF-8 bytes", async () => {
  const send = await sender(login("env-size"));
  const content = "好".repeat(_internal.MAX_BODY_BYTES / 2);
  const res = await send(chat({ messages: [{ role: "user", content }] }));
  assert.equal(res.status, 413);
  assert.equal((await res.json()).error.code, "PAYLOAD_TOO_LARGE");
});

test("trimHistoryImages keeps human images and only the newest tool screenshots", async () => {
  const shot = n => ({ role: "user", content: [{ type: "text", text: `shot ${n}` }, { type: "image_url", image_url: { url: `data:image/png;base64,${n}` } }] });
  const step = n => [{ role: "assistant", content: null, tool_calls: [{ id: `c${n}`, type: "function", function: { name: "read", arguments: "{}" } }] }, { role: "tool", tool_call_id: `c${n}`, content: "ok" }, shot(n)];
  const human = shot(0);
  const messages = [{ role: "system", content: "s" }, human, ...[1, 2, 3, 4].flatMap(step)];
  const snapshot = structuredClone(messages);
  const { messages: out, dropped } = _internal.trimHistoryImages(messages, 2);
  assert.equal(dropped, 2);
  assert.deepEqual(messages, snapshot, "input must not be mutated");
  assert.equal(out[1], human);
  assert.deepEqual(out.filter(m => m.role === "user").slice(1).map(m => m.content[1].type), ["text", "text", "image_url", "image_url"]);
  assert.equal(out[4].content[1].text, _internal.OMITTED_IMAGE_NOTE);
  assert.equal(_internal.trimHistoryImages(messages, 0).messages, messages, "0 disables trimming");
  const later = [...messages, { role: "assistant", content: "done" }, shot(9)];
  assert.equal(_internal.trimHistoryImages(later, 1).messages.at(-1), later.at(-1), "a human's new image stays");

  const gw = mock(() => reply());
  try {
    await (await sender(login("env-trim")))(chat({ messages }));
    assert.equal(JSON.stringify(gw.calls[0].body).match(/"image_url":\{/g).length, 3);
  } finally { gw.restore(); }
});

test("more than 128 tools are trimmed, keeping the forced and already-used ones", async () => {
  const send = await sender(login("env-tools"));
  const tool = name => ({ type: "function", function: { name, parameters: { type: "object", properties: {} } } });
  const tools = [{ type: "custom", name: "apply_patch" }, ...Array.from({ length: 150 }, (_, i) => tool(`t${i}`)), tool("t0")];
  const messages = [
    { role: "user", content: "hi" },
    { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "t140", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "c1", content: "done" },
  ];
  const gw = mock(() => reply());
  try {
    const tool_choice = { type: "function", function: { name: "t149" } };
    await send(chat({ tools, tool_choice, messages }));
    const names = gw.calls[0].body.tools.map(t => t.function.name);
    assert.equal(new Set(names).size, 128);
    assert.ok(names.includes("t149") && names.includes("t140"));
    assert.deepEqual(names.slice(0, 3), ["t0", "t1", "t2"], "original order is kept");
    assert.deepEqual(gw.calls[0].body.tool_choice, tool_choice);
    await send(chat({ tools: [tools[0]], tool_choice: "auto" }));
    assert.deepEqual([gw.calls[1].body.tools, gw.calls[1].body.tool_choice], [undefined, undefined]);
  } finally { gw.restore(); }
});

test("a one-shot reply to a streaming request becomes SSE; cut-off tool calls are dropped", async () => {
  const send = await sender(login("env-sse"));
  const call = (id, args) => ({ id, type: "function", function: { name: "write", arguments: args } });
  const gw = mock(() => Response.json({ choices: [{ message: { content: "鹈鹕", reasoning_content: "想", tool_calls: [call("a", "{}"), call("b", "{\"x\":")] }, finish_reason: "length" }] }));
  try {
    const text = await (await send(chat({ stream: true }))).text();
    const frames = text.split("\n\n").filter(l => l.startsWith("data: {")).map(l => JSON.parse(l.slice(6)));
    assert.equal(frames.map(f => f.choices[0].delta.content ?? "").join(""), "鹈鹕");
    assert.equal(frames.map(f => f.choices[0].delta.reasoning_content ?? "").join(""), "想");
    assert.deepEqual(frames.flatMap(f => f.choices[0].delta.tool_calls ?? []).map(c => c.id), ["a"]);
    assert.equal(frames.at(-1).choices[0].finish_reason, "length");
    assert.ok(text.endsWith("data: [DONE]\n\n"));
  } finally { gw.restore(); }
});

test("timeouts are 504, network failures 502, and an agent abort rejects", async () => {
  const hang = (_b, _c, init) => new Promise((_r, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true }));
  const slow = mock(hang);
  try {
    const send = await sender(login("env-timeout"), { timeoutMs: 250 });
    const res = await send();
    assert.equal(res.status, 504);
    assert.equal((await res.json()).error.code, "INVOKE_TIMEOUT");
    const agent = new AbortController();
    const pending = send(chat(), { signal: agent.signal });
    agent.abort(new Error("user stopped"));
    await assert.rejects(pending, /user stopped/);
  } finally { slow.restore(); }
  const down = mock(() => { throw new Error("ECONNREFUSED"); });
  try {
    const res = await (await sender(login("env-down")))();
    assert.equal(res.status, 502);
    assert.equal((await res.json()).error.code, "NETWORK_ERROR");
  } finally { down.restore(); }
});

test("neither logs nor errors contain the API Key or message content", async () => {
  const logs = [];
  const send = await sender(login("env-secret"), {}, { client: { app: { log: async e => { logs.push(e); } } } });
  const gw = mock(() => fail(401, "INVALID_CREDENTIALS"));
  try {
    const res = await send(chat({ messages: [{ role: "user", content: "SECRET-CONTENT" }] }));
    const seen = JSON.stringify(logs) + await res.text();
    assert.ok(logs.length > 0);
    assert.ok(!seen.includes(KEY) && !seen.includes("SECRET-CONTENT"));
  } finally { gw.restore(); }
});

/* ---------------- queue and rate limits ---------------- */

test("one environment runs three requests at once by default, or as many as set", async () => {
  let inFlight = 0, peak = 0;
  const gw = mock(async () => {
    peak = Math.max(peak, ++inFlight);
    await new Promise(r => setTimeout(r, 20));
    inFlight -= 1;
    return reply();
  });
  try {
    for (const [env, options, expected] of [["env-default", {}, 3], ["env-serial", { maxConcurrency: 1 }, 1]]) {
      const send = await sender(login(env), options);
      peak = 0;
      assert.deepEqual((await Promise.all(Array.from({ length: 5 }, () => send()))).map(r => r.status), [200, 200, 200, 200, 200]);
      assert.equal(peak, expected, env);
    }
  } finally { gw.restore(); }
});

test("requests that wait too long for a slot fail fast and are never sent", async () => {
  const send = await sender(login("env-queue"), { queueTimeoutMs: 50, maxConcurrency: 1 });
  const gw = mock(async () => { await new Promise(r => setTimeout(r, 200)); return reply(); });
  try {
    const slow = send();
    const waited = await send();
    assert.equal(waited.status, 429);
    assert.equal(waited.headers.get("retry-after"), "10");
    assert.equal((await waited.json()).error.code, "LOCAL_QUEUE_BUSY");
    assert.equal((await slow).status, 200);
    assert.equal(gw.calls.length, 1);
    assert.equal((await send()).status, 200, "the queue recovers");
  } finally { gw.restore(); }
});

test("backoff is about 1, 2, 4, 8 s; an exhausted quota is not retried", async () => {
  for (const [attempt, ms] of [1000, 2000, 4000, 8000].entries()) {
    const delay = _internal.computeBackoffMs(attempt, 1000);
    assert.ok(delay >= ms * 0.85 && delay <= ms * 1.15);
  }
  const gw = mock(() => fail(429, "EXCEED_TOKEN_QUOTA_LIMIT"));
  try {
    assert.equal((await (await sender(login("env-quota")))()).status, 429);
    assert.equal(gw.calls.length, 1);
  } finally { gw.restore(); }
});

test("a waiting retry lets other models through", async () => {
  const send = await sender(login("env-backoff"), { rateLimitMaxRetries: 1, rateLimitBaseDelayMs: 120 });
  let first = true;
  const order = [];
  const gw = mock(({ model }) => {
    const limited = model === "hy4-flash" && first;
    if (limited) first = false;
    order.push(`${model}:${limited ? 429 : 200}`);
    return limited ? fail(429, "RATE_LIMITED") : reply();
  });
  try {
    const waiting = send();
    await new Promise(r => setTimeout(r, 20));
    assert.equal((await send(chat({ model: "glm-5.4" }))).status, 200);
    assert.equal((await waiting).status, 200);
    assert.deepEqual(order, ["hy4-flash:429", "glm-5.4:200", "hy4-flash:200"]);
  } finally { gw.restore(); }
});

test("a long Retry-After is passed on and shared by later requests, per environment and model", async () => {
  let now = Date.now();
  const realNow = Date.now;
  Date.now = () => now;
  const gw = mock((_body, calls) => calls.length === 1 ? fail(429, "EXCEED_CONCURRENT_REQUEST_LIMIT", { "Retry-After": "60", "X-Private": "1" }, "upstream-id") : reply());
  try {
    const send = await sender(login("env-cool"), { maxConcurrency: 1 });
    const again = await sender(login("env-cool"), { maxConcurrency: 1 });
    const other = await sender(login("env-cool-other"));
    const [first, second] = await Promise.all([send(), again()]);
    assert.deepEqual([first.status, first.headers.get("retry-after"), first.headers.get("x-private")], [429, "60", null]);
    assert.equal((await first.json()).error.requestId, "upstream-id");
    assert.deepEqual([second.status, second.headers.get("retry-after")], [429, "60"]);
    assert.equal((await second.json()).error.code, "LOCAL_RATE_LIMIT_COOLDOWN");
    assert.equal(gw.calls.length, 1);
    assert.equal((await other()).status, 200);
    assert.equal((await send(chat({ model: "glm-5.4" }))).status, 200);
    now += 60_000;
    assert.equal((await send()).status, 200);
  } finally { Date.now = realNow; gw.restore(); }
});

test("a wait longer than the request's budget returns the 429; malformed hints are ignored", async () => {
  const gw = mock(() => fail(429, "RATE_LIMITED", { "Retry-After": "1" }));
  try {
    assert.equal((await (await sender(login("env-budget"), { timeoutMs: 250 }))()).headers.get("retry-after"), "1");
    assert.equal(gw.calls.length, 1);
  } finally { gw.restore(); }
  for (const hint of ["-1", "not-a-date", "Mon, 1"]) {
    const bad = mock(() => fail(429, "RATE_LIMITED", { "Retry-After": hint }));
    try {
      const res = await (await sender(login("env-hint"), { rateLimitMaxRetries: 1, rateLimitBaseDelayMs: 0 }))();
      assert.equal(res.headers.get("retry-after"), null);
      assert.equal(bad.calls.length, 2);
    } finally { bad.restore(); }
  }
});

test("hy4 moves to hy4-flash after two 429s, unless switched off or not available", async () => {
  const run = async (env, options, { on, input, flash = () => reply() } = {}) => {
    const auth = login(env);
    if (on) {
      const list = environment(on);
      try { await (await CloudbaseBridge()).provider.models({ models: {} }, { auth }); } finally { list.restore(); }
    }
    const send = await sender(auth, { rateLimitBaseDelayMs: 1, rateLimitMaxRetries: 2, ...options }, input);
    const gw = mock(({ model }) => model === "hy4" ? fail(429, "RATE_LIMITED") : flash());
    try {
      const res = await send(chat({ model: "cloudbase/hy4" }));
      return { status: res.status, body: await res.json(), models: gw.calls.map(c => c.body.model) };
    } finally { gw.restore(); }
  };
  const moved = await run("env-sib-1");
  assert.deepEqual([moved.status, moved.body.model, moved.models], [200, "cloudbase/hy4", ["hy4", "hy4", "hy4-flash"]]);
  for (const stays of [
    await run("env-sib-2", { rate_limit_fallback: false }),
    await run("env-sib-3", {}, { input: { magpie: { option: () => false } } }),
    await run("env-sib-4", {}, { on: ["hy4"] }),
  ]) assert.deepEqual([stays.status, stays.models], [429, ["hy4", "hy4", "hy4"]]);
  const missing = await run("env-sib-5", {}, { flash: () => fail(403, "AI_MODEL_NOT_SUPPORTED") });
  assert.deepEqual([missing.status, missing.body.error.code], [429, "RATE_LIMITED"], "the original error is reported");
});

/* ---------------- resource points ---------------- */

/** Tencent Cloud's management API as it answered on 2026-12-29. */
function billing(overrides = {}) {
  const answers = {
    DescribeEnvAccountCircle: { StartTime: "2026-12-20 19:41:40", EndTime: "2027-01-20 23:59:59" },
    DescribeBillingInfo: { EnvBillingInfoList: [{ EnvId: overrides.env, PackageId: "baas_personal", PackageName: "个人版", IsAutoRenew: true, ExpireTime: "2027-06-20 23:59:59", EnableOverrun: false }] },
    DescribeCreditsUsage: { DeductValue: 25.44, PackageDeductValue: 0, ReportValue: 0 },
    DescribeBaasPackageList: { PackageList: [{ PackageName: "baas_personal", ResourceLimit: JSON.stringify({ Credits: { MaxSize: "40000" } }) }] },
    ...overrides.answers,
  };
  return mock((body, calls, init) => {
    if (calls.at(-1).url.endsWith("/capi/credential")) {
      return overrides.credential?.() ?? Response.json({ code: 0, data: { TmpSecretId: "tmp-id", TmpSecretKey: "tmp-secret", Token: "tmp-token", ExpiredTime: Date.now() / 1000 + 1800 } });
    }
    const Response_ = answers[init.headers["x-tc-action"]];
    return Response.json({ Response: { RequestId: "q", ...Response_ } });
  });
}
const readUsage = async (auth, options) => (await CloudbaseBridge({}, options)).auth.usage(async () => auth);

test("usage shows this cycle's points against the plan, with signed reads only", async () => {
  const gw = billing({ env: "env-usage" });
  try {
    assert.deepEqual(await readUsage(login("env-usage")), {
      plan: "个人版", until: "2027-06-20T23:59:59+08:00", renew: "auto",
      windows: [{
        name: "资源点", amount: 25.44, limit: 40000, unit: "credits", display: "25.44 / 40,000",
        startsAt: "2026-12-20T19:41:40+08:00", resetsAt: "2027-01-20T23:59:59+08:00", span: 2_693_899, aside: false,
      }],
    });
    const [exchange, ...reads] = gw.calls;
    assert.equal(exchange.url, "https://env-usage.ap-shanghai.tcb-api.tencentcloudapi.com/capi/credential");
    assert.equal(reads.length, 4);
    for (const { url, headers } of reads) {
      assert.equal(url, "https://tcb.tencentcloudapi.com/");
      assert.match(headers["x-tc-action"], /^Describe/);
      assert.match(headers.authorization, /^TC3-HMAC-SHA256 Credential=tmp-id\/\d{4}-\d\d-\d\d\/tcb\/tc3_request, SignedHeaders=content-type;host, Signature=[0-9a-f]{64}$/);
      assert.ok(!JSON.stringify(headers).includes(KEY), "the API Key goes to the exchange only");
    }
    await readUsage(login("env-usage"));
    assert.equal(gw.calls.filter(c => c.url.endsWith("/credential")).length, 1, "the credential is reused");
  } finally { gw.restore(); }
});

test("usage: packs and pay-as-you-go keep the account in use; a missing total still shows the spend", async () => {
  const over = billing({ env: "env-pack", answers: { DescribeCreditsUsage: { DeductValue: 40000, PackageDeductValue: 120.5, ReportValue: 3 } } });
  try {
    const [w] = (await readUsage(login("env-pack"))).windows;
    assert.deepEqual([w.display, w.aside], ["40,000 / 40,000 · 资源包 120.5 · 按量 3", true]);
  } finally { over.restore(); }
  const noTotal = billing({ env: "env-total", answers: { DescribeBaasPackageList: { Error: { Code: "X" } } } });
  try {
    const [w] = (await readUsage(login("env-total"))).windows;
    assert.deepEqual([w.display, w.limit, w.amount], ["已用 25.44", undefined, undefined]);
  } finally { noTotal.restore(); }
});

test("usage that cannot be read says so and keeps the sign-in", async () => {
  for (const [env, setup, why] of [
    ["env-u1", { credential: () => Response.json({ code: "INVALID", message: "key deleted" }) }, /key deleted/],
    ["env-u2", { credential: () => { throw new TypeError("offline"); } }, /offline/],
    ["env-u3", { answers: { DescribeCreditsUsage: { Error: { Code: "AuthFailure" } } } }, /DescribeCreditsUsage: AuthFailure/],
  ]) {
    const gw = billing({ env, ...setup });
    try {
      const result = await readUsage(login(env));
      assert.deepEqual([result.windows, result.signIn], [[], "kept"]);
      assert.match(result.error, why);
      assert.ok(!result.error.includes(KEY));
    } finally { gw.restore(); }
  }
  const gw = billing();
  try {
    assert.match((await readUsage(login("env-u4", { region: "intl" }))).error, /国际站/);
    assert.deepEqual(await readUsage(undefined), { windows: [] });
    assert.equal(gw.calls.length, 0);
  } finally { gw.restore(); }
});
