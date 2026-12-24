/**
 * CloudBase Bridge — Magpie/OpenCode provider plugin.
 *
 * Chat requests go straight to the OpenAI-compatible CloudBase AI endpoint:
 *
 *   POST https://{envId}.api.tcloudbasegateway.com/v1/ai/cloudbase/chat/completions
 *   Authorization: Bearer <CloudBase API Key>
 *
 * Usage is deducted from the environment's plan (resource points), so the
 * model needs plan deduction (套餐抵扣) turned on in the CloudBase console.
 *
 * Until 0.2.x every request went through a user-deployed cloud function
 * (`aiProxy`), because the growth-plan gift quota was not spendable over
 * HTTP. Since 2026-12-24 that quota is limited to calls started by a mini
 * program, which leaves the function without a purpose for chat. It remains
 * available behind the `use_cloud_function` option, and image generation
 * (functions connected to another image provider) always uses it.
 *
 * Magpie plugin contract (verified against https://usemagpie.ai/docs/zh/plugins
 * on 2026-11-09):
 * - The module must only export the plugin entry function(s); every exported
 *   function is treated as a plugin by the host. Test helpers live on the
 *   exported `_internal` object (recommended by the official docs).
 * - `loader(getAuth, provider)` may return a custom `fetch(input, init)`; the
 *   gateway already converts agent requests into Chat Completions and hands
 *   them to that fetch. We never need a local HTTP server.
 * - Model-availability errors must be answered with 403/404 (never 401) so
 *   the gateway treats them as model rejections instead of a dead login.
 * - `dist/` must be committed so the GitHub-topic discovery path can load
 *   the plugin straight from the repository.
 */

/* ------------------------------------------------------------------ *
 * Version & constants (single source of truth; no imports allowed —  *
 * this file is bundled standalone into dist/index.js).               *
 * ------------------------------------------------------------------ */

export const PLUGIN_VERSION = "0.3.0" as const;

/** Requested provider id. If Magpie already uses it, the host renames the
 * provider to `cloudbase-plugin`; both prefixes are accepted on input. */
const PROVIDER_ID = "cloudbase";
const PROVIDER_ID_FALLBACK_PREFIX = "cloudbase-plugin/";

const DEFAULT_FUNCTION_NAME = "aiProxy";
const IMAGE_MODEL = "hy-image-v3.5-preview";
const IMAGE_FUNCTION = "generateImage";
const IMAGE_OPTION = "image_generation";
/** Send chat through the deployed aiProxy function, as 0.2.x did. */
const FUNCTION_OPTION = "use_cloud_function";
/**
 * Listing only. Since 2026-12-24 CloudBase refuses plugin calls that would use
 * the growth-plan gift quota; the personal plan cannot turn on plan deduction
 * for DeepSeek, and no plan covers image generation. Requests that still name
 * these models are forwarded, so CloudBase's own answer reaches the agent.
 */
const RESTRICTED_OPTION = "show_restricted_models";
const RESTRICTED_MODELS: ReadonlySet<string> = new Set(["deepseek-v4.1-flash", "deepseek-v4.1-flash-1017", IMAGE_MODEL]);
const INLINE_OPTION = "image_inline_preview";
const SAVE_OPTION = "image_save_local";
/** Where generated images are saved (Codex always; other clients only with SAVE_OPTION). */
const DEFAULT_IMAGE_DIR = "~/Downloads/CloudBase";
const IMAGE_DOWNLOAD_TIMEOUT_MS = 60_000;
const IMAGE_DOWNLOAD_MAX_BYTES = 40 * 1024 * 1024;
const IMAGE_ENTRY = {
  name: "Hunyuan Image 3.5 Preview (prompt → URL)",
  tool_call: false,
  modalities: { input: ["text"], output: ["text"] },
};
const DEFAULT_TIMEOUT_MS = 150_000; // gateway invoke waits for the function; keep above the recommended 120 s function timeout
// A CloudBase event function takes a synchronous event of up to 6 MB.
const DEFAULT_MAX_EVENT_BYTES = 6 * 1024 * 1024;
/** Direct API: a 12 MiB body was accepted on 2026-12-24; larger ones are untested. */
const DIRECT_MAX_BODY_BYTES = 13 * 1024 * 1024;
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
/** Upstream limit enforced by aiProxy; extra tools are trimmed here so no redeploy is needed. */
const MAX_FORWARDED_TOOLS = 128;
/**
 * Transient 429 backoff without a Retry-After hint: 1 s, 2 s, 4 s, 8 s.
 * CloudBase's growth-plan 429s are short capacity blips (no hint, unrelated to
 * request count, concurrency or tokens per minute in tests on 2026-12-20), so
 * the first retry should be quick; four retries keep roughly the old total
 * patience (2.5 + 5 + 10 s) before the error reaches the agent.
 */
const DEFAULT_RATE_LIMIT_BASE_DELAY_MS = 1_000;
/**
 * Same-family model a rate-limited chat request may move to. CloudBase
 * documents that each model has its own resource pool and suggests switching
 * models when one is saturated (docs.cloudbase.net/ai/ai-inspire-plan).
 * Only versions of the same model line (DeepSeek to DeepSeek, Hunyuan 4 to
 * Hunyuan 4) with the same reasoning levels and image support. hy3 has no
 * sibling: it has a smaller context window and takes no images.
 */
const RATE_LIMIT_SIBLINGS: Readonly<Record<string, string>> = {
  "deepseek-v4.1-flash-1017": "deepseek-v4.1-flash",
  "deepseek-v4.1-flash": "deepseek-v4.1-flash-1017",
  // One way only: hy4 costs about six times as many plan points as hy4-flash,
  // so a rate limit must not move a request to the dearer model.
  "hy4": "hy4-flash",
  // hy4-preview is officially succeeded by hy4.
  "hy4-preview": "hy4",
};
/** 429s on the requested model before moving to its sibling. */
const SIBLING_SWITCH_AFTER = 2;
const FALLBACK_OPTION = "rate_limit_fallback";
/** First aiProxy release whose SDK socket timeout is not the 15 s default. */
const MIN_AIPROXY_VERSION = "1.3.1";
const DEFAULT_RATE_LIMIT_MAX_RETRIES = 4;
const MAX_TOOL_NAME_LENGTH = 128;
const USER_AGENT = `opencode-cloudbase-bridge/${PLUGIN_VERSION}`;

const GATEWAY_SUFFIX_CN = ".api.tcloudbasegateway.com";
const GATEWAY_SUFFIX_INTL = ".api.intl.tcloudbasegateway.com";

/**
 * Model catalog (text chat models).
 *
 * Sources:
 * - https://docs.cloudbase.net/ai/ai-inspire-plan-new-models (checked
 *   2026-11-09): `hy4-preview` (1M ctx), `hy3` (256K ctx) and
 *   `deepseek-v4.1-flash` (1M ctx) are the growth-plan gift-quota text
 *   models; no console opt-in needed.
 * - 2026-11-23 model refresh: my environment now also offers `hy4` and
 *   `hy4-flash` (both enabled here), alongside `deepseek-v4.1-flash-1017`
 *   which I verified through aiProxy earlier (2026-11). Availability may
 *   differ per environment — CloudBase answers `AI_MODEL_NOT_SUPPORTED`
 *   where a model is not available, and the per-account model list follows
 *   the deployed function's allowlist (see the `provider.models` hook).
 *   Official docs do not list `hy4-flash` yet; its 1M context follows the
 *   hy4 family — adjust if your console says otherwise.
 * - `hy-image-v3.5-preview` is an image-generation model and is NOT in this
 *   chat catalog: the optional prompt-to-URL adapter routes separately.
 *
 * `verified` means "enabled by default", not "officially documented".
 * `image` follows the 图片 column of
 * https://docs.cloudbase.net/ai/available-models (checked 2026-11-24);
 * `hy4-preview` is not in that table and is served as `hy4` from
 * 2026-12-07.
 */
interface ModelSpec {
  name: string;
  context: number;
  output: number;
  verified: boolean;
  image: boolean;
}

/** Thinking levels offered per model when calling the API directly. */
const HY4_LEVELS = ["none", "low", "high"];
const DEEPSEEK_LEVELS = ["none", "low", "high", "max"];
const DIRECT_LEVELS: Readonly<Record<string, readonly string[]>> = {
  "hy4-flash": HY4_LEVELS,
  "hy4": HY4_LEVELS,
  "hy4-preview": HY4_LEVELS,
  "hy3": HY4_LEVELS,
  "deepseek-v4.1-flash": DEEPSEEK_LEVELS,
  "deepseek-v4.1-flash-1017": DEEPSEEK_LEVELS,
};

