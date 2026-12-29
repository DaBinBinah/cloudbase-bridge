/**
 * CloudBase Bridge — Magpie/OpenCode provider plugin.
 *
 * Sign-in asks for two things: the API address and the API Key. Requests go
 * straight to the OpenAI-compatible CloudBase AI endpoint:
 *
 *   POST https://{envId}.api.tcloudbasegateway.com/v1/ai/cloudbase/chat/completions
 *   Authorization: Bearer <CloudBase API Key>
 *
 * Usage is deducted from the environment's plan (resource points), so a model
 * needs plan deduction (套餐抵扣) turned on in the CloudBase console. The
 * plugin finds out which models are on by itself (see `probeModel`).
 *
 * Up to 0.3.0 chat could also go through a user-deployed cloud function
 * (`aiProxy`), which image generation required. 0.4.0 removed both.
 *
 * Magpie plugin contract (https://usemagpie.ai/docs/zh/plugins):
 * - The module must only export the plugin entry function(s); every exported
 *   function is treated as a plugin by the host. Test helpers live on the
 *   exported `_internal` object (recommended by the official docs).
 * - `loader(getAuth, provider)` may return a custom `fetch(input, init)`; the
 *   gateway already converts agent requests into Chat Completions and hands
 *   them to that fetch. We never need a local HTTP server.
 * - Model-availability errors must be answered with 403/404 (never 401) so
 *   the gateway treats them as model rejections instead of a dead login.
 * - An "api" sign-in method with a `password` prompt and an `authorize` asks
 *   for the key itself: Magpie then shows no key field of its own.
 * - `dist/` must be committed so the GitHub-topic discovery path can load
 *   the plugin straight from the repository.
 */

/* ------------------------------------------------------------------ *
 * Version & constants (single source of truth; no imports allowed —  *
 * this file is bundled standalone into dist/index.js).               *
 * ------------------------------------------------------------------ */

export const PLUGIN_VERSION = "0.4.2" as const;

/** Requested provider id. If Magpie already uses it, the host renames the
 * provider to `cloudbase-plugin`; both prefixes are accepted on input. */
const PROVIDER_ID = "cloudbase";
const PROVIDER_ID_FALLBACK_PREFIX = "cloudbase-plugin/";

const DEFAULT_TIMEOUT_MS = 150_000;
/** A 12 MiB body was accepted on 2026-12-24; larger ones are untested. */
const MAX_BODY_BYTES = 13 * 1024 * 1024;
const SSE_CHUNK_CHARS = 200;
/** A request that cannot get a slot within this window fails fast instead of spinning. */
const DEFAULT_QUEUE_TIMEOUT_MS = 90_000;
/**
 * Tool-loop images (screenshots an agent reads back after each tool step)
 * kept in the forwarded history; older ones become a text note. Without a
 * cache every step re-uploads every screenshot, which made long
 * draw-render-inspect loops crawl. Images the human attached are never
 * dropped. 0 disables trimming.
 */
const DEFAULT_HISTORY_IMAGES = 2;
const MAX_HISTORY_IMAGES = 20;
const OMITTED_IMAGE_NOTE =
  "[Earlier screenshot omitted by CloudBase Bridge to keep requests fast. Read the file again if you need to see it.]";
/** Agents such as Codex can offer more tools than the models take. */
const MAX_FORWARDED_TOOLS = 128;
const MAX_TOOL_NAME_LENGTH = 128;
/** Transient 429 backoff without a Retry-After hint: 1 s, 2 s, 4 s, 8 s. */
const DEFAULT_RATE_LIMIT_BASE_DELAY_MS = 1_000;
const DEFAULT_RATE_LIMIT_MAX_RETRIES = 4;
/**
 * Same-family model a rate-limited request may move to (each model has its
 * own CloudBase resource pool). One way only: hy4 costs about six times as
 * many plan points as hy4-flash, so a rate limit must never move a request to
 * the dearer model.
 */
const RATE_LIMIT_SIBLINGS: Readonly<Record<string, string>> = { "hy4": "hy4-flash" };
/** 429s on the requested model before moving to its sibling. */
const SIBLING_SWITCH_AFTER = 2;
const FALLBACK_OPTION = "rate_limit_fallback";
const THINKING_OPTION = "thinking";
const USER_AGENT = `opencode-cloudbase-bridge/${PLUGIN_VERSION}`;

const GATEWAY_SUFFIX_CN = ".api.tcloudbasegateway.com";
const GATEWAY_SUFFIX_INTL = ".api.intl.tcloudbasegateway.com";
const KEYS_URL = "https://tcb.cloud.tencent.com/dev?#/identity/token-management";
const ADDRESS_EXAMPLE = `https://你的环境ID${GATEWAY_SUFFIX_CN}/v1/ai/cloudbase`;

const PROBE_TIMEOUT_MS = 15_000;
const PROBE_PARALLEL = 6;

/**
 * Text models CloudBase can serve, from
 * https://docs.cloudbase.net/ai/available-models (checked 2026-12-29). Which
 * of them an account sees is decided by `probeModel`, not by this table.
 *
 * - `levels`: thinking levels the page documents as `reasoning_effort`; "none"
 *   means thinking can be turned off. Left empty where it documents another
 *   parameter or none at all; the model then uses its own default.
 * - `output` is the documented maximum, or a cautious 16K where none is given.
 * - Not listed: `hy3` (offline 2026-12-30, replaced by hy4-flash),
 *   `hy4-preview` (offline 2026-12-07, replaced by hy4), and the growth-plan
 *   versions `deepseek-v4.1-flash` and `-1017`, which refuse API calls.
 *   Requests that still name them are forwarded.
 */
interface ModelSpec {
  name: string;
  output: number;
  image: boolean;
  levels: readonly string[];
}

const CONTEXT = 1_000_000; // every model below
const HY4_LEVELS = ["none", "low", "high"];
const DEEPSEEK_LEVELS = ["none", "low", "high", "max"];
const LOW_HIGH_MAX = ["low", "high", "max"];

const MODEL_CATALOG: Readonly<Record<string, ModelSpec>> = {
  "hy4-flash": { name: "Hunyuan 4 Flash", output: 16_384, image: true, levels: HY4_LEVELS },
  "hy4": { name: "Hunyuan 4", output: 16_384, image: true, levels: HY4_LEVELS },
  "deepseek-v4.1-flash-1214": { name: "DeepSeek V4.1 Flash 1214", output: 384_000, image: true, levels: DEEPSEEK_LEVELS },
  "deepseek-v4.1-flash-economy": { name: "DeepSeek V4.1 Flash Economy", output: 16_384, image: true, levels: DEEPSEEK_LEVELS },
  "deepseek/deepseek-flash": { name: "DeepSeek Flash", output: 16_384, image: true, levels: DEEPSEEK_LEVELS },
  "deepseek-v4-pro": { name: "DeepSeek V4 Pro (Preview)", output: 16_384, image: false, levels: DEEPSEEK_LEVELS },
  "deepseek-v4-pro-0813": { name: "DeepSeek V4 Pro 0813", output: 16_384, image: false, levels: DEEPSEEK_LEVELS },
  "glm-5.4": { name: "GLM-5.4", output: 128_000, image: true, levels: LOW_HIGH_MAX },
  "glm-5.3-flashx": { name: "GLM-5.3 FlashX", output: 16_384, image: true, levels: LOW_HIGH_MAX },
  "glm-5.3-flash": { name: "GLM-5.3 Flash", output: 16_384, image: true, levels: LOW_HIGH_MAX },
  "glm-5.3": { name: "GLM-5.3", output: 16_384, image: false, levels: LOW_HIGH_MAX },
  "glm-5.2": { name: "GLM-5.2", output: 16_384, image: false, levels: LOW_HIGH_MAX },
  "kimi-k3": { name: "Kimi K3", output: 16_384, image: true, levels: LOW_HIGH_MAX },
  "kimi-k2.8-preview": { name: "Kimi K2.8 Preview", output: 16_384, image: true, levels: [] },
  "minimax-m4-highspeed": { name: "MiniMax M4 Highspeed", output: 16_384, image: true, levels: [] },
  "minimax-m3.1-flash": { name: "MiniMax M3.1 Flash", output: 16_384, image: true, levels: [] },
  "minimax-m3": { name: "MiniMax M3", output: 16_384, image: true, levels: [] },
  "mimo-v2.6-pro": { name: "MiMo V2.6 Pro", output: 16_384, image: true, levels: [] },
  "mimo-v2.6-flash": { name: "MiMo V2.6 Flash", output: 16_384, image: true, levels: [] },
  "step-5": { name: "Step 5", output: 64_000, image: true, levels: ["low", "medium", "high", "xhigh", "max"] },
};
/** Shown before sign-in and whenever the real list cannot be read. */
const DEFAULT_MODELS: readonly string[] = ["hy4-flash", "hy4"];

/** Host-facing model entry. `modalities` tells the gateway and its agents
 * which models can be sent images. */
function modelEntry(spec: ModelSpec): Json {
  return {
    name: spec.name,
    limit: { context: CONTEXT, output: spec.output },
    tool_call: true,
    modalities: { input: spec.image ? ["text", "image"] : ["text"], output: ["text"] },
  };
}

/** The same structure with every number set to 0. */
function zeroNumbers(value: unknown): unknown {
  if (typeof value === "number") return 0;
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, zeroNumbers(item)]));
}

/**
 * Entry for a catalog model the host's list (`provider.models`) lacks. That
 * list is in the host's model shape (`capabilities.input.image`), not the
 * config-hook shape (`modalities`), so the entry takes its structure from a
 * sibling already in the list. The sibling's own settings (prices, options,
 * headers, variants) are not carried over.
 */
