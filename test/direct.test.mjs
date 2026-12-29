/** Chat requests against a mock of the CloudBase AI API. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { CloudbaseBridge, _internal } from "../dist/index.js";

const KEY = "sk-direct-test-key";
const URL_CHAT = envId => `https://${envId}.api.tcloudbasegateway.com/v1/ai/cloudbase/chat/completions`;
let n = 0;

/** Plugin fetch against a mock upstream; every test gets its own environment (queue). */
async function setup(handler, options = {}) {
  const envId = `env-direct-${++n}`;
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body), signal: init.signal });
    return handler(calls.length, init);
  };
  const logs = [];
  const hooks = await CloudbaseBridge({ client: { app: { log: async e => { logs.push(e); } } } }, { rateLimitBaseDelayMs: 1, ...options });
  const auth = { type: "api", key: KEY, metadata: { envId, region: "cn" } };
  const { fetch: bridge } = await hooks.auth.loader(async () => auth);
  const send = (body, init = {}) => bridge("https://placeholder/v1/chat/completions", {
    method: "POST", ...init,
    body: JSON.stringify({ model: "cloudbase/hy4-flash", messages: [{ role: "user", content: "hi" }], ...body }),
  });
  return { envId, calls, logs, hooks, auth, send, restore: () => { globalThis.fetch = original; } };
}

const completion = (message = { role: "assistant", content: "你好" }, finish_reason = "stop") => Response.json({
  id: "c1", object: "chat.completion", created: 1, model: "hy4-flash",
  choices: [{ index: 0, message, finish_reason }],
  usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7, prompt_tokens_details: { cached_tokens: 3 } },
});
const frame = (delta, finish_reason = null, extra = {}) =>
  `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "hy4-flash", choices: [{ index: 0, delta, finish_reason }], ...extra })}\n\n`;
const sse = body => new Response(body, { headers: { "content-type": "text/event-stream" } });
const failure = (status, code, message = "x") => Response.json({ code, message, requestId: "r1" }, { status });
/** A stream the test feeds by hand. */
function manual() {
  let controller;
  const body = new ReadableStream({ start(c) { controller = c; } });
  const enc = new TextEncoder();
  return { response: sse(body), push: t => controller.enqueue(typeof t === "string" ? enc.encode(t) : t), close: () => controller.close(), fail: e => controller.error(e) };
}
const tick = (ms = 5) => new Promise(r => setTimeout(r, ms));

test("direct: one call to the AI API; usage details survive", async () => {
  const t = await setup(() => completion());
  try {
    const res = await t.send({ reasoning_effort: "high", temperature: 0.5, top_p: 0.9, max_completion_tokens: 100 });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.model, "cloudbase/hy4-flash");
    assert.equal(json.choices[0].message.content, "你好");
    assert.equal(json.usage.prompt_tokens_details.cached_tokens, 3);
    assert.equal(t.calls.length, 1);
    assert.equal(t.calls[0].url, URL_CHAT(t.envId));
    assert.equal(t.calls[0].headers.authorization, `Bearer ${KEY}`);
    assert.deepEqual(t.calls[0].body, {
      model: "hy4-flash", messages: [{ role: "user", content: "hi" }], stream: false,
      temperature: 0.5, top_p: 0.9, max_tokens: 100, thinking: { type: "disabled" },
    });
    assert.ok(!JSON.stringify(t.logs).includes(KEY));
  } finally { t.restore(); }
});