const MODEL_CATALOG: Readonly<Record<string, ModelSpec>> = {
  "hy4-flash": { name: "Hunyuan 4 Flash", context: 1_000_000, output: 16_384, verified: true, image: true },
  "hy4": { name: "Hunyuan 4", context: 1_000_000, output: 16_384, verified: true, image: true },
  "hy4-preview": { name: "Hunyuan 4 Preview", context: 1_000_000, output: 16_384, verified: true, image: true },
  "hy3": { name: "Hunyuan 3", context: 262_144, output: 16_384, verified: true, image: false },
  "deepseek-v4.1-flash": { name: "DeepSeek V4.1 Flash", context: 1_000_000, output: 16_384, verified: true, image: true },
  "deepseek-v4.1-flash-1017": { name: "DeepSeek V4.1 Flash 1017", context: 1_000_000, output: 16_384, verified: true, image: true },
};

/** Host-facing model entry. `modalities` tells the gateway and its agents
 * which models can be sent images. */
function modelEntry(spec: ModelSpec): Json {
  return {
    name: spec.name,
    limit: { context: spec.context, output: spec.output },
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
 * Entry for a model the function's allowlist returned but the host's list
 * (`provider.models`) lacks. Per the Magpie plugin docs that list is in the
 * host's model shape (`capabilities.input.image`), not the config-hook shape
 * (`modalities`), so the entry takes its structure from a sibling already in
 * the list. The sibling's own settings (prices, options, headers, variants)
 * are not carried over.
 */
function accountModelEntry(id: string, base: Record<string, Json>): Json {
  const spec = MODEL_CATALOG[id];
  const name = spec ? spec.name : id;
  const limit = { context: spec ? spec.context : 131_072, output: spec ? spec.output : 16_384 };
  const template = Object.values(base).find((model) => isPlainObject(model) && isPlainObject(model.capabilities));
  if (!template) {
    return spec ? modelEntry(spec) : { name, limit, tool_call: true };
  }
  const capabilities = template.capabilities as Json;
  const entry: Json = {
    ...template,
    id,
    name,
    limit,
    capabilities: {
      ...capabilities,
      reasoning: false,
      toolcall: true,
      input: { ...(isPlainObject(capabilities.input) ? capabilities.input : {}), text: true, image: spec ? spec.image : true },
    },
  };
  if (isPlainObject(template.api)) entry.api = { ...template.api, id };
  if (isPlainObject(template.cost)) entry.cost = zeroNumbers(template.cost);
  for (const key of ["options", "headers", "variants"]) {
    if (isPlainObject(template[key])) entry[key] = {};
  }
  return entry;
}

/** Advertise the thinking levels a client may choose; mutates and returns `entry`. */
function withLevels(entry: Json, levels: readonly string[]): Json {
  if (levels.length === 0) return entry;
  if (isPlainObject(entry.capabilities)) entry.capabilities = { ...entry.capabilities, reasoning: true };
  else entry.reasoning = true;
  const variants = isPlainObject(entry.variants) ? entry.variants : {};
  entry.variants = Object.fromEntries(levels.map(level => [level, {
    ...(isPlainObject(variants[level]) ? variants[level] : {}), reasoningEffort: level,
  }]));
  return entry;
}

function withImageModel(models: Record<string, Json>, enabled: boolean, base: Record<string, Json>): Record<string, Json> {
  if (enabled === Object.hasOwn(models, IMAGE_MODEL)) return models;
  if (!enabled) {
    const { [IMAGE_MODEL]: _, ...chat } = models;
    return chat;
  }
  const entry = base[IMAGE_MODEL] ?? accountModelEntry(IMAGE_MODEL, base);
  const image = base[IMAGE_MODEL] ?? (isPlainObject(entry.capabilities)
    ? { ...entry, name: IMAGE_ENTRY.name, capabilities: { ...entry.capabilities, toolcall: false,
      input: { text: true, image: false }, output: { text: true, image: false } } }
    : IMAGE_ENTRY);
  return { ...models, [IMAGE_MODEL]: image };
}

/* ------------------------------------------------------------------ *
 * Minimal structural types (no runtime dependencies).                *
 * ------------------------------------------------------------------ */

type Json = Record<string, unknown>;

interface AuthData {
  type?: string;
  key?: string;
  metadata?: Record<string, unknown>;
}

interface AccountConfig {
  apiKey: string;
  envId: string;
  functionName: string;
  region: "cn" | "intl";
  timeoutMs: number;
  maxConcurrency: number;
  rateLimitMaxRetries: number;
  rateLimitBaseDelayMs: number;
  queueTimeoutMs: number;
  /** Tool-loop images kept in history; 0 keeps them all. */
  historyImages: number;
  gatewayBaseUrl?: string; // advanced/testing override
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
  envId?: string;
  /** Retry a rate-limited request on another version of the same model (default true). */
  rate_limit_fallback?: boolean;
  functionName?: string;
  image_generation?: boolean;
  show_restricted_models?: boolean;
  /** Send chat through the deployed aiProxy function instead of the AI API. */
  use_cloud_function?: boolean;
  image_inline_preview?: boolean;
  image_save_local?: boolean;
  /** Directory for saved images; `~` expands to the home directory. */
  imageDownloadDir?: string;
  region?: "cn" | "intl";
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

interface ChatCompletionMessage {
  role: string;
  content: unknown;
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

function isValidFunctionName(name: string): boolean {
  // Pattern from the CloudBase functions OpenAPI: ^[a-zA-Z][a-zA-Z0-9_-]{0,58}[a-zA-Z0-9]$
  return /^[a-zA-Z][a-zA-Z0-9_-]{0,58}[a-zA-Z0-9]$/.test(name);
}

function gatewayBase(cfg: AccountConfig): string {
  if (cfg.gatewayBaseUrl) return cfg.gatewayBaseUrl.replace(/\/+$/, "");
  const host = cfg.region === "intl"
    ? `${cfg.envId}${GATEWAY_SUFFIX_INTL}`
    : `${cfg.envId}${GATEWAY_SUFFIX_CN}`;
  return `https://${host}`;
}

function invokeUrl(cfg: AccountConfig, name = cfg.functionName): string {
  return `${gatewayBase(cfg)}/v1/functions/${encodeURIComponent(name)}`;
}

function directUrl(cfg: AccountConfig): string {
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

/**
 * Map a gateway-level error (the CloudBase HTTP API answered non-2xx with
 * {code, message, requestId}) to an OpenAI-style response with the right
 * status semantics for Magpie failover:
 * - 401 only for genuinely bad credentials (marks the account for re-login);
 * - 403/404 for model/channel problems (gateway treats them as model
 *   rejections, per the Magpie plugin docs);
 * - 429 for quota/concurrency so failover can try another model/account;
 * - 504 for timeouts, 502 for function failures.
 */
function mapGatewayError(
  status: number,
  body: { code?: string; message?: string; requestId?: string },
  functionName = DEFAULT_FUNCTION_NAME,
): Response {
  const code = body.code ?? `HTTP_${status}`;
  const upstream = truncate(body.message ?? "(no message)", 300);
  const requestId = body.requestId;
  switch (code) {
    case "PERMISSION_DENIED":
    case "ACTION_FORBIDDEN":
    case "INVALID_TOKEN":
    case "TOKEN_EXPIRED":
      return errorResponse(
        401,
        `CloudBase rejected the API key (code: ${code}). Re-run \`magpie plugin login cloudbase\` with a valid server-side API Key. Upstream: ${upstream}`,
        { code, requestId },
      );
    case "EXCEED_AUTHORITY":
      return errorResponse(
        403,
        `The cloud function rejected the caller (EXCEED_AUTHORITY). Check the ${functionName} cloud function security rules in the CloudBase console. Upstream: ${upstream}`,
        { code, requestId },
      );
    case "FUNCTIONS_NOT_FOUND":
    case "FUNCTIONS_QUALIFIER_NOT_FOUND":
      return errorResponse(
        404,
        `Cloud function not found (code: ${code}). Deploy ${functionName} to this environment first. Upstream: ${upstream}`,
        { code, requestId },
      );
    case "AI_CHANNEL_NOT_ALLOWED":
      return errorResponse(
        403,
        `CloudBase refused the AI channel (AI_CHANNEL_NOT_ALLOWED). Check that ${functionName} uses @cloudbase/node-sdk in the same environment and that this invocation source is eligible. Upstream: ${upstream}`,
        { code, requestId },
      );
    case "AI_MODEL_NOT_SUPPORTED":
    case "AI_MODEL_DISABLED":
    case "AI_MODEL_NOT_FOUND":
      return errorResponse(
        404,
        `Model rejected by CloudBase (code: ${code}). Check that the model id is enabled/available in this environment. Upstream: ${upstream}`,
        { code, requestId },
      );
    case "EXCEED_TOKEN_QUOTA_LIMIT":
    case "EXCEED_QUOTA":
      return errorResponse(
        429,
        `CloudBase AI quota exceeded (code: ${code}). Buy/renew the Token resource pack or switch models. Upstream: ${upstream}`,
        { code, requestId },
      );
    case "EXCEED_CONCURRENT_REQUEST_LIMIT":
    case "FUNCTIONS_EXCEED_RESOURCE_LIMIT":
    case "EXCEED_RATE_LIMIT":
    case "RATE_LIMITED":
    case "TOO_MANY_REQUESTS":
      return errorResponse(
        429,
        `CloudBase concurrency/rate limit reached (code: ${code}). Retry later or lower magpie.maxConcurrency for this provider.`,
        { code, requestId },
      );
    case "FUNCTIONS_TIME_LIMIT_EXCEEDED":
      return errorResponse(
        504,
        `The ${functionName} cloud function timed out (FUNCTIONS_TIME_LIMIT_EXCEEDED). Check its timeout in the CloudBase console/CLI. Upstream: ${upstream}`,
        { code, requestId },
      );
    case "FUNCTIONS_INVOCATION_FAILED":
    case "FUNCTIONS_MEMORY_LIMIT_EXCEEDED":
    case "FUNCTIONS_STATUS_ABNORMAL":
      return errorResponse(
        502,
        `The ${functionName} cloud function failed (code: ${code}). Check function logs in the CloudBase console. Upstream: ${upstream}`,
        { code, requestId },
      );
    default:
      return errorResponse(
        status >= 500 ? 502 : status,
        `CloudBase request failed (code: ${code}). Upstream: ${upstream}`,
        { code, requestId },
      );
  }
}

function refusedCallMessage(code: string, upstream: string): string {
  return `CloudBase 拒绝了这次模型调用（${code}）。自 2026-12-24 起，经插件的调用不能再使用成长计划赠送额度；请在云开发控制台「AI → 生文模型」打开该模型的「套餐抵扣」（需资源点套餐，会消耗资源点）。 CloudBase refused this model call: since 2026-12-24 plugin calls cannot use the growth-plan gift quota. Turn on plan deduction for the model in the CloudBase console (resource-point plan required; uses points). ${upstream}`;
}

/** Map an error answered by the CloudBase AI API (direct mode). */
function mapDirectError(status: number, body: { code?: string; message?: string; requestId?: string }): Response {
  const code = body.code ?? `HTTP_${status}`;
  const upstream = truncate(body.message ?? "(no message)", 400);
  const options = { code, requestId: body.requestId };
  if (code === "AI_CHANNEL_NOT_ALLOWED") return errorResponse(403, refusedCallMessage(code, upstream), options);
  if (/^AI_MODEL_(NOT_SUPPORTED|DISABLED|NOT_FOUND)$/.test(code)) {
    return errorResponse(404, `CloudBase does not serve this model in the environment (code: ${code}). Check that it is listed and 套餐抵扣 is on under AI → 生文模型. Upstream: ${upstream}`, options);
  }
  if (status === 401 || code === "INVALID_CREDENTIALS") {
    return errorResponse(401, `CloudBase rejected the API key (code: ${code}). Sign in again with a valid server-side API Key of this environment. Upstream: ${upstream}`, options);
  }
  if (PERMANENT_QUOTA_CODES.has(code)) {
    return errorResponse(429, `CloudBase AI quota exceeded (code: ${code}). Check the plan's remaining resource points in the console. Upstream: ${upstream}`, options);
  }
  if (status === 429) return errorResponse(429, `CloudBase rate limit reached (code: ${code}). Upstream: ${upstream}`, options);
  return errorResponse(status >= 500 ? 502 : status, `CloudBase AI request failed (code: ${code}). Upstream: ${upstream}`, options);
}

/**
 * Map an error envelope returned by aiProxy itself
 * ({ error: { code, message } } inside a 200 response).
 */
function mapFunctionError(
  err: Json,
  requestId?: string,
): Response {
  const code = err.code === 429 || err.code === 403 ? String(err.code) : typeof err.code === "string" ? err.code : "UPSTREAM_ERROR";
  const message = typeof err.message === "string" ? truncate(err.message, 400) : "aiProxy returned an error without a message.";
  const innerRequestId = typeof err.requestId === "string" ? err.requestId : requestId;
  switch (code) {
    case "INVALID_REQUEST":
    case "IMAGE_INPUT_NOT_SUPPORTED":
    case "AI_MODEL_PARAM_INVALID":
      return errorResponse(400, message, { code, requestId: innerRequestId });
    case "MODEL_NOT_ALLOWED":
    case "AI_MODEL_NOT_SUPPORTED":
    case "AI_MODEL_DISABLED":
    case "AI_MODEL_NOT_FOUND":
      return errorResponse(404, message, { code, requestId: innerRequestId });
    case "AI_CHANNEL_NOT_ALLOWED":
    case "403":
      // The SDK reduces the gateway's AI_CHANNEL_NOT_ALLOWED to a bare 403.
      // Answer 403, not 502, so agents stop resending a refused request.
      if (err.ok === false) {
        return errorResponse(
          403,
          `CloudBase 拒绝了这次生图（${code}）。自 2026-12-24 起，经插件的调用不能再使用成长计划赠送额度，套餐资源点也不能抵扣生图。 CloudBase refused this image request: plugin calls cannot use the growth-plan gift quota since 2026-12-24, and plan points do not cover image generation. ${message}`,
          { code, requestId: innerRequestId },
        );
      }
      return errorResponse(
        403,
        refusedCallMessage(code, message),
        { code, requestId: innerRequestId },
      );
    case "429":
    case "EXCEED_TOKEN_QUOTA_LIMIT":
    case "EXCEED_QUOTA":
    case "EXCEED_CONCURRENT_REQUEST_LIMIT":
    case "FUNCTIONS_EXCEED_RESOURCE_LIMIT":
    case "EXCEED_RATE_LIMIT":
    case "RATE_LIMITED":
    case "TOO_MANY_REQUESTS":
      return errorResponse(429, message, { code, requestId: innerRequestId });
    case "TCB_ENV_MISSING":
      return errorResponse(
        502,
        message,
        { code, requestId: innerRequestId, headers: { "x-magpie-sign-in": "kept" } },
      );
    case "UPSTREAM_ERROR":
      if (/\(429\)|rate.?limit|too many requests/i.test(message)) {
        return errorResponse(429, message, { code, requestId: innerRequestId });
      }
      return errorResponse(502, message, { code, requestId: innerRequestId });
    case "FUNCTIONS_TIME_LIMIT_EXCEEDED":
      return errorResponse(502, message, { code, requestId: innerRequestId });
    case "ESOCKETTIMEDOUT":
    case "ETIMEDOUT":
      // aiProxy before 1.3.1 left the SDK at its 15 s socket timeout, so every
      // longer reply failed this way and the agent kept resending it.
      return errorResponse(
        502,
        `The model call inside aiProxy timed out (${code}). If replies longer than about 15 s always fail, the deployed aiProxy is older than ${MIN_AIPROXY_VERSION}: redeploy the latest aiProxy (see docs/deploy-aiproxy.md). ${message}`,
        { code, requestId: innerRequestId },
      );
    default:
      return errorResponse(502, message, { code, requestId: innerRequestId });
  }
}

/* ------------------------------------------------------------------ *
 * Chat Completions <-> aiProxy adapters.                             *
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

function buildInvokeEvent(body: ChatCompletionsBody, model: string, messages: unknown[] = body.messages): Json {
  const event: Json = { action: "chat", model, messages };
  if (body.reasoning_effort != null) event.reasoning_effort = body.reasoning_effort;
  if (body.thinking != null) event.thinking = body.thinking;
  if (typeof body.temperature === "number" && Number.isFinite(body.temperature)) {
    event.temperature = body.temperature;
  }
  if (typeof body.top_p === "number" && Number.isFinite(body.top_p)) {
    event.topP = body.top_p;
  }
  const maxTokens = typeof body.max_completion_tokens === "number" ? body.max_completion_tokens : body.max_tokens;
  if (typeof maxTokens === "number" && Number.isInteger(maxTokens) && maxTokens > 0) {
    event.maxTokens = maxTokens;
  }
  if (Array.isArray(body.tools) && body.tools.length > 0) {
    const tools = selectTools(body.tools, body.tool_choice, body.messages);
    if (tools.length > 0) {
      event.tools = tools;
      if (body.tool_choice !== undefined && body.tool_choice !== null) {
        event.toolChoice = body.tool_choice;
      }
    }
  }
  return event;
}

/** Nearest level the model offers for a requested effort; undefined when it has none. */
function directEffort(model: string, effort: unknown): string | undefined {
  const levels = DIRECT_LEVELS[model];
  if (!levels || typeof effort !== "string") return undefined;
  if (levels.includes(effort)) return effort;
  if (effort === "no_think") return "none";
  if (effort === "minimal") return "low";
  if (effort === "medium") return "high";
  return ["xhigh", "max", "ultra"].includes(effort) ? levels.at(-1) : undefined;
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

/** Chat Completions body for the direct AI API. */
function buildDirectBody(body: ChatCompletionsBody, model: string, messages: unknown[]): Json {
  const event = buildInvokeEvent(body, model, messages);
  const out: Json = { model, messages: messages.map(directMessage), stream: body.stream === true };
  if (out.stream) out.stream_options = { include_usage: true };
  if (event.temperature !== undefined) out.temperature = event.temperature;
  if (event.topP !== undefined) out.top_p = event.topP;
  if (event.maxTokens !== undefined) out.max_tokens = event.maxTokens;
  if (event.tools) out.tools = event.tools;
  if (event.toolChoice !== undefined) out.tool_choice = event.toolChoice;
  const mode = isPlainObject(body.thinking) ? body.thinking.type : undefined;
  const effort = mode === "disabled" ? "none" : directEffort(model, body.reasoning_effort);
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

function textContent(content: unknown): string {
  return typeof content === "string" ? content.trim()
    : Array.isArray(content) && content.every(part => isPlainObject(part) && part.type === "text" && typeof part.text === "string")
      ? content.map(part => part.text).join("\n").trim() : "";
}

function isDshTitleRequest(messages: unknown[]): boolean {
  const last = messages.at(-1);
  return isPlainObject(last) && last.role === "user" &&
    /^(?:Generate the session title from this JSON array of human messages:|Update the session title from this JSON object:)/.test(textContent(last.content)) &&
    messages.some(m => isPlainObject(m) && (m.role === "system" || m.role === "developer") && textContent(m.content)
      .includes("Create a concise title for an AI coding-assistant session from the supplied human messages."));
}

function isDshClock(prompt: string): boolean {
  return /^Time sampled while preparing turn \d+, step \d+: .+\r?\nBrowser time zone for this request: .+\r?\nElapsed since the preceding (?:model-visible message|step context): .+\.$/.test(prompt);
}

function isReminder(prompt: string): boolean {
  return prompt.startsWith("<system-reminder>") && prompt.endsWith("</system-reminder>");
}

function isDshConversation(messages: unknown[]): boolean {
  return messages.some(m => {
    if (!isPlainObject(m)) return false;
    if (m.role === "system" || m.role === "developer")
      return textContent(m.content).includes("You are an AI agent powered by DeepSeek Harness.");
    // The Web preset can omit harness identity but append a tagged session snapshot or clock.
    if (m.role !== "user") return false;
    const text = textContent(m.content);
    return isDshClock(text) || (isReminder(text) &&
      text.startsWith("<system-reminder>\nThe following information describes your current session") &&
      text.includes("\nCurrent DSH file policy"));
  });
}

/** Codex (desktop app, CLI, IDE) sends its base instructions as a system/developer message. */
function isCodexConversation(messages: unknown[]): boolean {
  return messages.some(m => isPlainObject(m) && (m.role === "system" || m.role === "developer") &&
    /^\s*You are Codex\b/.test(textContent(m.content)));
}

/** Context Codex injects as user-role messages (environment, skills, AGENTS.md…); never an image prompt. */
function isCodexContext(prompt: string): boolean {
  return /^<(environment_context|user_instructions|skill|turn_aborted|user_shell_command|subagent_notification|send_user_message_question_reply)\b/.test(prompt) ||
    prompt.startsWith("# AGENTS.md instructions");
}

type ImageClient = "dsh" | "codex" | "plain";

function imageEvent(messages: unknown[], client: ImageClient): Json | null {
  let candidate = "";
  for (let i = messages.length - 1; i >= 0; --i) {
    const m = messages[i];
    // Codex interleaves developer context (time, plugins) with the current turn.
    if (client === "codex" && isPlainObject(m) && (m.role === "system" || m.role === "developer")) continue;
    if (!isPlainObject(m) || m.role !== "user") break;
    const prompt = textContent(m.content);
    if (client === "dsh" && (isReminder(prompt) || isDshClock(prompt))) continue;
    if (client === "codex" && isCodexContext(prompt)) continue;
    // Unknown additional user-role context: don't guess which text should incur a charge.
    if (!prompt || candidate) return null;
    candidate = prompt;
    if (client === "plain") break;
  }
  return candidate ? { prompt: candidate } : null;
}

function validImageUrl(result: unknown): string | null {
  if (!isPlainObject(result) || typeof result.url !== "string" || !/^https:\/\/[^\s]+$/i.test(result.url)) return null;
  try {
    const url = new URL(result.url);
    if (url.username || url.password) return null;
  } catch { return null; }
  return result.url;
}

/** Markdown link destination; angle brackets only when the target needs them. */
function rawDestination(target: string): string {
  return /[\s()]/.test(target) ? `<${target}>` : target;
}

interface SavedImage { path: string; error?: undefined }
interface SaveFailure { path?: undefined; error: string }

function imageCompletion(result: unknown, inline: boolean, saved?: SavedImage | SaveFailure, client: ImageClient = "plain"): NormalizedCompletion | null {
  const url = validImageUrl(result);
  if (!url) return null;
  let content = url;
  if (client === "codex") {
    // Codex's Markdown renderer blocks remote images but renders absolute local paths
    // (click to preview). Its parser does not decode entities, so links stay raw.
    if (/[<>\\\u0000-\u001f\u007f]/u.test(url)) return null;
    const original = `[打开原图](<${url}>)`;
    if (saved?.path) {
      const local = rawDestination(saved.path);
      const name = saved.path.split(/[\\/]/).pop() ?? saved.path;
      content = `![生成的图片](${local})\n\n已保存到本机：[${name}](${local}) · ${original}`;
    } else {
      content = `图片已生成，但自动下载失败（${saved?.error ?? "未知原因"}），链接过期前请手动保存：\n\n${original}\n\n${url}`;
    }
    return normalizeCompletion({ choices: [{ message: { content }, finish_reason: "stop" }] });
  }
  if (inline) {
    // Keep the signed URL intact after Markdown decodes the angle-bracket destination.
    if (/[<>\\\u0000-\u001f\u007f]/u.test(content)) return null;
    const destination = `<${content.replaceAll("&", "&amp;")}>`;
    content = `![生成的图片](${destination})\n\n[打开原图](${destination})`;
  }
  if (saved?.path) content += `\n\n已保存到本机：${saved.path}`;
  else if (saved?.error) content += `\n\n（自动下载失败：${saved.error}）`;
  return normalizeCompletion({ choices: [{ message: { content }, finish_reason: "stop" }] });
}

const IMAGE_EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg", "image/webp": "webp", "image/gif": "gif" };

function sniffImageExtension(bytes: Uint8Array): string | null {
  const at = (i: number) => bytes[i] ?? -1;
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return "png";
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return "jpg";
  if (at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x38) return "gif";
  if (at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 &&
    at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50) return "webp";
  return null;
}

function imageFileStamp(date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}

/**
 * Download a generated image into `dir` before its signed URL expires.
 * Node built-ins are loaded lazily so the bundle stays import-free.
 */
async function saveImageLocally(url: string, dir: string, signal?: AbortSignal): Promise<SavedImage | SaveFailure> {
  try {
    const [fs, os, path] = await Promise.all([import("node:fs/promises"), import("node:os"), import("node:path")]);
    const target = path.resolve(dir === "~" ? os.homedir() : dir.startsWith("~/") ? path.join(os.homedir(), dir.slice(2)) : dir);
    const response = await fetch(url, { signal: combineSignals(signal, AbortSignal.timeout(IMAGE_DOWNLOAD_TIMEOUT_MS)) });
    if (!response.ok) return { error: `下载返回 HTTP ${response.status}` };
    const declared = Number(response.headers.get("content-length"));
    if (declared > IMAGE_DOWNLOAD_MAX_BYTES) return { error: "图片超过 40 MiB" };
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = response.body?.getReader();
    if (!reader) return { error: "下载结果为空" };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > IMAGE_DOWNLOAD_MAX_BYTES) {
        await reader.cancel().catch(() => undefined);
        return { error: "图片超过 40 MiB" };
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    const type = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    const ext = sniffImageExtension(bytes) ?? IMAGE_EXTENSIONS[type];
    if (!ext) return { error: "下载内容不是图片" };
    await fs.mkdir(target, { recursive: true });
    const base = `cloudbase-${imageFileStamp()}`;
    for (let n = 0; n < 100; ++n) {
      const file = path.join(target, `${base}${n ? `-${n}` : ""}.${ext}`);
      try {
        await fs.writeFile(file, bytes, { flag: "wx", mode: 0o644 });
        return { path: file };
      } catch (error) {
        if ((error as { code?: string }).code !== "EEXIST") throw error;
      }
    }
    return { error: "无法生成不重名的文件名" };
  } catch (error) {
    if (signal?.aborted) throw error;
    const name = (error as { name?: string }).name;
    return { error: name === "TimeoutError" ? "下载超时" : truncate(String((error as Error)?.message ?? error), 120) };
  }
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

/**
 * Validate the aiProxy reply (an OpenAI Chat Completions object) well enough
 * to adapt it. Returns null when the shape is unusable.
 */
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
 * Account configuration (login metadata > plugin options > defaults). *
 * ------------------------------------------------------------------ */

function readMetadataString(metadata: Json | undefined, key: string): string | undefined {
  const value = metadata?.[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function resolveAccountConfig(
  auth: AuthData | undefined | null,
  options: PluginOptions | undefined,
  inputMagpieOptions: Json | undefined,
): AccountConfig | null {
  const apiKey = typeof auth?.key === "string" && auth.key.length > 0 ? auth.key : null;
  if (!apiKey) return null;

  const metadata = isPlainObject(auth?.metadata) ? auth.metadata : undefined;
  const mergedOptions: Json = { ...(inputMagpieOptions ?? {}), ...(options ?? {}) };

  const envId = readMetadataString(metadata, "envId") ?? readMetadataString(mergedOptions, "envId");
  if (!envId || !isValidEnvId(envId)) return null;

  const functionName = readMetadataString(metadata, "functionName")
    ?? readMetadataString(mergedOptions, "functionName")
    ?? DEFAULT_FUNCTION_NAME;
  if (!isValidFunctionName(functionName)) return null;

  const regionRaw = readMetadataString(metadata, "region") ?? readMetadataString(mergedOptions, "region");
  const region: "cn" | "intl" = regionRaw === "intl" ? "intl" : "cn";

  const timeoutRaw = mergedOptions.timeoutMs;
  const timeoutMs =
    typeof timeoutRaw === "number" && Number.isFinite(timeoutRaw) && timeoutRaw >= 250 && timeoutRaw <= 600_000
      ? timeoutRaw
      : DEFAULT_TIMEOUT_MS;

  const envMaxConc = typeof process !== "undefined" ? Number(process.env?.CLOUDBASE_BRIDGE_MAX_CONCURRENCY) : NaN;
  const maxConcRaw = typeof mergedOptions.maxConcurrency === "number" ? mergedOptions.maxConcurrency : envMaxConc;
  const maxConcurrency =
    Number.isFinite(maxConcRaw) && maxConcRaw >= 1 && maxConcRaw <= 10
      ? Math.floor(maxConcRaw)
      : 1;

  const envRetries = typeof process !== "undefined" ? Number(process.env?.CLOUDBASE_BRIDGE_429_RETRIES) : NaN;
  const retriesRaw = typeof mergedOptions.rateLimitMaxRetries === "number" ? mergedOptions.rateLimitMaxRetries : envRetries;
  const rateLimitMaxRetries =
    Number.isFinite(retriesRaw) && retriesRaw >= 0 && retriesRaw <= 6
      ? Math.floor(retriesRaw)
      : DEFAULT_RATE_LIMIT_MAX_RETRIES;

  const envBaseDelay = typeof process !== "undefined" ? Number(process.env?.CLOUDBASE_BRIDGE_429_BASE_DELAY_MS) : NaN;
  const baseDelayRaw = typeof mergedOptions.rateLimitBaseDelayMs === "number" ? mergedOptions.rateLimitBaseDelayMs : envBaseDelay;
  const rateLimitBaseDelayMs =
    Number.isFinite(baseDelayRaw) && baseDelayRaw >= 0 && baseDelayRaw <= 30_000
      ? Math.floor(baseDelayRaw)
      : DEFAULT_RATE_LIMIT_BASE_DELAY_MS;

  const queueTimeoutRaw = mergedOptions.queueTimeoutMs;
  const queueTimeoutMs =
    typeof queueTimeoutRaw === "number" && Number.isFinite(queueTimeoutRaw) && queueTimeoutRaw >= 0 && queueTimeoutRaw <= 600_000
      ? Math.floor(queueTimeoutRaw)
      : DEFAULT_QUEUE_TIMEOUT_MS;

  const envHistoryImages = typeof process !== "undefined" ? Number(process.env?.CLOUDBASE_BRIDGE_HISTORY_IMAGES) : NaN;
  const historyImagesRaw = typeof mergedOptions.historyImages === "number" ? mergedOptions.historyImages : envHistoryImages;
  const historyImages =
    Number.isInteger(historyImagesRaw) && historyImagesRaw >= 0 && historyImagesRaw <= MAX_HISTORY_IMAGES
      ? historyImagesRaw
      : DEFAULT_HISTORY_IMAGES;

  const gatewayBaseRaw = readMetadataString(mergedOptions, "gatewayBaseUrl");

  return {
    apiKey,
    envId,
    functionName,
    region,
    timeoutMs,
    maxConcurrency,
    rateLimitMaxRetries,
    rateLimitBaseDelayMs,
    queueTimeoutMs,
    historyImages,
    gatewayBaseUrl: gatewayBaseRaw,
  };
}

/* ------------------------------------------------------------------ *
 * Per-account concurrency queue & transient 429 exponential backoff. *
 * ------------------------------------------------------------------ */

const PERMANENT_QUOTA_CODES = new Set(["EXCEED_TOKEN_QUOTA_LIMIT", "EXCEED_QUOTA"]);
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

function rateLimitResult(response: Response, upstream: Response, code: unknown) {
  const retryAfterMs = applyRetryAfter(response, upstream);
  if (isTransientRateLimit(response, code)) {
    return { retryable429: { response, retryAfterMs } };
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

function accountKey(cfg: AccountConfig): string {
  return `${cfg.envId}:${invokeUrl(cfg)}`;
}

/** Model ids the deployed function last advertised in ping, per account. */
const accountModels = new Map<string, Set<string>>();
/** Siblings that answered with a model-availability error, per account. */
const unavailableSiblings = new Map<string, Set<string>>();

function siblingFor(cfg: AccountConfig, model: string): string | undefined {
  const sibling = RATE_LIMIT_SIBLINGS[model];
  if (!sibling) return undefined;
  const key = accountKey(cfg);
  if (unavailableSiblings.get(key)?.has(sibling)) return undefined;
  const known = accountModels.get(key);
  return !known || known.has(sibling) ? sibling : undefined;
}

/** Numeric dotted-version comparison ("1.3.0" < "1.3.1"); unparsable sorts as current. */
function versionBelow(version: unknown, min: string): boolean {
  if (typeof version !== "string" || !/^\d+(\.\d+)*$/.test(version)) return false;
  const a = version.split(".").map(Number);
  const b = min.split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d < 0;
  }
  return false;
}

/** Image generation gets its own lane so a 20 s generation never stalls chat. */
function getAccountQueue(cfg: AccountConfig, lane: "chat" | "image" = "chat"): ConcurrencyQueue {
  const key = `${cfg.envId}:${invokeUrl(cfg)}${lane === "image" ? ":image" : ""}`;
  let queue = accountQueues.get(key);
  if (!queue) {
    queue = new ConcurrencyQueue();
    accountQueues.set(key, queue);
  }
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
  imageEnabled: () => boolean;
  inlineImageEnabled: () => boolean;
  saveImageEnabled: () => boolean;
  /** Chat goes through the deployed function instead of the AI API (default off). */
  functionMode?: () => boolean;
  /** Move a rate-limited request to its same-family sibling (default on). */
  rateLimitFallbackEnabled?: () => boolean;
  imageDir: string;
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
  const rawBody = decodeBody(init?.body);
  try {
    parsedBody = JSON.parse(rawBody);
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
  const isImage = model === IMAGE_MODEL && this.imageEnabled();
  if (!isImage && !Object.hasOwn(MODEL_CATALOG, model)) {
    const known = Object.keys(MODEL_CATALOG).join(", ");
    return errorResponse(
      404,
      `Model "${truncate(model, 64)}" is not in the CloudBase Bridge catalog. Known models: ${known}.`,
      { code: "MODEL_NOT_ALLOWED" },
    );
  }

  const stream = body.stream === true;
  if (isImage && isDshTitleRequest(body.messages)) {
    // A DSH session-title request must never invoke a billable image model.
    const title = normalizeCompletion({ choices: [{ message: { content: "图片生成" } }] })!;
    return stream ? sseResponse(title, rawModel) : jsonCompletionResponse(title, rawModel);
  }
  const imageClient: ImageClient = !isImage ? "plain"
    : isDshConversation(body.messages) ? "dsh" : isCodexConversation(body.messages) ? "codex" : "plain";
  const dshImage = imageClient === "dsh";
  let chatMessages = body.messages;
  if (!isImage) {
    const trimmed = trimHistoryImages(body.messages, cfg.historyImages);
    if (trimmed.dropped > 0) log("debug", `omitted ${trimmed.dropped} older tool-loop image(s) from history`);
    chatMessages = trimmed.messages;
  }
  // Image generation only exists behind a function.
  const direct = !isImage && this.functionMode?.() !== true;
  if (direct && !MODEL_CATALOG[model]!.image && chatMessages.some(hasImagePart)) {
    return errorResponse(400, `Model ${model} takes text only. Use hy4-flash or hy4 for images, or remove the image from the conversation.`, { code: "IMAGE_INPUT_NOT_SUPPORTED" });
  }
  const maxBytes = direct ? DIRECT_MAX_BODY_BYTES : DEFAULT_MAX_EVENT_BYTES;
  const event = isImage ? imageEvent(body.messages, imageClient)
    : direct ? buildDirectBody(body, model, chatMessages) : buildInvokeEvent(body, model, chatMessages);
  if (!event) return errorResponse(400, "Image generation expects one unambiguous, non-empty text-only user prompt in the current turn.", { code: "INVALID_IMAGE_PROMPT" });

  // Measure payload size before entering the queue so oversized requests fail
  // immediately without occupying or waiting for a concurrency slot.
  const preProbeBytes = new TextEncoder().encode(JSON.stringify(event)).byteLength;
  if (preProbeBytes > maxBytes) {
    return errorResponse(
      413,
      `Conversation payload too large (${preProbeBytes} bytes; limit ${maxBytes} bytes). Trim the history and retry.`,
      { code: "PAYLOAD_TOO_LARGE" },
    );
  }

  const queue = getAccountQueue(cfg, isImage ? "image" : "chat");
  let functionName = cfg.functionName;
  let functionResult: unknown;
  let timeoutSignal: AbortSignal | undefined;
  let signal: AbortSignal | undefined;
  let deadline = 0;
  let payload = "";

  type Attempt = { response?: Response; functionResult?: unknown; requestId?: string; retryable429?: { retryAfterMs: number | null; response: Response }; delayMs?: number; slotUntil?: Promise<void> };

  // Rate-limit fallback: after repeated 429s on the requested model, move the
  // same request to its same-family sibling (its own CloudBase resource pool).
  const fallbackOn = !isImage && this.rateLimitFallbackEnabled?.() !== false;
  const sibling = fallbackOn ? RATE_LIMIT_SIBLINGS[model] : undefined;
  // Re-checked at switch time: a ping during this request may have just listed the account's models.
  const siblingUsable = () => !!sibling && siblingFor(cfg, model) === sibling && !queue.cooldown(sibling);
  let activeModel = model;
  let primary429s = 0;
  let primary429: Response | undefined;
  const switchToSibling = (why: string) => {
    activeModel = sibling!;
    event.model = sibling!;
    if (payload) payload = JSON.stringify(event);
    log("warn", `${model} ${why}; retrying on sibling model ${sibling}`);
  };

  /** Runs once, inside the first slot: timeout, capability probes and payload. */
  const prepare = async (): Promise<Attempt | null> => {
      const cooling = queue.cooldown(model);
      if (cooling) {
        if (!siblingUsable()) return { response: cooling };
        primary429 = cooling;
        switchToSibling("cooling down");
      }
      // Start the invocation timeout only after acquiring a concurrency slot so
      // queued requests do not spend their timeout budget waiting in line.
      deadline = Date.now() + cfg.timeoutMs;
      timeoutSignal = AbortSignal.timeout(cfg.timeoutMs);
      signal = combineSignals(init?.signal, timeoutSignal);

      if (!isImage && !direct && (event.reasoning_effort != null || event.thinking != null)) {
        try {
          const ping = await invokePing(cfg, signal);
          if (Array.isArray(ping.models) && !ping.models.includes(model)) {
            return { response: errorResponse(404, `Model ${model} is not allowed by ${functionName}.`, { code: "MODEL_NOT_ALLOWED" }) };
          }
          if (!reasoningLevels(ping, model).length) {
            return { response: errorResponse(400, `The deployed ${functionName} does not advertise reasoning controls for ${model}. Update the function or omit the reasoning option.`, { code: "REASONING_UNAVAILABLE" }) };
          }
        } catch (err) {
          if (init?.signal?.aborted) throw init.signal.reason;
          if (err instanceof PingHttpError) return { response: err.response };
          if (timeoutSignal.aborted || (err instanceof Error && err.name === "TimeoutError")) {
            return { response: errorResponse(504, "Reasoning capability check timed out; no chat request was sent.", { code: "INVOKE_TIMEOUT" }) };
          }
          return { response: errorResponse(502, "Could not check reasoning support; no chat request was sent.", { code: "REASONING_PROBE_FAILED" }) };
        }
      }
      if (isImage) {
        try {
          const ping = await invokePing(cfg, signal);
          if (isPlainObject(ping.capabilities) && ping.capabilities.generateImage === true) {
            event.action = "generateImage";
          } else {
            functionName = IMAGE_FUNCTION;
          }
        } catch (err) {
          if (init?.signal?.aborted) throw init.signal.reason;
          if (err instanceof PingHttpError && err.response.status === 429) return { response: err.response };
          return { response: errorResponse(502, `Image capability check failed for ${cfg.functionName}; no image request was sent.`, { code: "IMAGE_ROUTE_UNAVAILABLE" }) };
        }
      }

      payload = JSON.stringify(event);
      const payloadBytes = new TextEncoder().encode(payload).byteLength;
      if (payloadBytes > maxBytes) {
        return {
          response: errorResponse(
            413,
            `Conversation payload too large (${payloadBytes} bytes; limit ${maxBytes} bytes). Trim the history and retry.`,
            { code: "PAYLOAD_TOO_LARGE" },
          ),
        };
      }

      log("debug", `invoke ${direct ? "AI API" : functionName} model=${activeModel} stream=${stream} bytes=${payloadBytes}`);
      return null;
  };

  /**
   * One direct API call. The timeout covers the wait for the response and then
   * each silent gap, so a long reply that keeps streaming is never cut off.
   */
  const invokeDirect = async (): Promise<Attempt> => {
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
        headers: {
          "content-type": "application/json",
          accept: stream ? "text/event-stream" : "application/json",
          "user-agent": USER_AGENT,
          authorization: `Bearer ${cfg.apiKey}`,
        },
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

      const invokeOnce = async (): Promise<Attempt> => {
        if (direct) return invokeDirect();
        let upstream: Response;
        try {
          upstream = await fetch(invokeUrl(cfg, functionName), {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json",
              "user-agent": USER_AGENT,
              // The CloudBase API Key travels only in this request header, which is
              // built here and never logged. Incoming gateway headers (which may
              // carry it as well) are ignored, not echoed.
              authorization: `Bearer ${cfg.apiKey}`,
            },
            body: payload,
            signal,
          });
        } catch (error) {
          if (init?.signal?.aborted) {
            // The agent cancelled; propagate the abort so the gateway cleans up.
            throw error;
          }
          if (timeoutSignal?.aborted) {
            log("warn", `invoke timeout after ${cfg.timeoutMs} ms (model=${model})`);
            return {
              response: errorResponse(
                504,
                `CloudBase function invocation timed out after ${Math.round(cfg.timeoutMs / 1000)} s. Check the ${functionName} timeout and options.timeoutMs.`,
                { code: "INVOKE_TIMEOUT" },
              ),
            };
          }
          const reason = error instanceof Error ? truncate(error.message, 200) : "unknown network error";
          log("error", `invoke network failure: ${reason}`);
          return { response: errorResponse(502, `Could not reach the CloudBase gateway: ${reason}`, { code: "NETWORK_ERROR" }) };
        }

        const reqId = upstream.headers.get("x-request-id") ?? undefined;
        if (!upstream.ok) {
          const text = await upstream.text().catch(() => "");
          const bodyObj = parseGatewayErrorBody(text);
          const mapped = mapGatewayError(upstream.status, bodyObj, functionName);
          log("warn", `invoke failed status=${upstream.status} code=${reqId ?? "-"}`);
          return rateLimitResult(mapped, upstream, bodyObj.code);
        }

        const responseText = await upstream.text();
        let parsed: unknown;
        try {
          parsed = JSON.parse(responseText);
        } catch {
          log("error", `${functionName} returned non-JSON body`);
          return {
            response: errorResponse(
              502,
              `${functionName} returned a non-JSON body. Check the deployed function.`,
              { code: "INVALID_FUNCTION_JSON" },
            ),
          };
        }

        // aiProxy error envelope (it always reports failures inside HTTP 200).
        if (isPlainObject(parsed) && isPlainObject(parsed.error)) {
          const errObj = parsed.error as Json;
          const mapped = mapFunctionError(errObj, reqId);
          const errCode = typeof errObj.code === "string" ? errObj.code : "unknown";
          log("warn", `aiProxy error envelope: ${errCode}`);
          return rateLimitResult(mapped, upstream, errObj.code);
        }

        // Image function failure envelope ({ ok: false, code, message }).
        if (isImage && isPlainObject(parsed) && parsed.ok === false) {
          const mapped = mapFunctionError(parsed, reqId);
          const errCode = typeof parsed.code === "string" ? parsed.code : "unknown";
          log("warn", `image function error envelope: ${errCode}`);
          return rateLimitResult(mapped, upstream, parsed.code);
        }

        return { functionResult: parsed, requestId: reqId };
      };

  try {
    let outcome: Attempt;
    for (let attempt = 0; ; attempt += 1) {
      // Each attempt holds a slot only while calling CloudBase; 429 backoff
      // happens outside it so other requests for this account keep moving.
      const res = await queue.run(cfg.maxConcurrency, attempt === 0 ? init?.signal : signal, async (): Promise<Attempt> => {
        if (attempt === 0) {
          const early = await prepare();
          if (early) return early;
        } else {
          const cooling = queue.cooldown(activeModel);
          if (cooling) return { response: cooling };
        }
        const res = await invokeOnce();
        // Record the cooldown before releasing the slot, so the next queued
        // request sees it instead of hitting the rate-limited model again.
        if (res.retryable429) {
          res.delayMs = recordDelay(queue, activeModel, res.retryable429.response, res.retryable429.retryAfterMs, attempt, cfg.rateLimitBaseDelayMs);
        }
        return res;
      }, cfg.queueTimeoutMs);
      if (!res.retryable429) { outcome = res; break; }
      const { response } = res.retryable429;
      if (activeModel === model && sibling && attempt < cfg.rateLimitMaxRetries) {
        primary429s += 1;
        if (primary429s >= SIBLING_SWITCH_AFTER && siblingUsable()) {
          primary429 = response;
          switchToSibling(`was rate-limited ${primary429s} times`);
          continue; // separate pool: no need to wait out the requested model's backoff
        }
      }
      const delayMs = res.delayMs ?? 0;
      if (attempt >= cfg.rateLimitMaxRetries || delayMs > MAX_INLINE_BACKOFF_MS || delayMs >= deadline - Date.now()) {
        outcome = { response };
        break;
      }
      log("warn", `rate limited (429) for model=${model}, retrying attempt ${attempt + 1}/${cfg.rateLimitMaxRetries} in ${delayMs} ms`);
      const resumeAt = Date.now() + delayMs;
      do {
        await sleepAbortable(resumeAt - Date.now(), signal);
      } while (Date.now() < resumeAt);
    }
    if (outcome.response && primary429 && activeModel !== model && outcome.response.status === 404) {
      // The sibling is not served here; remember that and report the original rate limit.
      const key = accountKey(cfg);
      if (!unavailableSiblings.has(key)) unavailableSiblings.set(key, new Set());
      unavailableSiblings.get(key)!.add(activeModel);
      log("warn", `sibling model ${activeModel} is unavailable here; returning the original rate limit`);
      return primary429;
    }
    if (outcome.response) return outcome.response;
    functionResult = outcome.functionResult;
  } catch (error) {
    if (init?.signal?.aborted) throw error;
    if (error instanceof QueueTimeoutError) {
      log("warn", `queue wait exceeded ${error.waitedMs} ms (model=${model})`);
      return errorResponse(
        429,
        `CloudBase Bridge is busy with earlier requests for this environment (waited ${Math.round(error.waitedMs / 1000)} s); this request was not sent. Retry shortly, or raise maxConcurrency if your CloudBase quota allows it.`,
        { code: "LOCAL_QUEUE_BUSY", headers: { "retry-after": "10" } },
      );
    }
    if (timeoutSignal?.aborted) {
      log("warn", `invoke timeout after ${cfg.timeoutMs} ms (model=${model})`);
      return errorResponse(
        504,
        `CloudBase function invocation timed out after ${Math.round(cfg.timeoutMs / 1000)} s. Check the ${functionName} timeout and options.timeoutMs.`,
        { code: "INVOKE_TIMEOUT" },
      );
    }
    throw error;
  }

  let saved: SavedImage | SaveFailure | undefined;
  if (isImage && (imageClient === "codex" || this.saveImageEnabled())) {
    const url = validImageUrl(functionResult);
    if (url) {
      saved = await saveImageLocally(url, this.imageDir, init?.signal);
      if (saved.path) log("info", `image saved to ${saved.path}`);
      else log("warn", `image download failed: ${saved.error}`);
    }
  }
  const completion = isImage
    ? imageCompletion(functionResult, dshImage || this.inlineImageEnabled(), saved, imageClient)
    : normalizeCompletion(functionResult);
  if (!completion) {
    log("error", `${functionName} returned an unexpected response`);
    return errorResponse(
      502,
      isImage ? `${functionName} did not return an HTTPS image URL.` : "aiProxy reply is missing `choices[0].message`. Make sure the deployed aiProxy matches this plugin version (see docs/deploy-aiproxy.md).",
      { code: "INVALID_FUNCTION_RESPONSE" },
    );
  }

  const durationMs = Date.now() - startedAt;
  const totalTokens = completion.usage?.total_tokens;
  log(
    "info",
    `invoke ok model=${activeModel}${activeModel !== model ? ` (rate-limit fallback from ${model})` : ""} stream=${stream} ${durationMs} ms tokens=${typeof totalTokens === "number" ? totalTokens : "n/a"}`,
  );

  // Echo the model id exactly as the agent requested it (prefix included)
  // so clients keep seeing the identity they asked for.
  return stream ? sseResponse(completion, rawModel) : jsonCompletionResponse(completion, rawModel);
}

/* ------------------------------------------------------------------ *
 * Ping (used by provider.models to refine the per-account list).     *
 * ------------------------------------------------------------------ */

interface PingResult {
  ok?: boolean;
  service?: string;
  version?: string;
  env?: string | null;
  models?: unknown;
  capabilities?: unknown;
  reasoningLevels?: unknown;
}

function reasoningLevels(ping: PingResult, model: string): string[] {
  const levels = isPlainObject(ping.reasoningLevels) ? ping.reasoningLevels[model] : undefined;
  return Array.isArray(levels) ? levels.filter((l): l is string => ["none", "low", "high", "max"].includes(l)) : [];
}

async function invokePing(cfg: AccountConfig, signal?: AbortSignal): Promise<PingResult> {
  signal?.throwIfAborted();
  const queue = getAccountQueue(cfg);
  const key = "capability check";
  const cooldown = queue.cooldown(key);
  if (cooldown) throw new PingHttpError(cooldown);
  const upstream = await fetch(invokeUrl(cfg), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      "user-agent": USER_AGENT,
      authorization: `Bearer ${cfg.apiKey}`,
    },
    body: JSON.stringify({ action: "ping" }),
    signal: combineSignals(signal, AbortSignal.timeout(15_000)),
  });
  const fail = (mapped: Response, code: unknown): never => {
    const hint = applyRetryAfter(mapped, upstream);
    if (isTransientRateLimit(mapped, code)) recordDelay(queue, key, mapped, hint, 0, cfg.rateLimitBaseDelayMs);
    throw new PingHttpError(mapped);
  };
  if (!upstream.ok) {
    const body = parseGatewayErrorBody(await upstream.text().catch(() => ""));
    fail(mapGatewayError(upstream.status, body, cfg.functionName), body.code);
  }
  const parsed: unknown = await upstream.json();
  if (isPlainObject(parsed) && isPlainObject(parsed.error)) {
    fail(mapFunctionError(parsed.error, upstream.headers.get("x-request-id") ?? undefined), parsed.error.code);
  }
  if (!isPlainObject(parsed) || parsed.ok !== true) {
    throw new Error("ping returned an unexpected body");
  }
  const ping = parsed as PingResult;
  if (Array.isArray(ping.models)) {
    accountModels.set(accountKey(cfg), new Set(ping.models.filter((m): m is string => typeof m === "string")));
  }
  return ping;
}

class PingHttpError extends Error {
  constructor(readonly response: Response) {
    super(`ping failed with HTTP ${response.status}`);
  }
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
  const optionEnabled = (key: typeof IMAGE_OPTION | typeof INLINE_OPTION | typeof SAVE_OPTION | typeof RESTRICTED_OPTION | typeof FUNCTION_OPTION) => input.magpie?.option?.(PROVIDER_ID, key)
    ?? (options[key] ?? magpieOptions?.[key]) === true;
  const imageEnabled = () => optionEnabled(IMAGE_OPTION);
  const functionMode = () => optionEnabled(FUNCTION_OPTION);
  const listed = (id: string) => !RESTRICTED_MODELS.has(id) || optionEnabled(RESTRICTED_OPTION);
  const imageListed = () => imageEnabled() && listed(IMAGE_MODEL);
  /** Returns the same object when nothing is hidden: the host compares identity. */
  const listedOnly = (models: Record<string, Json>) =>
    Object.keys(models).every(listed) ? models : Object.fromEntries(Object.entries(models).filter(([id]) => listed(id)));

  const hooks = {
    config: async (cfg: { provider?: Record<string, Json> } & Json) => {
      cfg.provider ??= {};
      cfg.provider[PROVIDER_ID] ??= {
        name: "CloudBase Bridge",
        // Chat Completions is the API the gateway speaks to our fetch.
        npm: "@ai-sdk/openai-compatible",
        // loader.baseURL always overrides this; keep a harmless placeholder.
        api: `https://placeholder${GATEWAY_SUFFIX_CN}/v1`,
        models: { ...Object.fromEntries(
          Object.entries(MODEL_CATALOG).filter(([id]) => listed(id)).map(([id, spec]) => [
            id,
            { ...modelEntry(spec), ...(spec.verified ? {} : { disabled: true }) },
          ]),
        ), ...(imageListed() ? { [IMAGE_MODEL]: IMAGE_ENTRY } : {}) },
      };
    },

    auth: {
      provider: PROVIDER_ID,
      options: [{
        key: FUNCTION_OPTION,
        label: "通过云函数聊天 / Chat through the cloud function",
        description: "Off by default: chat calls the CloudBase AI API directly, with real streaming and no function to deploy. Turn on to send chat through your deployed aiProxy function as in 0.2.x. Image generation always uses the function.",
        default: false,
        filtersModels: true,
      }, {
        key: IMAGE_OPTION,
        label: "启用 DSH 生图 / Image generation",
        description: "Generate images through the configured function or the legacy generateImage function. Each generation can incur charges.",
        default: false,
        filtersModels: true,
      }, {
        key: RESTRICTED_OPTION,
        label: "显示 DeepSeek 和生图模型 / Show DeepSeek and image models",
        description: "Hidden by default: since 2026-12-24 CloudBase refuses them on the personal plan (AI_CHANNEL_NOT_ALLOWED). Turn on if your plan can deduct DeepSeek, or your function uses another image provider. Image models also need Image generation on.",
        default: false,
        filtersModels: true,
      }, {
        key: INLINE_OPTION,
        label: "始终显示图片预览 / Always show image previews",
        description: "Use Markdown for all image replies, even if the gateway removes DSH identifiers. Does not enable image generation.",
        default: false,
      }, {
        key: SAVE_OPTION,
        label: "所有客户端都自动下载图片 / Save images for all clients",
        description: "Codex always saves generated images to ~/Downloads/CloudBase (or options.imageDownloadDir) and shows the local copy. Turn this on to also save for other clients; their replies gain the saved path.",
        default: false,
      }, {
        key: FALLBACK_OPTION,
        label: "限流时换用同系列模型 / Switch model when rate-limited",
        description: "When CloudBase keeps rate-limiting a model, retry the request on another version of the same model: deepseek-v4.1-flash-1017 ⇄ deepseek-v4.1-flash, hy4 → hy4-flash, hy4-preview → hy4 (hy4-flash and hy3 never switch). Each model has its own CloudBase resource pool.",
        default: true,
      }],
      methods: [
        {
          type: "api",
          label: "CloudBase API Key (server-side)",
          placeholder: "Paste your CloudBase server API Key",
          prompts: [
            {
              type: "text",
              key: "envId",
              message: "CloudBase 环境 ID / Environment ID (e.g. cloud1-2a3b4c5d6e7f)",
              validate: (value: unknown) => {
                const v = typeof value === "string" ? value.trim() : "";
                if (!isValidEnvId(v)) return "Environment ID must be 3-64 characters: letters, digits, - or _";
                return undefined;
              },
            },
            {
              type: "select",
              key: "region",
              message: "环境区域 / Environment region",
              options: [
                { label: "中国大陆 (default)", value: "cn" },
                { label: "国际站 (Singapore etc.)", value: "intl" },
              ],
            },
            {
              type: "text",
              key: "functionName",
              message: `云函数名，直连用不到，直接回车 / Cloud function name, unused by direct calls (press Enter for "${DEFAULT_FUNCTION_NAME}")`,
              validate: (value: unknown) => {
                const v = typeof value === "string" ? value.trim() : "";
                if (v.length === 0) return undefined; // empty -> default
                if (!isValidFunctionName(v)) return "Function names must match ^[a-zA-Z][a-zA-Z0-9_-]{0,58}[a-zA-Z0-9]$";
                return undefined;
              },
            },
          ] as unknown as Array<Record<string, unknown>>,
        },
      ],

      async loader(getAuth: () => Promise<AuthData | undefined>) {
        const auth = await getAuth().catch(() => undefined);
        const cfg = resolveAccountConfig(auth, options, magpieOptions);
        if (!cfg) return {};
        if (cfg.gatewayBaseUrl) {
          log("debug", "gatewayBaseUrl override active (testing only)");
        }
        const context: BridgeContext = {
          cfg, log, imageEnabled, functionMode,
          inlineImageEnabled: () => optionEnabled(INLINE_OPTION),
          saveImageEnabled: () => optionEnabled(SAVE_OPTION),
          rateLimitFallbackEnabled: () => input.magpie?.option?.(PROVIDER_ID, FALLBACK_OPTION)
            ?? (options[FALLBACK_OPTION] ?? magpieOptions?.[FALLBACK_OPTION]) !== false,
          imageDir: readMetadataString({ ...(magpieOptions ?? {}), ...options } as Json, "imageDownloadDir") ?? DEFAULT_IMAGE_DIR,
        };
        return {
          baseURL: gatewayBase(cfg),
          fetch: bridgeFetch.bind(context),
        };
      },
    },

    provider: {
      id: PROVIDER_ID,

      /**
       * Refine the per-account model list from aiProxy's allowlist
       * (`{ action: "ping" }`). On any failure keep provider.models so
       * Magpie falls back gracefully, per the plugin docs.
       */
      async models(provider: { models?: Record<string, Json> }, ctx?: { auth?: AuthData }) {
        const base = provider.models ?? {};
        const fallback = () => withImageModel(listedOnly(base), imageListed(), base);
        const cfg = resolveAccountConfig(ctx?.auth, options, magpieOptions);
        if (!cfg) return fallback();
        if (!functionMode()) {
          // The AI API has no model list; offer the catalog with its thinking levels.
          const out: Record<string, Json> = {};
          for (const id of Object.keys(MODEL_CATALOG)) {
            if (!listed(id)) continue;
            const entry = withLevels(base[id] ? { ...base[id] } : accountModelEntry(id, base), DIRECT_LEVELS[id] ?? []);
            delete entry.disabled;
            out[id] = entry;
          }
          return withImageModel(out, imageListed(), base);
        }
        try {
          const ping = await invokePing(cfg);
          const pingModels = Array.isArray(ping.models) ? ping.models.filter((m): m is string => typeof m === "string") : [];
          if (pingModels.length === 0) return fallback();
          const out: Record<string, Json> = {};
          for (const id of pingModels) {
            if (id === IMAGE_MODEL || !listed(id)) continue;
            const entry = withLevels(base[id] ? { ...base[id] } : accountModelEntry(id, base), reasoningLevels(ping, id));
            // The deployed function's allowlist explicitly accepts this id
            // (it just said so in the ping), so a static placeholder
            // `disabled` flag from the config-hook catalog must not survive.
            delete entry.disabled;
            out[id] = entry;
          }
          log("info", `account model list refreshed from aiProxy: ${pingModels.length} model(s)`);
          if (versionBelow(ping.version, MIN_AIPROXY_VERSION)) {
            log("warn", `aiProxy ${ping.version} is outdated: replies longer than about 15 s fail with ESOCKETTIMEDOUT. Redeploy aiProxy ${MIN_AIPROXY_VERSION} or later (see docs/deploy-aiproxy.md).`);
          }
          return withImageModel(out, imageListed(), base);
        } catch (error) {
          const reason = error instanceof Error ? truncate(error.message, 160) : "unknown";
          log("warn", `aiProxy ping failed, keeping static model list: ${reason}`);
          const kept = fallback();
          // The host recognizes a fallback by identity or, for a changed map, by this symbol.
          if (kept !== base) Object.defineProperty(kept, Symbol.for("magpie.fellBack"), { value: true });
          return kept;
        }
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
  PROVIDER_ID,
  DEFAULT_FUNCTION_NAME,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_MAX_EVENT_BYTES,
  MODEL_CATALOG,
  isValidEnvId,
  isValidFunctionName,
  gatewayBase,
  invokeUrl,
  normalizeModel,
  resolveAccountConfig,
  buildInvokeEvent,
  buildDirectBody,
  directUrl,
  mapDirectError,
  trimHistoryImages,
  computeBackoffMs,
  versionBelow,
  RATE_LIMIT_SIBLINGS,
  DEFAULT_RATE_LIMIT_BASE_DELAY_MS,
  DEFAULT_RATE_LIMIT_MAX_RETRIES,
  DEFAULT_HISTORY_IMAGES,
  OMITTED_IMAGE_NOTE,
  normalizeCompletion,
  chunkText,
  sseResponse,
  jsonCompletionResponse,
  errorResponse,
  mapGatewayError,
  mapFunctionError,
  combineSignals,
  isCodexConversation,
  sniffImageExtension,
};