function accountModelEntry(id: string, base: Record<string, Json>): Json {
  const spec = MODEL_CATALOG[id]!;
  const template = Object.values(base).find((model) => isPlainObject(model) && isPlainObject(model.capabilities));
  if (!template) return modelEntry(spec);
  const capabilities = template.capabilities as Json;
  const entry: Json = {
    ...template,
    id,
    name: spec.name,
    limit: { context: CONTEXT, output: spec.output },
    capabilities: {
      ...capabilities,
      reasoning: false,
      toolcall: true,
      input: { ...(isPlainObject(capabilities.input) ? capabilities.input : {}), text: true, image: spec.image },
    },
  };
  if (isPlainObject(template.api)) entry.api = { ...template.api, id };
  if (isPlainObject(template.cost)) entry.cost = zeroNumbers(template.cost);
  for (const key of ["options", "headers", "variants"]) {
    if (isPlainObject(template[key])) entry[key] = {};
  }
  return entry;
}

/**
 * Advertise the thinking levels a client may choose; mutates and returns
 * `entry`. A model whose thinking is kept off offers none, also when the
 * host's entry still carries levels from an earlier list.
 */
function withLevels(entry: Json, levels: readonly string[], thinking: boolean): Json {
  if (levels.length === 0) return entry;
  if (!thinking && levels.includes("none")) {
    if (isPlainObject(entry.capabilities)) entry.capabilities = { ...entry.capabilities, reasoning: false };
    else delete entry.reasoning;
    if (entry.variants !== undefined) entry.variants = {};
    return entry;
  }
  if (isPlainObject(entry.capabilities)) entry.capabilities = { ...entry.capabilities, reasoning: true };
  else entry.reasoning = true;
  const variants = isPlainObject(entry.variants) ? entry.variants : {};
  entry.variants = Object.fromEntries(levels.map(level => [level, {
    ...(isPlainObject(variants[level]) ? variants[level] : {}), reasoningEffort: level,
  }]));
  return entry;
}

/* ------------------------------------------------------------------ *
 * Minimal structural types (no runtime dependencies).                *
 * ------------------------------------------------------------------ */

type Json = Record<string, unknown>;
type Region = "cn" | "intl";

interface AuthData {
  type?: string;
  key?: string;
  metadata?: Record<string, unknown>;
}

interface AccountConfig {
  apiKey: string;
  envId: string;
  region: Region;
  timeoutMs: number;
  maxConcurrency: number;
  rateLimitMaxRetries: number;
  rateLimitBaseDelayMs: number;
  queueTimeoutMs: number;
  /** Tool-loop images kept in history; 0 keeps them all. */
  historyImages: number;
  gatewayBaseUrl?: string; // testing override
}

interface Logger {
  (level: "debug" | "info" | "warn" | "error", message: string): void;
}

interface PluginInput {
  client?: {
    app?: { log?: (args: { level: string; message: string; service?: string }) => Promise<unknown> };
  };
  project?: unknown;
  directory?: string;
  magpie?: { options?: Json | ((provider: string) => Json); option?: (provider: string, key: string) => boolean };
}

interface PluginOptions {
  /** API address or bare environment ID, for hosts that do not show the sign-in questions. */
  apiUrl?: string;
  /** Older spelling of the same: environment ID and region. */
  envId?: string;
  region?: Region;
  /** Retry a rate-limited hy4 request on hy4-flash (default true). */
  rate_limit_fallback?: boolean;
  /** Let models think when they can also answer without it (default false). */
  thinking?: boolean;
  timeoutMs?: number;
  maxConcurrency?: number;
  rateLimitMaxRetries?: number;
  rateLimitBaseDelayMs?: number;
  /** Max time a request waits for a free slot before failing fast with 429 (0 = no limit). */
  queueTimeoutMs?: number;
  /** Most recent tool-loop images kept in history (default 2; 0 keeps all). */
  historyImages?: number;
  gatewayBaseUrl?: string;
}

interface ChatCompletionsBody {
  model: unknown;
  messages: unknown[];
  stream?: unknown;
  temperature?: unknown;
  top_p?: unknown;
  reasoning_effort?: unknown;
  thinking?: unknown;
  max_tokens?: unknown;
  max_completion_tokens?: unknown;
  tools?: unknown;
  tool_choice?: unknown;
}

interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

/* ------------------------------------------------------------------ *
 * Small utilities.                                                   *
 * ------------------------------------------------------------------ */

function isPlainObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}

/**
 * Strip a provider prefix (`cloudbase/`, `cloudbase-plugin/`) from a model
 * id, only at the leading boundary and only for known prefixes, collapsing
 * accidental repeats. Anything else is returned as-is.
 */
function normalizeModel(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let model = raw.trim();
  const prefixes = [`${PROVIDER_ID}/`, PROVIDER_ID_FALLBACK_PREFIX];
  let changed = true;
  let guard = 0;
  while (changed && guard < 8) {
    changed = false;
    guard += 1;
    for (const prefix of prefixes) {
      if (model.startsWith(prefix)) {
        model = model.slice(prefix.length);
        changed = true;
      }
    }
  }
  return model.length > 0 ? model : null;
}

function isValidEnvId(envId: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/.test(envId);
}

/**
 * Read what the user pasted as the API address: the whole address (with or
 * without https:// and any path) or just the environment ID. Only CloudBase
 * hosts are accepted, because the API Key is sent there.
 */
function parseAddress(raw: unknown): { envId: string; region: Region } | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim().replace(/^["'`<]+|["'`>,;]+$/g, "").trim();
  if (isValidEnvId(text)) return { envId: text, region: "cn" };
  let host: string;
  try {
    host = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`).hostname.toLowerCase();
  } catch {
    return null;
  }
  for (const [suffix, region] of [[GATEWAY_SUFFIX_INTL, "intl"], [GATEWAY_SUFFIX_CN, "cn"]] as const) {
    if (!host.endsWith(suffix)) continue;
    const envId = host.slice(0, -suffix.length);
    return isValidEnvId(envId) ? { envId, region } : null;
  }
  return null;
}

/** Undo what copying does to a key: line breaks, quotes, a "Bearer" prefix. */
function cleanKey(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().replace(/^Bearer\s+/i, "").replace(/[\s"'`]+/g, "") : "";
}

function gatewayBase(cfg: Pick<AccountConfig, "envId" | "region" | "gatewayBaseUrl">): string {
  if (cfg.gatewayBaseUrl) return cfg.gatewayBaseUrl.replace(/\/+$/, "");
  return `https://${cfg.envId}${cfg.region === "intl" ? GATEWAY_SUFFIX_INTL : GATEWAY_SUFFIX_CN}`;
}

function directUrl(cfg: Pick<AccountConfig, "envId" | "region" | "gatewayBaseUrl">): string {
  return `${gatewayBase(cfg)}/v1/ai/cloudbase/chat/completions`;
}

/**
 * Combine the agent's AbortSignal with our own timeout. Uses
 * AbortSignal.any when available (Bun and modern Node do), otherwise a
 * manual controller with forwarded listeners.
 */
function combineSignals(
  agentSignal: AbortSignal | undefined,
  timeoutSignal: AbortSignal | undefined,
): AbortSignal | undefined {
  if (agentSignal && timeoutSignal && typeof AbortSignal.any === "function") {
    return AbortSignal.any([agentSignal, timeoutSignal]);
  }
  if (agentSignal && timeoutSignal) {
    const controller = new AbortController();
    const forward = (source: AbortSignal) => () => {
      if (!controller.signal.aborted) {
        controller.abort(
          source.reason !== undefined ? source.reason : new Error("aborted"),
        );
      }
    };
    agentSignal.addEventListener("abort", forward(agentSignal), { once: true });
    timeoutSignal.addEventListener("abort", forward(timeoutSignal), { once: true });
    return controller.signal;
  }
  return agentSignal ?? timeoutSignal;
}

function chunkText(text: string, size: number): string[] {
  const pieces: string[] = [];
  let buffer = "";
  for (const ch of text) {
    buffer += ch;
    if (buffer.length >= size) {
      pieces.push(buffer);
      buffer = "";
    }
  }
  if (buffer.length > 0) pieces.push(buffer);
  return pieces;
}

/* ------------------------------------------------------------------ *
 * OpenAI-style error responses.                                      *
 * ------------------------------------------------------------------ */

interface ErrorOptions {
  code?: string;
  requestId?: string;
  headers?: Record<string, string>;
}

function errorTypeFor(status: number): string {
  if (status === 400) return "invalid_request_error";
  if (status === 401) return "authentication_error";
  if (status === 403) return "permission_error";
  if (status === 404) return "not_found_error";
  if (status === 413) return "request_too_large";
  if (status === 429) return "rate_limit_error";
  if (status === 504) return "timeout_error";
  return "api_error";
}

function errorResponse(status: number, message: string, options: ErrorOptions = {}): Response {
  const error: Json = {
    message,
    type: errorTypeFor(status),
    code: options.code ?? String(status),
  };
  if (options.requestId) error.requestId = options.requestId;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (options.headers) Object.assign(headers, options.headers);
  return new Response(JSON.stringify({ error }), { status, headers });
}

