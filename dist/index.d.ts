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
export declare const PLUGIN_VERSION: "0.3.0";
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
    gatewayBaseUrl?: string;
}
interface PluginInput {
    client?: {
        app?: {
            log?: (args: {
                level: string;
                message: string;
                service?: string;
            }) => Promise<unknown>;
        };
    };
    project?: unknown;
    directory?: string;
    magpie?: {
        options?: Json | ((provider: string) => Json);
        option?: (provider: string, key: string) => boolean;
    };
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
    function: {
        name: string;
        arguments: string;
    };
}
/**
 * Strip a provider prefix (`cloudbase/`, `cloudbase-plugin/`) from a model
 * id, only at the leading boundary and only for known prefixes, collapsing
 * accidental repeats. Anything else is returned as-is.
 */
declare function normalizeModel(raw: unknown): string | null;
declare function isValidEnvId(envId: string): boolean;
declare function isValidFunctionName(name: string): boolean;
declare function gatewayBase(cfg: AccountConfig): string;
declare function invokeUrl(cfg: AccountConfig, name?: string): string;
declare function directUrl(cfg: AccountConfig): string;
/**
 * Combine the agent's AbortSignal with our own timeout. Uses
 * AbortSignal.any when available (Bun and modern Node do), otherwise a
 * manual controller with forwarded listeners.
 */
declare function combineSignals(agentSignal: AbortSignal | undefined, timeoutSignal: AbortSignal | undefined): AbortSignal | undefined;
declare function chunkText(text: string, size: number): string[];
interface ErrorOptions {
    code?: string;
    requestId?: string;
    headers?: Record<string, string>;
}
declare function errorResponse(status: number, message: string, options?: ErrorOptions): Response;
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
declare function mapGatewayError(status: number, body: {
    code?: string;
    message?: string;
    requestId?: string;
}, functionName?: string): Response;
/** Map an error answered by the CloudBase AI API (direct mode). */
declare function mapDirectError(status: number, body: {
    code?: string;
    message?: string;
    requestId?: string;
}): Response;
/**
 * Map an error envelope returned by aiProxy itself
 * ({ error: { code, message } } inside a 200 response).
 */
declare function mapFunctionError(err: Json, requestId?: string): Response;
/**
 * Replace image parts of older tool-loop user messages with a text note,
 * keeping the `keep` most recent images. A user message counts as tool-loop
 * output when the nearest earlier non-user message is a `tool` result (the
 * agent read a file mid-turn); any other user message is the human's own
 * input and keeps its images. Text parts are left untouched and the input
 * array is never mutated. Returns the (possibly new) messages and how many
 * images were dropped.
 */
declare function trimHistoryImages(messages: unknown[], keep: number): {
    messages: unknown[];
    dropped: number;
};
declare function buildInvokeEvent(body: ChatCompletionsBody, model: string, messages?: unknown[]): Json;
/** Chat Completions body for the direct AI API. */
declare function buildDirectBody(body: ChatCompletionsBody, model: string, messages: unknown[]): Json;
/** Codex (desktop app, CLI, IDE) sends its base instructions as a system/developer message. */
declare function isCodexConversation(messages: unknown[]): boolean;
declare function sniffImageExtension(bytes: Uint8Array): string | null;
interface NormalizedCompletion {
    id: string;
    created: number;
    model: string;
    content: string;
    reasoningContent: string;
    toolCalls: ToolCall[];
    finishReason: string;
    usage: {
        prompt_tokens: number;
        completion_tokens: number;
        total_tokens: number;
    } | null;
}
/**
 * Validate the aiProxy reply (an OpenAI Chat Completions object) well enough
 * to adapt it. Returns null when the shape is unusable.
 */
declare function normalizeCompletion(value: unknown): NormalizedCompletion | null;
/**
 * Synthesize an SSE stream from the one-shot completion. Frames follow the
 * OpenAI Chat Completions streaming format: a role chunk, reasoning and
 * content chunks (split on code-point boundaries), tool-call chunks, a final chunk carrying finish_reason and
 * usage, then the `data: [DONE]` sentinel.
 */