test("direct: messages, tools and thinking are translated for the API", () => {
  const tools = [{ type: "function", function: { name: "read", parameters: { type: "object" } } }];
  const calls = [{ id: "a", type: "function", function: { name: "read", arguments: "{}" } }];
  const image = { type: "image_url", image_url: { url: "data:image/png;base64,AA==" } };
  const messages = [
    { role: "developer", content: [{ type: "text", text: "a" }, { type: "text", text: "b" }], cache_control: 1 },
    { role: "user", content: [{ type: "text", text: "see" }, image] },
    { role: "assistant", content: null, tool_calls: calls, reasoning_content: "think" },
    { role: "tool", tool_call_id: "a", content: [{ type: "text", text: "ok" }] },
  ];
  const body = _internal.buildDirectBody({ messages, stream: true, tools, tool_choice: "auto", thinking: { type: "disabled" } }, "hy4", messages);
  assert.deepEqual(body.messages, [
    { role: "system", content: "a\nb" },
    { role: "user", content: [{ type: "text", text: "see" }, image] },
    { role: "assistant", content: "", tool_calls: calls, reasoning_content: "think" },
    { role: "tool", content: "ok", tool_call_id: "a" },
  ]);
  assert.deepEqual([body.tools, body.tool_choice, body.thinking, body.stream_options], [tools, "auto", { type: "disabled" }, { include_usage: true }]);
  const effort = (e, model = "hy4-flash") => { const b = _internal.buildDirectBody({ messages, reasoning_effort: e }, model, messages, true); return [b.thinking?.type, b.reasoning_effort]; };
  assert.deepEqual(effort("none"), ["disabled", undefined]);
  assert.deepEqual(effort("minimal"), ["enabled", "low"]);
  assert.deepEqual(effort("medium"), ["enabled", "high"]);
  assert.deepEqual(effort("max"), ["enabled", "high"]);
  assert.deepEqual(effort("max", "deepseek-v4.1-flash-1214"), ["enabled", "max"]);
  assert.deepEqual(effort("medium", "step-5"), ["enabled", "medium"]);
  assert.deepEqual(effort("none", "glm-5.4"), [undefined, undefined], "GLM cannot turn thinking off");
  assert.deepEqual(effort("high", "some-new-model"), [undefined, undefined]);
  assert.deepEqual(effort(undefined), [undefined, undefined]);
});

test("direct: thinking stays off unless allowed, for every model that can skip it", () => {
  const messages = [{ role: "user", content: "hi" }];
  const sent = (model, extra = {}) => { const b = _internal.buildDirectBody({ messages, ...extra }, model); return [b.thinking?.type, b.reasoning_effort]; };
  for (const [model, { levels }] of Object.entries(_internal.MODEL_CATALOG)) {
    if (!levels.includes("none")) continue;
    for (const extra of [{}, { reasoning_effort: "high" }, { thinking: { type: "enabled" } }]) assert.deepEqual(sent(model, extra), ["disabled", undefined], model);
  }
  assert.deepEqual(sent("glm-5.4", { reasoning_effort: "high" }), ["enabled", "high"], "cannot be turned off, so the level is kept");
  assert.deepEqual(sent("kimi-k3"), [undefined, undefined]);
  assert.deepEqual(sent("some-new-model"), [undefined, undefined]);
});

test("direct: tokens reach the agent before the reply is finished", async () => {
  const up = manual();
  const t = await setup(() => up.response);
  try {
    const res = await t.send({ stream: true });
    assert.match(res.headers.get("content-type"), /event-stream/);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    up.push(frame({ role: "assistant", content: "第一" }));
    const first = dec.decode((await reader.read()).value);
    assert.match(first, /第一/);
    assert.match(first, /"model":"cloudbase\/hy4-flash"/);
    // A frame split inside a multi-byte character, with CRLF line ends.
    const bytes = new TextEncoder().encode(frame({ content: "鹈鹕" }).replaceAll("\n", "\r\n"));
    const cut = bytes.indexOf(0xe9) + 1;
    up.push(bytes.slice(0, cut)); up.push(bytes.slice(cut));
    up.push(frame({}, "stop", { usage: { total_tokens: 9 } }) + "data: [DONE]\n\n");
    up.close();
    let rest = "";
    for (;;) { const { done, value } = await reader.read(); if (done) break; rest += dec.decode(value, { stream: true }); }
    assert.match(rest, /鹈鹕/);
    assert.equal(rest.match(/\[DONE\]/g).length, 1);
    assert.ok(t.logs.some(l => /tokens=9/.test(l.message)));
  } finally { t.restore(); }
});