function parseGatewayErrorBody(text: string): { code?: string; message?: string; requestId?: string } {
  try {
    const parsed: unknown = JSON.parse(text);
    if (isPlainObject(parsed)) {
      // The model service answers { error: { code, message, message_zh } }.
      if (isPlainObject(parsed.error)) {
        const { code, message, message_zh: zh } = parsed.error;
        return {
          code: typeof code === "string" || typeof code === "number" ? String(code) : undefined,
          message: [zh, message].filter((m): m is string => typeof m === "string" && m.length > 0).join(" ") || undefined,
          requestId: typeof parsed.requestId === "string" ? parsed.requestId : undefined,
        };
      }
      return {
        code: typeof parsed.code === "string" ? parsed.code : undefined,
        message: typeof parsed.message === "string" ? parsed.message : undefined,
        requestId: typeof parsed.requestId === "string" ? parsed.requestId : undefined,
      };
    }
  } catch {
    // fallthrough
  }
  return {};
}

const KEY_REJECTED = /^(INVALID_CREDENTIALS|PERMISSION_DENIED|ACTION_FORBIDDEN|INVALID_TOKEN|TOKEN_EXPIRED)$/;
const MODEL_OFF = /^AI_(CHANNEL_NOT_ALLOWED|MODEL_(NOT_SUPPORTED|DISABLED|NOT_FOUND))$/;
const PERMANENT_QUOTA_CODES = new Set(["EXCEED_TOKEN_QUOTA_LIMIT", "EXCEED_QUOTA"]);

const TURN_ON_ZH = "请在云开发控制台「AI → 生文模型」打开模型的「套餐抵扣」（需资源点套餐，最长 5 分钟生效），再到 Magpie 重新获取模型。";
const TURN_ON_EN = "Turn on plan deduction (套餐抵扣) for the model in the CloudBase console under AI → 生文模型 (resource-point plan required, up to 5 minutes to apply), then refresh models in Magpie.";
const BAD_KEY = "API Key 不对，或者不属于这个 API 地址的环境。The API Key is wrong or belongs to another environment.";
const BAD_ENV = "API 地址里的环境不存在，请从云开发控制台重新复制。The environment in the API address does not exist.";

/**
 * Map an error answered by the CloudBase AI API to an OpenAI-style response
 * with the status Magpie's failover expects:
 * - 401 only for a rejected key (marks the account for re-login);
 * - 403/404 for model problems (treated as model rejections);
 * - 429 for quota and rate limits, 502 for upstream failures.
 */
function mapDirectError(status: number, body: { code?: string; message?: string; requestId?: string }): Response {
  const code = body.code ?? `HTTP_${status}`;
  const upstream = truncate(body.message ?? "(no message)", 400);
  const options = { code, requestId: body.requestId };
  if (MODEL_OFF.test(code)) {
    return errorResponse(code === "AI_CHANNEL_NOT_ALLOWED" ? 403 : 404, `这个模型在当前环境不能用（${code}）。${TURN_ON_ZH} This model is not available. ${TURN_ON_EN} Upstream: ${upstream}`, options);
  }
  if (status === 401 || KEY_REJECTED.test(code)) {
    return errorResponse(401, `CloudBase 拒绝了 API Key（${code}），请重新登录。${BAD_KEY} Upstream: ${upstream}`, options);
  }
  if (code === "INVALID_ENV") return errorResponse(404, `${BAD_ENV} Upstream: ${upstream}`, options);
  if (PERMANENT_QUOTA_CODES.has(code)) {
    return errorResponse(429, `CloudBase AI quota exceeded (code: ${code}). Check the plan's remaining resource points in the console. Upstream: ${upstream}`, options);
  }
  if (status === 429) return errorResponse(429, `CloudBase rate limit reached (code: ${code}). Upstream: ${upstream}`, options);
  return errorResponse(status >= 500 ? 502 : status, `CloudBase AI request failed (code: ${code}). Upstream: ${upstream}`, options);
}

/* ------------------------------------------------------------------ *
 * Request translation.                                               *
 * ------------------------------------------------------------------ */

function toolName(tool: unknown): string | null {
  const fn = isPlainObject(tool) && tool.type === "function" && isPlainObject(tool.function) ? tool.function : null;
  const name = fn && typeof fn.name === "string" ? fn.name : "";
  return name.length > 0 && name.length <= MAX_TOOL_NAME_LENGTH ? name : null;
}

/**
 * Keep at most MAX_FORWARDED_TOOLS valid function tools. Agents such as Codex
 * can offer more (built-ins plus many MCP tools); rejecting the whole turn
 * would make chat unusable, so keep the forced tool and tools already used in
 * this conversation first, then the rest in their original order.
 */
function selectTools(tools: unknown[], toolChoice: unknown, messages: unknown[]): unknown[] {
  const byName = new Map<string, unknown>();
  for (const tool of tools) {
    const name = toolName(tool);
    if (name && !byName.has(name)) byName.set(name, tool);
  }
  if (byName.size <= MAX_FORWARDED_TOOLS) return [...byName.values()];
  const preferred = new Set<string>();
  if (isPlainObject(toolChoice) && isPlainObject(toolChoice.function) && typeof toolChoice.function.name === "string") {
    preferred.add(toolChoice.function.name);
  }
  for (let i = messages.length - 1; i >= 0; --i) {
    const m = messages[i];
    if (!isPlainObject(m) || !Array.isArray(m.tool_calls)) continue;
    for (const call of m.tool_calls) {
      if (isPlainObject(call) && isPlainObject(call.function) && typeof call.function.name === "string") preferred.add(call.function.name);
    }
  }
  const keep = new Set([...preferred].filter(name => byName.has(name)).slice(0, MAX_FORWARDED_TOOLS));
  for (const name of byName.keys()) {
    if (keep.size >= MAX_FORWARDED_TOOLS) break;
    keep.add(name);
  }
  return [...byName].filter(([name]) => keep.has(name)).map(([, tool]) => tool);
}

function hasImagePart(message: unknown): message is Json & { content: unknown[] } {
  return isPlainObject(message) && message.role === "user" && Array.isArray(message.content) &&
    message.content.some(part => isPlainObject(part) && part.type === "image_url");
}

/**
 * Replace image parts of older tool-loop user messages with a text note,
 * keeping the `keep` most recent images. A user message counts as tool-loop
 * output when the nearest earlier non-user message is a `tool` result (the
 * agent read a file mid-turn); any other user message is the human's own
 * input and keeps its images. Text parts are left untouched and the input
 * array is never mutated. Returns the (possibly new) messages and how many
 * images were dropped.
 */
function trimHistoryImages(messages: unknown[], keep: number): { messages: unknown[]; dropped: number } {
  if (keep <= 0) return { messages, dropped: 0 };
  const toolImageIndexes: number[] = [];
  let afterTool = false;
  messages.forEach((m, i) => {
    if (!isPlainObject(m)) return;
    if (m.role !== "user") { afterTool = m.role === "tool"; return; }
    if (afterTool && hasImagePart(m)) toolImageIndexes.push(i);
  });
  let budget = keep;
  const trimmed = new Set<number>();
  for (let n = toolImageIndexes.length - 1; n >= 0; --n) {
    const i = toolImageIndexes[n]!;
    const count = (messages[i] as Json & { content: unknown[] }).content
      .filter(part => isPlainObject(part) && part.type === "image_url").length;
    if (budget >= count) budget -= count;
    else { trimmed.add(i); budget = 0; }
  }
  if (trimmed.size === 0) return { messages, dropped: 0 };
  let dropped = 0;
  const out = messages.map((m, i) => {
    if (!trimmed.has(i)) return m;
    const msg = m as Json & { content: unknown[] };
    const parts: unknown[] = [];
    let noted = false;
    for (const part of msg.content) {
      if (isPlainObject(part) && part.type === "image_url") {
        dropped += 1;
        if (!noted) { parts.push({ type: "text", text: OMITTED_IMAGE_NOTE }); noted = true; }
      } else {
        parts.push(part);
      }
    }
    return { ...msg, content: parts };
  });
  return { messages: out, dropped };
}

/** Nearest level the model offers for a requested effort; undefined when it has none. */
function directEffort(levels: readonly string[], effort: unknown): string | undefined {
  if (typeof effort !== "string" || levels.length === 0) return undefined;
  const wanted = effort === "no_think" ? "none" : effort === "minimal" ? "low" : effort;
  if (levels.includes(wanted)) return wanted;
  if (wanted === "medium") return "high";
  return ["xhigh", "max", "ultra"].includes(wanted) ? levels.at(-1) : undefined;
}

/** One message in the shape the AI API takes; unknown fields are dropped. */
function directMessage(message: unknown): unknown {
  if (!isPlainObject(message)) return message;
  const role = message.role === "developer" ? "system" : message.role;
  let content = message.content ?? "";
  if (Array.isArray(content) && content.every(part => isPlainObject(part) && part.type === "text" && typeof part.text === "string")) {
    content = content.map(part => (part as { text: string }).text).join("\n");
  }
  const out: Json = { role, content };
  if (role === "assistant") {
    if (Array.isArray(message.tool_calls) && message.tool_calls.length > 0) out.tool_calls = message.tool_calls;
    // Thinking models want the reasoning of earlier tool turns back.
    if (typeof message.reasoning_content === "string" && message.reasoning_content) out.reasoning_content = message.reasoning_content;
  }
  if (role === "tool") out.tool_call_id = message.tool_call_id;
  return out;
}

/**
 * Chat Completions body for the AI API; fields it does not take are dropped.
 * Unless `thinking` is allowed, a model that can answer without thinking is
 * told to, whatever level the agent asked for: left alone, hy4 and hy4-flash
 * spend most of their output on it (measured on 2026-12-29: hy4 14-15 s
 * instead of about 3 s). `enable_thinking: false` has no effect there.
 */