declare function sseResponse(completion: NormalizedCompletion, echoModel: string): Response;
declare function jsonCompletionResponse(completion: NormalizedCompletion, echoModel: string): Response;
declare function resolveAccountConfig(auth: AuthData | undefined | null, options: PluginOptions | undefined, inputMagpieOptions: Json | undefined): AccountConfig | null;
declare function computeBackoffMs(attempt: number, baseDelayMs: number): number;
/** Numeric dotted-version comparison ("1.3.0" < "1.3.1"); unparsable sorts as current. */
declare function versionBelow(version: unknown, min: string): boolean;
/**
 * Magpie/OpenCode plugin entry. Only this function and the `_internal`
 * object are exported from the module (every exported *function* is loaded
 * as a plugin by the host).
 */
export declare const CloudbaseBridge: (input?: PluginInput, options?: PluginOptions) => Promise<{
    config: (cfg: {
        provider?: Record<string, Json>;
    } & Json) => Promise<void>;
    auth: {
        provider: string;
        options: ({
            key: string;
            label: string;
            description: string;
            default: boolean;
            filtersModels: boolean;
        } | {
            key: string;
            label: string;
            description: string;
            default: boolean;
            filtersModels?: undefined;
        })[];
        methods: {
            type: string;
            label: string;
            placeholder: string;
            prompts: Array<Record<string, unknown>>;
        }[];
        loader(getAuth: () => Promise<AuthData | undefined>): Promise<{
            baseURL?: undefined;
            fetch?: undefined;
        } | {
            baseURL: string;
            fetch: (input: unknown, init?: {
                method?: string;
                headers?: unknown;
                body?: unknown;
                signal?: AbortSignal;
            } | undefined) => Promise<Response>;
        }>;
    };
    provider: {
        id: string;
        /**
         * Refine the per-account model list from aiProxy's allowlist
         * (`{ action: "ping" }`). On any failure keep provider.models so
         * Magpie falls back gracefully, per the plugin docs.
         */
        models(provider: {
            models?: Record<string, Json>;
        }, ctx?: {
            auth?: AuthData;
        }): Promise<Record<string, Json>>;
    };
}>;
export declare const _internal: {
    PLUGIN_VERSION: "0.3.0";
    PROVIDER_ID: string;
    DEFAULT_FUNCTION_NAME: string;
    DEFAULT_TIMEOUT_MS: number;
    DEFAULT_MAX_EVENT_BYTES: number;
    MODEL_CATALOG: Readonly<Record<string, ModelSpec>>;
    isValidEnvId: typeof isValidEnvId;
    isValidFunctionName: typeof isValidFunctionName;
    gatewayBase: typeof gatewayBase;
    invokeUrl: typeof invokeUrl;
    normalizeModel: typeof normalizeModel;
    resolveAccountConfig: typeof resolveAccountConfig;
    buildInvokeEvent: typeof buildInvokeEvent;
    buildDirectBody: typeof buildDirectBody;
    directUrl: typeof directUrl;
    mapDirectError: typeof mapDirectError;
    trimHistoryImages: typeof trimHistoryImages;
    computeBackoffMs: typeof computeBackoffMs;
    versionBelow: typeof versionBelow;
    RATE_LIMIT_SIBLINGS: Readonly<Record<string, string>>;
    DEFAULT_RATE_LIMIT_BASE_DELAY_MS: number;
    DEFAULT_RATE_LIMIT_MAX_RETRIES: number;
    DEFAULT_HISTORY_IMAGES: number;
    OMITTED_IMAGE_NOTE: string;
    normalizeCompletion: typeof normalizeCompletion;
    chunkText: typeof chunkText;
    sseResponse: typeof sseResponse;
    jsonCompletionResponse: typeof jsonCompletionResponse;
    errorResponse: typeof errorResponse;
    mapGatewayError: typeof mapGatewayError;
    mapFunctionError: typeof mapFunctionError;
    combineSignals: typeof combineSignals;
    isCodexConversation: typeof isCodexConversation;
    sniffImageExtension: typeof sniffImageExtension;
};
export {};
