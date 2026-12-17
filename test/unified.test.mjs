import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { main } = require("../cloudfunctions/unified-entry.cjs");
const image = require("../cloudfunctions/generateImage/index.js");
const chat = require("../cloudfunctions/aiProxy/index.js");

test("unified ping only adds the capability; legacy chat events still reach chat", async () => {
  const ping = await main({ action: "ping" });
  assert.equal(ping.service, "aiProxy");
  assert.ok(ping.models.includes("hy4"));
  assert.equal(ping.capabilities.generateImage, true);
  const answer = { completion: { choices: [{ message: { content: "OK" } }] } };
  const originalMain = chat.main;
  const calls = [];
  chat.main = async (...args) => { calls.push(args); return answer; };
  try {
    for (const event of [{ messages: [] }, { action: "chat", prompt: "not an image", messages: [] }]) {
      const ctx = { requestId: "test" };
      assert.equal(await main(event, ctx), answer);
      assert.deepEqual(calls.at(-1), [event, ctx]);
    }
  } finally { chat.main = originalMain; }
});

test("unified checkImage and generateImage forward exactly one image event", async () => {
  const result = { ok: false, code: "TEST" };
  const originalMain = image.main;
  const calls = [];
  image.main = async (...args) => { calls.push(args); return result; };
  const prompt = "A banner, aspect ratio 5:2";
  try {
    for (const action of ["checkImage", "generateImage"]) {
      assert.equal(await main({ action, prompt, messages: [], tools: [] }), result);
    }
    assert.deepEqual(calls, [[{ action: "check", prompt }], [{ prompt }]]);
    assert.ok((await main({ prompt })).error);
    assert.equal(calls.length, 2);
  } finally { image.main = originalMain; }
});