function buildDirectBody(body: ChatCompletionsBody, model: string, messages: unknown[] = body.messages, thinking = false): Json {
  const out: Json = { model, messages: messages.map(directMessage), stream: body.stream === true };
  if (out.stream) out.stream_options = { include_usage: true };
  if (typeof body.temperature === "number" && Number.isFinite(body.temperature)) out.temperature = body.temperature;
  if (typeof body.top_p === "number" && Number.isFinite(body.top_p)) out.top_p = body.top_p;
  const maxTokens = typeof body.max_completion_tokens === "number" ? body.max_completion_tokens : body.max_tokens;
  if (typeof maxTokens === "number" && Number.isInteger(maxTokens) && maxTokens > 0) out.max_tokens = maxTokens;
  if (Array.isArray(body.tools)) {
    const tools = selectTools(body.tools, body.tool_choice, body.messages);
    if (tools.length > 0) {
      out.tools = tools;
      if (body.tool_choice != null) out.tool_choice = body.tool_choice;
    }
  }
  const levels = MODEL_CATALOG[model]?.levels ?? [];
  const mode = isPlainObject(body.thinking) ? body.thinking.type : undefined;
  const effort = directEffort(levels, mode === "disabled" || (!thinking && levels.includes("none")) ? "none" : body.reasoning_effort);
  if (effort === "none") out.thinking = { type: "disabled" };
  else if (effort) { out.thinking = { type: "enabled" }; out.reasoning_effort = effort; }
  else if (mode === "enabled") out.thinking = { type: "enabled" };
  return out;
}

/**
 * Forward an upstream SSE stream, replacing the model id with the one the
 * agent asked for. `onChunk` runs for every network chunk (idle timer) and
 * `onEnd` exactly once, however the stream finishes. A connection that closes
 * before any finish_reason is reported as an error, not as a short answer.
 */
function relayStream(
  upstream: ReadableStream<Uint8Array>,
  echoModel: string,
  hooks: { onChunk: () => void; onEnd: (result: { ok: boolean; totalTokens?: number }) => void },
): ReadableStream<Uint8Array> {
  const reader = upstream.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  let finished = false;
  let done = false;
  let totalTokens: number | undefined;
  let ended = false;
  const end = (ok: boolean) => {
    if (ended) return;
    ended = true;
    hooks.onEnd({ ok, totalTokens });
  };
  const relayLine = (line: string): string => {
    if (!line.startsWith("data:")) return line;
    const data = line.slice(5).trim();
    if (data === "[DONE]") { done = true; return "data: [DONE]"; }
    try {
      const frame: unknown = JSON.parse(data);
      if (!isPlainObject(frame)) return line;
      if (isPlainObject(frame.error)) finished = true;
      if (Array.isArray(frame.choices)) {
        if (frame.choices.some(c => isPlainObject(c) && typeof c.finish_reason === "string" && c.finish_reason)) finished = true;
        frame.model = echoModel;
      }
      if (isPlainObject(frame.usage) && typeof frame.usage.total_tokens === "number") totalTokens = frame.usage.total_tokens;
      return `data: ${JSON.stringify(frame)}`;
    } catch {
      return line;
    }
  };
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        for (;;) {
          const { done: closed, value } = await reader.read();
          if (closed) {
            const rest = buffer + decoder.decode();
            let tail = rest ? `${relayLine(rest.replace(/\r$/, ""))}\n\n` : "";
            if (!done && !finished) throw new Error("CloudBase closed the stream before the reply was complete");
            if (!done) tail += "data: [DONE]\n\n";
            if (tail) controller.enqueue(encoder.encode(tail));
            end(true);
            controller.close();
            return;
          }
          hooks.onChunk();
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          if (lines.length === 0) continue;
          controller.enqueue(encoder.encode(lines.map(l => relayLine(l.replace(/\r$/, ""))).join("\n") + "\n"));
          return;
        }
      } catch (error) {
        end(false);
        controller.error(error);
        void reader.cancel(error).catch(() => undefined);
      }
    },
    async cancel(reason) {
      end(false);
      await reader.cancel(reason).catch(() => undefined);
    },
  });
}

interface NormalizedCompletion {
  id: string;
  created: number;
  model: string; // canonical model id used upstream
  content: string;
  reasoningContent: string;
  toolCalls: ToolCall[];
  finishReason: string;
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number } | null;
}

function isJsonObjectText(text: string): boolean {
  try {
    return isPlainObject(JSON.parse(text));
  } catch {
    return false;
  }
}

/** Validate a Chat Completions reply well enough to pass it on; null when the shape is unusable. */
function normalizeCompletion(value: unknown): NormalizedCompletion | null {
  if (!isPlainObject(value)) return null;
  const choices = Array.isArray(value.choices) ? value.choices : null;
  if (!choices || choices.length === 0) return null;
  const first = choices[0];
  if (!isPlainObject(first)) return null;
  const message = isPlainObject(first.message) ? first.message : null;
  const content = message && typeof message.content === "string" ? message.content : "";
  const truncated = first.finish_reason === "length";
  const toolCalls: ToolCall[] = [];
  if (message && Array.isArray(message.tool_calls)) {
    for (const call of message.tool_calls) {
      const fn = isPlainObject(call) && isPlainObject(call.function) ? call.function : null;
      if (!isPlainObject(call) || !fn || typeof fn.name !== "string" || fn.name.length === 0) continue;
      // A reply cut off at the token limit can end inside a tool call's
      // arguments; a call the agent cannot parse must not be dispatched.
      if (truncated && typeof fn.arguments === "string" && !isJsonObjectText(fn.arguments)) continue;
      toolCalls.push({
        id: typeof call.id === "string" && call.id.length > 0 ? call.id : `call_${Date.now().toString(36)}${toolCalls.length}`,
        type: "function",
        function: {
          name: fn.name,
          arguments: typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(fn.arguments ?? {}),
        },
      });
    }
  }
  const reasoningContent = message && typeof message.reasoning_content === "string" ? message.reasoning_content : "";
  const finishReason =
    truncated
      ? "length"
      : toolCalls.length > 0
        ? "tool_calls"
        : typeof first.finish_reason === "string"
          ? first.finish_reason
          : "stop";
  const usage = isPlainObject(value.usage)
    ? {
        prompt_tokens: typeof value.usage.prompt_tokens === "number" ? value.usage.prompt_tokens : 0,
        completion_tokens: typeof value.usage.completion_tokens === "number" ? value.usage.completion_tokens : 0,
        total_tokens: typeof value.usage.total_tokens === "number" ? value.usage.total_tokens : 0,
      }
    : null;
  return {
    id: typeof value.id === "string" ? value.id : `chatcmpl-${Date.now().toString(36)}`,
    created: typeof value.created === "number" ? value.created : Math.floor(Date.now() / 1000),
    model: typeof value.model === "string" ? value.model : "",
    content,
    reasoningContent,
    toolCalls,
    finishReason,
    usage,
  };
}

function chunkFrame(base: { id: string; created: number; model: string }, delta: Json, finishReason: string | null, usage?: Json): Json {
  const frame: Json = {
    id: base.id,
    object: "chat.completion.chunk",
    created: base.created,
    model: base.model,
    choices: [
      {
        index: 0,
        delta,
        finish_reason: finishReason,
      },
    ],
  };
  if (usage) frame.usage = usage;
  return frame;
}

/**
 * Synthesize an SSE stream from the one-shot completion. Frames follow the
 * OpenAI Chat Completions streaming format: a role chunk, reasoning and
 * content chunks (split on code-point boundaries), tool-call chunks, a final chunk carrying finish_reason and
 * usage, then the `data: [DONE]` sentinel.
 */
