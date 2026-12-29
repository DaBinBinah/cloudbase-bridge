#!/usr/bin/env node
/**
 * check-plugin.mjs — loads the public entry (dist/plugin.js) the way Magpie
 * does and walks one account through it over real HTTP: sign-in, model list,
 * a normal and a streamed reply, and a rejected key. The server is an
 * in-process mock of the CloudBase AI API; nothing leaves this computer.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import * as pluginModule from "../dist/plugin.js";

const KEY = "sandbox-key-never-real";
const ON = ["hy4-flash", "glm-5.4"];
let failures = 0;
async function ok(label, fn) {
  try {
    await fn();
    console.log(`  ✓ ${label}`);
  } catch (error) {
    failures += 1;
    console.error(`  ✗ ${label}\n    ${error?.stack ?? error}`);
  }
}

const server = createServer((req, res) => {
  let raw = "";
  req.on("data", chunk => (raw += chunk));
  req.on("end", () => {
    const json = (status, body) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (req.url !== "/v1/ai/cloudbase/chat/completions") return json(404, { code: "NOT_FOUND", message: req.url });
    if (req.headers.authorization !== `Bearer ${KEY}`) return json(401, { code: "INVALID_CREDENTIALS", message: "mock: bad key" });
    const { model, messages, stream } = JSON.parse(raw);
    if (!ON.includes(model)) return json(403, { code: "AI_MODEL_NOT_SUPPORTED", message: "模型未开启套餐抵扣。" });
    if (messages.length === 0) return json(400, { error: { code: "400002", message: "messages invalid" } });
    const base = { id: "c1", created: 1, model };
    if (!stream) return json(200, { ...base, object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "你好！" }, finish_reason: "stop" }] });
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const [delta, finish_reason] of [[{ role: "assistant", content: "你" }, null], [{ content: "好！" }, null], [{}, "stop"]]) {
      res.write(`data: ${JSON.stringify({ ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
    }
    res.end("data: [DONE]\n\n");
  });
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

console.log("check-plugin: loading dist/plugin.js like the plugin host would");
await ok("public module exports only the plugin entry", () => {
  assert.deepEqual(Object.keys(pluginModule), ["CloudbaseBridge"]);
});

const logs = [];
const hooks = await pluginModule.CloudbaseBridge({ client: { app: { log: async entry => void logs.push(entry) } } }, { gatewayBaseUrl: baseUrl });
const method = hooks.auth.methods[0];
const answers = { apiUrl: "https://env-mock.api.tcloudbasegateway.com/v1/ai/cloudbase", apiKey: KEY };
let auth;
let models;

await ok("config declares the provider", async () => {
  const cfg = {};
  await hooks.config(cfg);
  models = cfg.provider.cloudbase.models;
  assert.equal(cfg.provider.cloudbase.npm, "@ai-sdk/openai-compatible");
  assert.ok(models["hy4-flash"]);
});
await ok("sign-in with the API address and the API Key", async () => {
  for (const prompt of method.prompts) assert.equal(prompt.validate(answers[prompt.key]), undefined);
  const result = await method.authorize(answers);
  assert.equal(result.type, "success");
  auth = { ...result, type: "api" };
});
await ok("a wrong key is refused at sign-in", async () => {
  assert.equal((await method.authorize({ ...answers, apiKey: "wrong" })).type, "failed");
});
await ok("the model list holds what is turned on", async () => {
  assert.deepEqual(Object.keys(await hooks.provider.models({ models }, { auth })), ON);
});
const send = async (body, as = auth) => {
  const loaded = await hooks.auth.loader(async () => as);
  return loaded.fetch(`${loaded.baseURL}/chat/completions`, { method: "POST", body: JSON.stringify({ model: "cloudbase/hy4-flash", messages: [{ role: "user", content: "hi" }], ...body }) });
};
await ok("normal reply", async () => {
  const body = await (await send({})).json();
  assert.equal(body.model, "cloudbase/hy4-flash");
  assert.equal(body.choices[0].message.content, "你好！");
});
await ok("streamed reply ends with [DONE]", async () => {
  const res = await send({ stream: true });
  assert.match(res.headers.get("content-type"), /event-stream/);
  assert.ok((await res.text()).trimEnd().endsWith("data: [DONE]"));
});
await ok("a rejected key maps to 401, a model that is off to 404", async () => {
  assert.equal((await send({}, { ...auth, key: "wrong" })).status, 401);
  assert.equal((await send({ model: "hy4" })).status, 404);
});
await ok("logs do not contain the key", () => {
  assert.ok(logs.length > 0 && !JSON.stringify(logs).includes(KEY));
});

server.close();
console.log(`check-plugin: ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);