test("direct: the slot stays taken until the stream ends, is cancelled or goes silent", async () => {
  for (const how of ["end", "cancel", "silent", "abort"]) {
    const up = manual();
    const agent = new AbortController();
    const t = await setup(i => i === 1 ? up.response : completion(), { maxConcurrency: 1, ...(how === "silent" ? { timeoutMs: 250 } : {}) });
    try {
      const first = await t.send({ stream: true }, { signal: agent.signal });
      const second = t.send({});
      await tick(20);
      assert.equal(t.calls.length, 1, `${how}: second request must wait`);
      if (how === "end") { up.push(frame({ content: "x" }, "stop") + "data: [DONE]\n\n"); up.close(); await first.text(); }
      if (how === "cancel") await first.body.cancel();
      if (how === "abort") agent.abort();
      assert.equal((await second).status, 200, how);
      assert.equal(t.calls.length, 2);
    } finally { t.restore(); }
  }
});

test("direct: a connection lost mid-reply is an error, a missing [DONE] is not", async () => {
  const cutOff = await setup(() => sse(frame({ content: "half" })));
  try { await assert.rejects(async () => (await cutOff.send({ stream: true })).text()); } finally { cutOff.restore(); }
  const noDone = await setup(() => sse(frame({ content: "all" }, "stop")));
  try { assert.match(await (await noDone.send({ stream: true })).text(), /all[\s\S]*data: \[DONE\]/); } finally { noDone.restore(); }
});

test("direct: errors keep the right status and a useful message", async () => {
  for (const [reply, status, pattern] of [
    [() => failure(403, "AI_CHANNEL_NOT_ALLOWED"), 403, /套餐抵扣/],
    [() => failure(403, "AI_MODEL_NOT_SUPPORTED"), 404, /生文模型/],
    [() => failure(404, "INVALID_ENV"), 404, /API 地址/],
    [() => failure(403, "PERMISSION_DENIED"), 401, /API Key/],
    [() => failure(401, "INVALID_CREDENTIALS"), 401, /API Key/],
    [() => failure(400, "AI_MODEL_PARAM_INVALID", "bad tool"), 400, /bad tool/],
    [() => failure(503, "BUSY"), 502, /BUSY/],
    [() => failure(403, "EXCEED_TOKEN_QUOTA_LIMIT"), 429, /resource points/],
    [() => Response.json({ choices: [] }), 502, /choices/],
  ]) {
    const t = await setup(reply);
    try {
      const res = await t.send({});
      assert.equal(res.status, status);
      assert.match((await res.json()).error.message, pattern);
      assert.equal(t.calls.length, 1, "not retried");
    } finally { t.restore(); }
  }
  const t = await setup(() => { throw new TypeError("socket closed"); });
  try { assert.equal((await t.send({})).status, 502); } finally { t.restore(); }
});

test("direct: 429s are retried; hy4-flash never moves to the dearer hy4", async () => {
  const rpm = () => Response.json({ error: { type: "rate_limit_error", code: "429002", message: "RPM", message_zh: "请求速率超过阈值" } }, { status: 429 });
  const t = await setup(i => i <= 2 ? rpm() : completion());
  try {
    assert.equal((await t.send({})).status, 200);
    assert.deepEqual(t.calls.map(c => c.body.model), ["hy4-flash", "hy4-flash", "hy4-flash"]);
  } finally { t.restore(); }
  const down = await setup(i => i <= 2 ? failure(429, "EXCEED_CONCURRENT_REQUEST_LIMIT") : completion());
  try {
    assert.equal((await down.send({ model: "hy4" })).status, 200);
    assert.deepEqual(down.calls.map(c => c.body.model), ["hy4", "hy4", "hy4-flash"]);
  } finally { down.restore(); }
  const never = await setup(rpm, { rateLimitMaxRetries: 1 });
  try {
    const res = await never.send({});
    assert.equal(res.status, 429);
    assert.match((await res.json()).error.message, /请求速率超过阈值/);
    assert.equal(never.calls.length, 2);
  } finally { never.restore(); }
});

test("direct: images are refused locally for text-only models; big bodies fail fast", async () => {
  const t = await setup(() => completion());
  const image = data => [{ role: "user", content: [{ type: "image_url", image_url: { url: `data:image/png;base64,${data}` } }] }];
  try {
    assert.equal((await t.send({ model: "glm-5.3", messages: image("AA==") })).status, 400);
    assert.equal((await t.send({ messages: image("A".repeat(14 * 1024 * 1024)) })).status, 413);
    assert.equal(t.calls.length, 0);
    assert.equal((await t.send({ messages: image("A".repeat(8 * 1024 * 1024)) })).status, 200);
  } finally { t.restore(); }
});