function sseResponse(completion: NormalizedCompletion, echoModel: string): Response {
  const base = { id: completion.id, created: completion.created, model: echoModel };
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (frame: Json) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(frame)}\n\n`));
      };
      try {
        send(chunkFrame(base, { role: "assistant", content: "" }, null));
        for (const piece of chunkText(completion.reasoningContent, SSE_CHUNK_CHARS)) {
          send(chunkFrame(base, { reasoning_content: piece }, null));
        }
        for (const piece of chunkText(completion.content, SSE_CHUNK_CHARS)) {
          send(chunkFrame(base, { content: piece }, null));
        }
        completion.toolCalls.forEach((call, index) => {
          send(chunkFrame(base, { tool_calls: [{ index, ...call }] }, null));
        });
        send(
          chunkFrame(
            base,
            {},
            completion.finishReason || "stop",
            completion.usage ? { ...completion.usage } : undefined,
          ),
        );
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      } catch (error) {
        // Consumer went away (agent aborted); drain quietly.
        try {
          controller.close();
        } catch {
          /* already closed */
        }
        void error;
      }
    },
  });
  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      "x-accel-buffering": "no",
    },
  });
}

function jsonCompletionResponse(completion: NormalizedCompletion, echoModel: string): Response {
  const message: Json =
    completion.toolCalls.length > 0
      ? { role: "assistant", content: completion.content || null, tool_calls: completion.toolCalls }
      : { role: "assistant", content: completion.content };
  if (completion.reasoningContent) message.reasoning_content = completion.reasoningContent;
  const payload: Json = {
    id: completion.id,
    object: "chat.completion",
    created: completion.created,
    model: echoModel,
    choices: [
      {
        index: 0,
        message,
        finish_reason: completion.finishReason || "stop",
      },
    ],
  };
  if (completion.usage) payload.usage = completion.usage;
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

/* ------------------------------------------------------------------ *
 * Account configuration (login > plugin options > defaults).         *
 * ------------------------------------------------------------------ */

function readString(source: Json | undefined, key: string): string | undefined {
  const value = source?.[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

/** The environment a login or the plugin options point at. Logins made before 0.4.0 hold envId and region. */
function readAddress(source: Json | undefined): { envId: string; region: Region } | null {
  const envId = readString(source, "envId");
  if (!envId) return parseAddress(readString(source, "apiUrl"));
  const parsed = parseAddress(envId);
  return parsed && source?.region === "intl" ? { ...parsed, region: "intl" } : parsed;
}

function resolveAccountConfig(
  auth: AuthData | undefined | null,
  options: PluginOptions | undefined,
  inputMagpieOptions: Json | undefined,
): AccountConfig | null {
  const apiKey = cleanKey(auth?.key);
  if (!apiKey) return null;
  const merged: Json = { ...(inputMagpieOptions ?? {}), ...(options ?? {}) };
  const address = readAddress(isPlainObject(auth?.metadata) ? auth.metadata : undefined) ?? readAddress(merged);
  if (!address) return null;

  /** An option, else its environment variable, else the default; out-of-range values are ignored. */
  const number = (key: string, min: number, max: number, fallback: number, envName?: string): number => {
    const env = envName && typeof process !== "undefined" ? process.env?.[envName] : undefined;
    const value = typeof merged[key] === "number" ? merged[key] : env ? Number(env) : NaN;
    return value >= min && value <= max ? Math.floor(value) : fallback;
  };
  return {
    apiKey,
    ...address,
    timeoutMs: number("timeoutMs", 250, 600_000, DEFAULT_TIMEOUT_MS),
    maxConcurrency: number("maxConcurrency", 1, 10, 3, "CLOUDBASE_BRIDGE_MAX_CONCURRENCY"),
    rateLimitMaxRetries: number("rateLimitMaxRetries", 0, 6, DEFAULT_RATE_LIMIT_MAX_RETRIES, "CLOUDBASE_BRIDGE_429_RETRIES"),
    rateLimitBaseDelayMs: number("rateLimitBaseDelayMs", 0, 30_000, DEFAULT_RATE_LIMIT_BASE_DELAY_MS, "CLOUDBASE_BRIDGE_429_BASE_DELAY_MS"),
    queueTimeoutMs: number("queueTimeoutMs", 0, 600_000, DEFAULT_QUEUE_TIMEOUT_MS),
    historyImages: number("historyImages", 0, MAX_HISTORY_IMAGES, DEFAULT_HISTORY_IMAGES, "CLOUDBASE_BRIDGE_HISTORY_IMAGES"),
    gatewayBaseUrl: readString(merged, "gatewayBaseUrl"),
  };
}

/* ------------------------------------------------------------------ *
 * Per-account concurrency queue & transient 429 exponential backoff. *
 * ------------------------------------------------------------------ */

function isTransientRateLimit(response: Response, code: unknown): boolean {
  return response.status === 429 && !PERMANENT_QUOTA_CODES.has(String(code));
}

const MAX_INLINE_BACKOFF_MS = 15_000;

function readRetryAfter(headers: Headers): { value: string; delayMs: number } | null {
  const value = headers.get("retry-after")?.trim();
  if (!value) return null;
  if (/^\d+$/.test(value)) return { value, delayMs: Number(value) * 1000 };
  // Date.parse alone also accepts non-HTTP dates such as "-1" or "Mon, 1".
  if (!/^(?:[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT|[A-Z][a-z]+, \d{2}-[A-Z][a-z]{2}-\d{2} \d{2}:\d{2}:\d{2} GMT|[A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d{2}:\d{2}:\d{2} \d{4})$/.test(value)) return null;
  const time = Date.parse(value.endsWith(" GMT") ? value : `${value} GMT`);
  return Number.isFinite(time) ? { value: new Date(time).toUTCString(), delayMs: Math.max(0, time - Date.now()) } : null;
}

function applyRetryAfter(response: Response, upstream: Response): number | null {
  const hint = readRetryAfter(upstream.headers);
  if (hint && response.status === 429) response.headers.set("retry-after", hint.value);
  return hint?.delayMs ?? null;
}

function rateLimitResult(response: Response, upstream: Response, code: unknown): Attempt {
  const retryAfterMs = applyRetryAfter(response, upstream);
  if (isTransientRateLimit(response, code)) {
    return { response, retryable429: { retryAfterMs } };
  }
  return { response };
}

function computeBackoffMs(attempt: number, baseDelayMs: number): number {
  if (baseDelayMs <= 0) return 0;
  const raw = Math.min(MAX_INLINE_BACKOFF_MS, baseDelayMs * Math.pow(2, attempt));
  const jitter = 0.85 + Math.random() * 0.3;
  return Math.min(MAX_INLINE_BACKOFF_MS, Math.round(raw * jitter));
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason ?? new Error("aborted"));
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("aborted"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

class ConcurrencyQueue {
  private active = 0;
  private readonly waiters: Array<{ grant: () => void; reject: (err: unknown) => void }> = [];
  private readonly resumeAt = new Map<string, number>();

  hold(model: string, ms: number): void {
    if (ms <= 0) return;
    // Bound local state for implausibly long hints; the original is still forwarded.
    const until = Date.now() + Math.min(ms, 86_400_000);
    this.resumeAt.set(model, Math.max(until, this.resumeAt.get(model) ?? 0));
  }

  cooldown(model: string): Response | undefined {
    const seconds = Math.ceil(((this.resumeAt.get(model) ?? 0) - Date.now()) / 1000);
    if (seconds > 0) return errorResponse(429, `CloudBase recently rate-limited ${model}. Retry in ${seconds}s; this attempt was not forwarded.`, {
      code: "LOCAL_RATE_LIMIT_COOLDOWN", headers: { "retry-after": String(seconds) },
    });
    this.resumeAt.delete(model);
    return undefined;
  }

  /**
   * Run `task` in a slot. When its result carries `slotUntil`, the slot stays
   * taken until that promise settles (a streamed reply is still in flight).
   */
  async run<T>(limit: number, signal: AbortSignal | undefined, task: () => Promise<T>, maxWaitMs = 0): Promise<T> {
    if (signal?.aborted) throw signal.reason ?? new Error("aborted");
    if (this.active >= limit) {
      await new Promise<void>((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const settle = () => {
          if (timer !== undefined) clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
        };
        const leave = (err: unknown) => {
          const idx = this.waiters.indexOf(waiter);
          if (idx >= 0) this.waiters.splice(idx, 1);
          settle();
          reject(err);
        };
        const waiter = {
          grant: () => {
            settle();
            resolve();
          },
          reject: (err: unknown) => {
            settle();
            reject(err);
          },
        };
        const onAbort = () => leave(signal?.reason ?? new Error("aborted"));
        signal?.addEventListener("abort", onAbort, { once: true });
        if (maxWaitMs > 0) timer = setTimeout(() => leave(new QueueTimeoutError(maxWaitMs)), maxWaitMs);
        this.waiters.push(waiter);
      });
    } else {
      this.active += 1;
    }
    const release = () => {
      const next = this.waiters.shift();
      if (next) {
        next.grant();
      } else {
        this.active -= 1;
      }
    };
    let slotUntil: Promise<unknown> | undefined;
    try {
      const result = await task();
      slotUntil = (result as { slotUntil?: Promise<unknown> } | undefined)?.slotUntil;
      return result;
    } finally {
      if (slotUntil) void slotUntil.then(release, release);
      else release();
    }
  }
}

class QueueTimeoutError extends Error {
  constructor(readonly waitedMs: number) {
    super(`waited ${waitedMs} ms for a free slot`);
  }
}

const accountQueues = new Map<string, ConcurrencyQueue>();
/** Models found turned on, per account; absent until the list was read once. */
const accountModels = new Map<string, Set<string>>();
/** Siblings that answered with a model-availability error, per account. */
const unavailableSiblings = new Map<string, Set<string>>();

function siblingFor(cfg: AccountConfig, model: string): string | undefined {
  const sibling = RATE_LIMIT_SIBLINGS[model];
  if (!sibling || unavailableSiblings.get(directUrl(cfg))?.has(sibling)) return undefined;
  const known = accountModels.get(directUrl(cfg));
  return !known || known.has(sibling) ? sibling : undefined;
}

function getAccountQueue(cfg: AccountConfig): ConcurrencyQueue {
  const key = directUrl(cfg);
  let queue = accountQueues.get(key);
  if (!queue) accountQueues.set(key, queue = new ConcurrencyQueue());
  return queue;
}

function recordDelay(queue: ConcurrencyQueue, key: string, response: Response, hint: number | null, attempt: number, baseMs: number): number {
  const delay = hint ?? computeBackoffMs(attempt, baseMs);
  queue.hold(key, delay);
  if (hint === null && delay > 0) response.headers.set("retry-after", String(Math.ceil(delay / 1000)));
  return delay;
}

/* ------------------------------------------------------------------ *
 * The bridge fetch (loader.fetch implementation).                    *
 * ------------------------------------------------------------------ */

function decodeBody(body: unknown): string {
  if (typeof body === "string") return body;
  if (body instanceof Uint8Array) return new TextDecoder().decode(body);
  if (body instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(body));
  return "";
}

interface BridgeContext {
  cfg: AccountConfig;
  log: Logger;
  /** Move a rate-limited request to its same-family sibling (default on). */
  rateLimitFallbackEnabled: () => boolean;
  /** Whether models that can skip thinking may think (default off). */
  thinkingEnabled: () => boolean;
}

interface Attempt {
  response: Response;
  /** Set for a 429 worth retrying. */
  retryable429?: { retryAfterMs: number | null };
  delayMs?: number;
  /** A streamed reply keeps its slot until this settles. */
  slotUntil?: Promise<void>;
}

async function bridgeFetch(this: BridgeContext, input: unknown, init?: { method?: string; headers?: unknown; body?: unknown; signal?: AbortSignal }): Promise<Response> {
  const { cfg, log } = this;
  const startedAt = Date.now();

  const method = (init?.method ?? "GET").toUpperCase();
  if (method !== "POST") {
    return errorResponse(405, `CloudBase Bridge only handles POST requests (got ${method}).`, { code: "METHOD_NOT_ALLOWED" });
  }

  // Parse the gateway-converted Chat Completions body.
  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(decodeBody(init?.body));
  } catch {
    return errorResponse(400, "Request body is not valid JSON (expected a Chat Completions object).", { code: "INVALID_REQUEST" });
  }
  if (!isPlainObject(parsedBody) || typeof parsedBody.model === "undefined" || !Array.isArray(parsedBody.messages)) {
    return errorResponse(400, "Request body must be a Chat Completions object with `model` and `messages`.", { code: "INVALID_REQUEST" });
  }
  const body = parsedBody as unknown as ChatCompletionsBody;

  const rawModel = typeof body.model === "string" ? body.model : String(body.model ?? "");
  const model = normalizeModel(rawModel);
  if (!model) {
    return errorResponse(400, "Missing model id after removing the provider prefix.", { code: "INVALID_REQUEST" });
  }

  const stream = body.stream === true;
  const trimmed = trimHistoryImages(body.messages, cfg.historyImages);
  if (trimmed.dropped > 0) log("debug", `omitted ${trimmed.dropped} older tool-loop image(s) from history`);
  if (MODEL_CATALOG[model]?.image === false && trimmed.messages.some(hasImagePart)) {
    return errorResponse(400, `Model ${model} takes text only. Use a model with image input such as hy4-flash, or remove the image from the conversation.`, { code: "IMAGE_INPUT_NOT_SUPPORTED" });
  }

  // Measured before queueing, so an oversized request fails at once.
  const request = buildDirectBody(body, model, trimmed.messages, this.thinkingEnabled());
  let payload = JSON.stringify(request);
  const payloadBytes = new TextEncoder().encode(payload).byteLength;
  if (payloadBytes > MAX_BODY_BYTES) {
    return errorResponse(
      413,
      `Conversation payload too large (${payloadBytes} bytes; limit ${MAX_BODY_BYTES} bytes). Trim the history and retry.`,
      { code: "PAYLOAD_TOO_LARGE" },
    );
  }

  const queue = getAccountQueue(cfg);
  // Rate-limit fallback: after repeated 429s on the requested model, move the
  // same request to its same-family sibling (its own CloudBase resource pool).
  const sibling = this.rateLimitFallbackEnabled() ? RATE_LIMIT_SIBLINGS[model] : undefined;
  const siblingUsable = () => !!sibling && siblingFor(cfg, model) === sibling && !queue.cooldown(sibling);
  let activeModel = model;
  let primary429: Response | undefined;
  const switchToSibling = (why: string, original: Response) => {
    primary429 = original;
    activeModel = sibling!;
    request.model = sibling!;
    payload = JSON.stringify(request);
    log("warn", `${model} ${why}; retrying on sibling model ${sibling}`);
  };

  /**
   * One API call. The timeout covers the wait for the response and then each
   * silent gap, so a long reply that keeps streaming is never cut off.
   */
  const invoke = async (): Promise<Attempt> => {
    log("debug", `call AI API model=${activeModel} stream=${stream} bytes=${payloadBytes}`);
    const idle = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => idle.abort(new Error(`CloudBase sent nothing for ${Math.round(cfg.timeoutMs / 1000)} s`)), cfg.timeoutMs);
    };
    const finish = (attempt: Attempt): Attempt => { clearTimeout(timer); return attempt; };
    arm();
    try {
      const upstream = await fetch(directUrl(cfg), {
        method: "POST",
        // Built here, never logged; the gateway's own headers are not forwarded.
        headers: requestHeaders(cfg, stream),
        body: payload,
        signal: combineSignals(init?.signal, idle.signal),
      });
      if (!upstream.ok) {
        const bodyObj = parseGatewayErrorBody(await upstream.text().catch(() => ""));
        log("warn", `AI API failed status=${upstream.status} code=${bodyObj.code ?? "-"}`);
        return finish(rateLimitResult(mapDirectError(upstream.status, bodyObj), upstream, bodyObj.code));
      }
      const done = (totalTokens: unknown) => log(
        "info",
        `AI API ok model=${activeModel}${activeModel !== model ? ` (rate-limit fallback from ${model})` : ""} stream=${stream} ${Date.now() - startedAt} ms tokens=${typeof totalTokens === "number" ? totalTokens : "n/a"}`,
      );
      if (upstream.body && /text\/event-stream/i.test(upstream.headers.get("content-type") ?? "")) {
        let releaseSlot = () => {};
        const slotUntil = new Promise<void>(resolve => { releaseSlot = resolve; });
        // Also free the slot when nobody reads or cancels the reply any more.
        idle.signal.addEventListener("abort", () => releaseSlot(), { once: true });
        init?.signal?.addEventListener("abort", () => { clearTimeout(timer); releaseSlot(); }, { once: true });
        const relayed = relayStream(upstream.body, rawModel, {
          onChunk: arm,
          onEnd: ({ ok, totalTokens }) => {
            clearTimeout(timer);
            releaseSlot();
            if (ok) done(totalTokens);
            else log("warn", `AI API stream ended early model=${activeModel}`);
          },
        });
        return {
          slotUntil,
          response: new Response(relayed, {
            status: 200,
            headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", "x-accel-buffering": "no" },
          }),
        };
      }
      const text = await upstream.text();
      let parsed: unknown;
      try { parsed = JSON.parse(text); } catch { parsed = undefined; }
      if (isPlainObject(parsed) && isPlainObject(parsed.error)) {
        const bodyObj = parseGatewayErrorBody(text);
        const status = /^429|LIMIT|QUOTA/i.test(bodyObj.code ?? "") ? 429 : 502;
        return finish(rateLimitResult(mapDirectError(status, bodyObj), upstream, bodyObj.code));
      }
      const completion = normalizeCompletion(parsed);
      if (!completion) {
        log("error", "AI API returned an unexpected response");
        return finish({ response: errorResponse(502, "CloudBase returned a reply without `choices[0].message`.", { code: "INVALID_UPSTREAM_RESPONSE" }) });
      }
      // Keep the cache and reasoning details for usage statistics.
      const usage = (parsed as Json).usage;
      if (completion.usage && isPlainObject(usage)) completion.usage = { ...usage, ...completion.usage };
      done(completion.usage?.total_tokens);
      return finish({ response: stream ? sseResponse(completion, rawModel) : jsonCompletionResponse(completion, rawModel) });
    } catch (error) {
      clearTimeout(timer);
      if (init?.signal?.aborted) throw error;
      if (idle.signal.aborted) {
        log("warn", `AI API timeout after ${cfg.timeoutMs} ms (model=${activeModel})`);
        return { response: errorResponse(504, `CloudBase did not answer within ${Math.round(cfg.timeoutMs / 1000)} s. Retry, or raise options.timeoutMs.`, { code: "INVOKE_TIMEOUT" }) };
      }
      const reason = error instanceof Error ? truncate(error.message, 200) : "unknown network error";
      log("error", `AI API network failure: ${reason}`);
      return { response: errorResponse(502, `Could not reach the CloudBase AI API: ${reason}`, { code: "NETWORK_ERROR" }) };
    }
  };

  try {
    let deadline = 0;
    for (let attempt = 0; ; attempt += 1) {
      // Each attempt holds a slot only while calling CloudBase; 429 backoff
      // happens outside it so other requests for this account keep moving.
      const res = await queue.run(cfg.maxConcurrency, init?.signal, async (): Promise<Attempt> => {
        // Time spent waiting for the first slot does not count.
        if (attempt === 0) deadline = Date.now() + cfg.timeoutMs;
        const cooling = queue.cooldown(activeModel);
        if (cooling) {
          if (attempt > 0 || !siblingUsable()) return { response: cooling };
          switchToSibling("cooling down", cooling);
        }
        const result = await invoke();
        // Record the cooldown before releasing the slot, so the next queued
        // request sees it instead of hitting the rate-limited model again.
        if (result.retryable429) {
          result.delayMs = recordDelay(queue, activeModel, result.response, result.retryable429.retryAfterMs, attempt, cfg.rateLimitBaseDelayMs);
        }
        return result;
      }, cfg.queueTimeoutMs);

      if (!res.retryable429) {
        if (primary429 && res.response.status === 404) {
          // The sibling is not served here; remember that and report the original rate limit.
          const key = directUrl(cfg);
          unavailableSiblings.set(key, (unavailableSiblings.get(key) ?? new Set()).add(activeModel));
          log("warn", `sibling model ${activeModel} is unavailable here; returning the original rate limit`);
          return primary429;
        }
        return res.response;
      }
      if (attempt >= cfg.rateLimitMaxRetries) return res.response;
      if (activeModel === model && attempt + 1 >= SIBLING_SWITCH_AFTER && siblingUsable()) {
        switchToSibling(`was rate-limited ${attempt + 1} times`, res.response);
        continue; // separate pool: no need to wait out the requested model's backoff
      }
      const delayMs = res.delayMs ?? 0;
      if (delayMs > MAX_INLINE_BACKOFF_MS || delayMs >= deadline - Date.now()) return res.response;
      log("warn", `rate limited (429) for model=${activeModel}, retrying attempt ${attempt + 1}/${cfg.rateLimitMaxRetries} in ${delayMs} ms`);
      const resumeAt = Date.now() + delayMs;
      do {
        await sleepAbortable(resumeAt - Date.now(), init?.signal);
      } while (Date.now() < resumeAt);
    }
  } catch (error) {
    if (init?.signal?.aborted || !(error instanceof QueueTimeoutError)) throw error;
    log("warn", `queue wait exceeded ${error.waitedMs} ms (model=${model})`);
    return errorResponse(
      429,
      `CloudBase Bridge is busy with earlier requests for this environment (waited ${Math.round(error.waitedMs / 1000)} s); this request was not sent. Retry shortly, or raise maxConcurrency if your CloudBase quota allows it.`,
      { code: "LOCAL_QUEUE_BUSY", headers: { "retry-after": "10" } },
    );
  }
}

/* ------------------------------------------------------------------ *
 * Which models are turned on?                                        *
 * ------------------------------------------------------------------ */

function requestHeaders(cfg: AccountConfig, stream = false): Record<string, string> {
  return {
    "content-type": "application/json",
    accept: stream ? "text/event-stream" : "application/json",
    "user-agent": USER_AGENT,
    authorization: `Bearer ${cfg.apiKey}`,
  };
}

interface Probe {
  state: "on" | "off" | "unknown";
  /** Why the account itself cannot be used, in words for the user. */
  problem?: string;
}

/**
 * CloudBase has no model-list API, but it checks the key, the environment and
 * the model's plan-deduction switch before the request itself. A request
 * without messages therefore tells them apart and generates nothing: 400
 * "messages invalid" for a model that is on, 403 for one that is off
 * (checked against the live API on 2026-12-29).
 */
async function probeModel(cfg: AccountConfig, model: string, signal?: AbortSignal): Promise<Probe> {
  let status: number;
  let code: string;
  try {
    const res = await fetch(directUrl(cfg), {
      method: "POST",
      headers: requestHeaders(cfg),
      body: JSON.stringify({ model, messages: [], max_tokens: 1 }),
      signal: combineSignals(signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)),
    });
    status = res.status;
    code = parseGatewayErrorBody(await res.text()).code ?? "";
  } catch (error) {
    if (signal?.aborted) throw error;
    return { state: "unknown", problem: `连不上云开发，请检查网络。Could not reach CloudBase: ${truncate(error instanceof Error ? error.message : "network error", 160)}` };
  }
  if (MODEL_OFF.test(code)) return { state: "off" };
  if (status === 401 || KEY_REJECTED.test(code)) return { state: "unknown", problem: BAD_KEY };
  if (code === "INVALID_ENV") return { state: "unknown", problem: BAD_ENV };
  if (status < 300 || status === 400 || status === 429) return { state: "on" };
  return status === 403 || status === 404
    ? { state: "off" }
    : { state: "unknown", problem: `云开发返回错误 ${status} ${code}。CloudBase answered ${status} ${code}`.trim() };
}

/** Probe the whole catalog. `problem` is set only when no model gave an answer. */
async function findModels(cfg: AccountConfig): Promise<{ states: Map<string, Probe["state"]>; problem?: string }> {
  const ids = Object.keys(MODEL_CATALOG);
  const states = new Map<string, Probe["state"]>();
  // One first: a bad key or address needs no further requests.
  const first = await probeModel(cfg, ids[0]!);
  if (first.problem) return { states, problem: first.problem };
  states.set(ids[0]!, first.state);
  const rest = ids.slice(1);
  await Promise.all(Array.from({ length: PROBE_PARALLEL }, async () => {
    for (let id = rest.shift(); id; id = rest.shift()) states.set(id, (await probeModel(cfg, id)).state);
  }));
  return { states };
}

/* ------------------------------------------------------------------ *
 * Resource points left (Magpie's usage card).                        *
 * ------------------------------------------------------------------ */

const CLOUD_API_HOST = "tcb.tencentcloudapi.com";
const USAGE_TIMEOUT_MS = 15_000;

interface TempCredential {
  id: string;
  secret: string;
  token: string;
  expiresAt: number;
}

/** Temporary credentials by environment and key; memory only. */
const tempCredentials = new Map<string, TempCredential>();

/**
 * Usage lives in Tencent Cloud's management API, which takes signed requests
 * instead of the API Key. CloudBase trades the key for a credential valid for
 * about 30 minutes; its own CLI and MCP server sign in the same way.
 */
async function tempCredential(cfg: AccountConfig): Promise<TempCredential> {
  const cacheKey = `${cfg.envId}:${cfg.apiKey}`;
  const cached = tempCredentials.get(cacheKey);
  if (cached && cached.expiresAt - Date.now() > 300_000) return cached;
  const res = await fetch(`https://${cfg.envId}.ap-shanghai.tcb-api.tencentcloudapi.com/capi/credential`, {
    method: "POST",
    headers: requestHeaders(cfg),
    body: JSON.stringify({ env: cfg.envId }),
    signal: AbortSignal.timeout(USAGE_TIMEOUT_MS),
  });
  const body: unknown = await res.json().catch(() => undefined);
  const data = isPlainObject(body) && isPlainObject(body.data) ? body.data : undefined;
  const [id, secret, token] = [readString(data, "TmpSecretId"), readString(data, "TmpSecretKey"), readString(data, "Token")];
  if (!id || !secret || !token) {
    const why = isPlainObject(body) ? body.message ?? body.code : undefined;
    throw new Error(truncate(String(why ?? `HTTP ${res.status}`), 160));
  }
  const credential = { id, secret, token, expiresAt: Number(data!.ExpiredTime) * 1000 || Date.now() + 600_000 };
  tempCredentials.set(cacheKey, credential);
  return credential;
}

/** One read from the management API, signed with TC3-HMAC-SHA256. */
async function cloudApi(credential: TempCredential, action: string, params: Json): Promise<Json> {
  // Loaded lazily so the bundle stays import-free.
  const { createHash, createHmac } = await import("node:crypto");
  const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
  const hmac = (key: string | Uint8Array, text: string) => createHmac("sha256", key).update(text);
  const payload = JSON.stringify(params);
  const timestamp = Math.floor(Date.now() / 1000);
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
  const scope = `${date}/tcb/tc3_request`;
  const request = `POST\n/\n\ncontent-type:application/json\nhost:${CLOUD_API_HOST}\n\ncontent-type;host\n${sha256(payload)}`;
  const signingKey = hmac(hmac(hmac(`TC3${credential.secret}`, date).digest(), "tcb").digest(), "tc3_request").digest();
  const signature = hmac(signingKey, `TC3-HMAC-SHA256\n${timestamp}\n${scope}\n${sha256(request)}`).digest("hex");
  const res = await fetch(`https://${CLOUD_API_HOST}/`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `TC3-HMAC-SHA256 Credential=${credential.id}/${scope}, SignedHeaders=content-type;host, Signature=${signature}`,
      "x-tc-action": action,
      "x-tc-version": "2018-06-08",
      "x-tc-timestamp": String(timestamp),
      "x-tc-token": credential.token,
    },
    body: payload,
    signal: AbortSignal.timeout(USAGE_TIMEOUT_MS),
  });
  const body: unknown = await res.json().catch(() => undefined);
  const response = isPlainObject(body) && isPlainObject(body.Response) ? body.Response : undefined;
  if (!response) throw new Error(`${action}: HTTP ${res.status}`);
  if (isPlainObject(response.Error)) throw new Error(truncate(`${action}: ${response.Error.Code}`, 160));
  return response;
}

/** Monthly points of a plan, from its JSON-encoded resource limits. */
function planPoints(list: Json, packageId: string): number | undefined {
  const plan = Array.isArray(list.PackageList) ? list.PackageList.find((p) => isPlainObject(p) && p.PackageName === packageId) as Json | undefined : undefined;
  try {
    const limit = JSON.parse(String(plan?.ResourceLimit));
    const points = Number(limit?.Credits?.MaxSize);
    return points > 0 ? points : undefined;
  } catch {
    return undefined;
  }
}

/** The API gives Beijing time without saying so. */
function beijingTime(value: string | undefined): string | undefined {
  return value && /^[1-9]\d{3}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? `${value.replace(" ", "T")}+08:00` : undefined;
}

/** This billing cycle's resource points, in the shape of Magpie's usage card. */
async function readUsage(cfg: AccountConfig): Promise<Json> {
  const credential = await tempCredential(cfg);
  const EnvId = cfg.envId;
  const [cycle, billing] = await Promise.all([
    cloudApi(credential, "DescribeEnvAccountCircle", { EnvId }),
    cloudApi(credential, "DescribeBillingInfo", { EnvId }),
  ]);
  const start = readString(cycle, "StartTime");
  const end = readString(cycle, "EndTime");
  if (!start || !end) throw new Error("DescribeEnvAccountCircle: no billing cycle");
  const envs = Array.isArray(billing.EnvBillingInfoList) ? billing.EnvBillingInfoList : [];
  const plan = envs.find((env) => isPlainObject(env) && env.EnvId === EnvId) as Json | undefined;
  const packageId = readString(plan, "PackageId");
  const [usage, packages] = await Promise.all([
    cloudApi(credential, "DescribeCreditsUsage", { EnvId, StartDate: start.slice(0, 10), EndDate: end.slice(0, 10) }),
    // Without the plan's total the card still shows what was used.
    packageId ? cloudApi(credential, "DescribeBaasPackageList", { EnvId, PackageName: packageId }).catch(() => ({})) : {},
  ]);
  if (typeof usage.DeductValue !== "number") throw new Error("DescribeCreditsUsage: no usage");

  const points = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 2 });
  const used = usage.DeductValue;
  const limit = packageId ? planPoints(packages, packageId) : undefined;
  const fromPack = Number(usage.PackageDeductValue) || 0;
  const payAsYouGo = Number(usage.ReportValue) || 0;
  const startsAt = beijingTime(start);
  const resetsAt = beijingTime(end);
  return {
    plan: readString(plan, "PackageName"),
    until: beijingTime(readString(plan, "ExpireTime")),
    renew: typeof plan?.IsAutoRenew === "boolean" ? (plan.IsAutoRenew ? "auto" : "off") : undefined,
    windows: [{
      name: "资源点",
      ...(limit ? { amount: used, limit, unit: "credits" } : {}),
      display: [
        limit ? `${points(used)} / ${points(limit)}` : `已用 ${points(used)}`,
        fromPack > 0 ? `资源包 ${points(fromPack)}` : "",
        payAsYouGo > 0 ? `按量 ${points(payAsYouGo)}` : "",
      ].filter(Boolean).join(" · "),
      startsAt,
      resetsAt,
      span: startsAt && resetsAt ? Math.round((Date.parse(resetsAt) - Date.parse(startsAt)) / 1000) : undefined,
      // Requests go on after the plan's points when a pack or pay-as-you-go takes
      // over, so a full bar must not take the account out of use.
      aside: plan?.EnableOverrun === true || fromPack > 0 || payAsYouGo > 0,
    }],
  };
}

/* ------------------------------------------------------------------ *
 * Plugin entry.                                                      *
 * ------------------------------------------------------------------ */

function makeLogger(input: PluginInput | undefined): Logger {
  const appLog = input?.client?.app?.log;
  return (level, message) => {
    if (typeof appLog !== "function") return;
    void Promise.resolve(
      appLog({ level, message, service: "cloudbase-bridge" }),
    ).catch(() => {
      /* logging must never break requests */
    });
  };
}

/**
 * Magpie/OpenCode plugin entry. Only this function and the `_internal`
 * object are exported from the module (every exported *function* is loaded
 * as a plugin by the host).
 */
export const CloudbaseBridge = async (
  input: PluginInput = {},
  options: PluginOptions = {},
) => {
  const log = makeLogger(input);
  const magpieOptions = isPlainObject(input?.magpie?.options) ? input.magpie.options : undefined;
  const thinkingEnabled = () => input.magpie?.option?.(PROVIDER_ID, THINKING_OPTION)
    ?? (options[THINKING_OPTION] ?? magpieOptions?.[THINKING_OPTION]) === true;

  const hooks = {
    config: async (cfg: { provider?: Record<string, Json> } & Json) => {
      cfg.provider ??= {};
      cfg.provider[PROVIDER_ID] ??= {
        name: "CloudBase Bridge",
        // Chat Completions is the API the gateway speaks to our fetch.
        npm: "@ai-sdk/openai-compatible",
        // loader.baseURL always overrides this; keep a harmless placeholder.
        api: `https://placeholder${GATEWAY_SUFFIX_CN}/v1`,
        models: Object.fromEntries(DEFAULT_MODELS.map((id) => [id, modelEntry(MODEL_CATALOG[id]!)])),
      };
    },

    auth: {
      provider: PROVIDER_ID,
      keysUrl: KEYS_URL,
      options: [{
        key: FALLBACK_OPTION,
        label: "hy4 限流时改用 hy4-flash / Use hy4-flash when hy4 is rate-limited",
        description: "After CloudBase rate-limits hy4 twice, retry the request on hy4-flash, which has its own resource pool and costs less. hy4-flash never switches to hy4.",
        default: true,
      }, {
        key: THINKING_OPTION,
        label: "允许模型思考（更慢）/ Let models think (slower)",
        description: "Off: Hunyuan and DeepSeek answer directly, which is faster and uses fewer resource points. On: the agent's thinking level is used. Refresh the model list after changing it to show or hide the levels.",
        default: false,
      }],
      methods: [
        {
          type: "api",
          label: "API 地址 + API Key",
          prompts: [
            {
              type: "text",
              key: "apiUrl",
              message: "API 地址 / API address",
              placeholder: ADDRESS_EXAMPLE,
              validate: (value: unknown) => parseAddress(value)
                ? undefined
                : `请粘贴云开发的 API 地址，形如 ${ADDRESS_EXAMPLE}，或只填环境 ID。Paste the CloudBase API address, or just the environment ID.`,
            },
            {
              type: "password",
              key: "apiKey",
              message: "API Key",
              placeholder: "eyJ…",
              validate: (value: unknown) => cleanKey(value) ? undefined : "请粘贴 API Key。Paste the API Key.",
            },
          ] as unknown as Array<Record<string, unknown>>,
          /** Checks the pair before it is saved, so a wrong paste is reported right away. */
          async authorize(inputs: Json = {}, ctx: { signal?: AbortSignal } = {}) {
            const address = parseAddress(inputs.apiUrl);
            const key = cleanKey(inputs.apiKey);
            const cfg = address && resolveAccountConfig({ key, metadata: address }, options, magpieOptions);
            if (!cfg) return { type: "failed" as const, error: "请填写 API 地址和 API Key。Enter the API address and the API Key." };
            const { problem } = await probeModel(cfg, DEFAULT_MODELS[0]!, ctx?.signal);
            if (problem) return { type: "failed" as const, error: problem };
            // For API-key logins Magpie takes the account's name from `email` only; show the environment.
            return { type: "success" as const, key, metadata: { envId: cfg.envId, region: cfg.region, email: cfg.envId } };
          },
        },
      ],

      async loader(getAuth: () => Promise<AuthData | undefined>) {
        const auth = await getAuth().catch(() => undefined);
        const cfg = resolveAccountConfig(auth, options, magpieOptions);
        if (!cfg) return {};
        if (cfg.gatewayBaseUrl) log("debug", "gatewayBaseUrl override active (testing only)");
        const context: BridgeContext = {
          cfg,
          log,
          rateLimitFallbackEnabled: () => input.magpie?.option?.(PROVIDER_ID, FALLBACK_OPTION)
            ?? (options[FALLBACK_OPTION] ?? magpieOptions?.[FALLBACK_OPTION]) !== false,
          thinkingEnabled,
        };
        return {
          baseURL: gatewayBase(cfg),
          fetch: bridgeFetch.bind(context),
        };
      },

      /** Magpie's own hook: how much of the plan is used. Never affects chat or the sign-in. */
      async usage(getAuth: () => Promise<AuthData | undefined>) {
        const cfg = resolveAccountConfig(await getAuth().catch(() => undefined), options, magpieOptions);
        if (!cfg) return { windows: [] };
        const unavailable = (error: string) => ({ windows: [], signIn: "kept", error });
        if (cfg.region === "intl") return unavailable("国际站暂不支持查看额度。Usage is not available for the international region yet.");
        try {
          return await readUsage(cfg);
        } catch (error) {
          const why = truncate(error instanceof Error ? error.message : "unknown error", 200);
          log("warn", `usage not read: ${why}`);
          return unavailable(`暂时读不到资源点用量，不影响聊天。Could not read resource points: ${why}`);
        }
      },
    },

    provider: {
      id: PROVIDER_ID,

      /** List the models that are turned on in the account's environment. */
      async models(provider: { models?: Record<string, Json> }, ctx?: { auth?: AuthData }) {
        const base = provider.models ?? {};
        const cfg = resolveAccountConfig(ctx?.auth, options, magpieOptions);
        if (!cfg) return base;
        /** Keep the host's list and tell the user why it is not the account's own. */
        const fallback = (why: string) => {
          log("warn", `model list not refreshed: ${why}`);
          const kept = { ...base };
          Object.defineProperty(kept, Symbol.for("magpie.fellBack"), { value: true });
          Object.defineProperty(kept, Symbol.for("magpie.fellBackWhy"), { value: why });
          return kept;
        };
        const { states, problem } = await findModels(cfg);
        if (problem) return fallback(problem);
        // A model that gave no clear answer stays listed if it is one of the defaults.
        const ids = [...states].filter(([id, state]) => state === "on" || (state === "unknown" && DEFAULT_MODELS.includes(id))).map(([id]) => id);
        if (ids.length === 0) return fallback(`还没有可用的模型。${TURN_ON_ZH} No model is available yet. ${TURN_ON_EN}`);
        accountModels.set(directUrl(cfg), new Set(ids));
        log("info", `${ids.length} model(s) turned on: ${ids.join(", ")}`);
        return Object.fromEntries(Object.keys(MODEL_CATALOG).filter((id) => ids.includes(id)).map((id) =>
          [id, withLevels(base[id] ? { ...base[id] } : accountModelEntry(id, base), MODEL_CATALOG[id]!.levels, thinkingEnabled())]));
      },
    },
  };

  return hooks;
};

/* ------------------------------------------------------------------ *
 * Test surface. An object (never a function), so the host will not   *
 * treat it as a plugin; this is the pattern recommended by the       *
 * official Magpie plugin docs.                                       *
 * ------------------------------------------------------------------ */

export const _internal = {
  PLUGIN_VERSION,
  MAX_BODY_BYTES,
  MODEL_CATALOG,
  OMITTED_IMAGE_NOTE,
  parseAddress,
  cleanKey,
  normalizeModel,
  resolveAccountConfig,
  buildDirectBody,
  directUrl,
  trimHistoryImages,
  computeBackoffMs,
};
