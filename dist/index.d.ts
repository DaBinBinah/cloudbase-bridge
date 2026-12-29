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
export declare const PLUGIN_VERSION: "0.4.2";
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
/**
 * Strip a provider prefix (`cloudbase/`, `cloudbase-plugin/`) from a model
 * id, only at the leading boundary and only for known prefixes, collapsing
 * accidental repeats. Anything else is returned as-is.
 */
declare function normalizeModel(raw: unknown): string | null;
/**
 * Read what the user pasted as the API address: the whole address (with or
 * without https:// and any path) or just the environment ID. Only CloudBase
 * hosts are accepted, because the API Key is sent there.
 */
declare function parseAddress(raw: unknown): {
    envId: string;
    region: Region;
} | null;
/** Undo what copying does to a key: line breaks, quotes, a "Bearer" prefix. */
declare function cleanKey(raw: unknown): string;
declare function directUrl(cfg: Pick<AccountConfig, "envId" | "region" | "gatewayBaseUrl">): string;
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
/**
 * Chat Completions body for the AI API; fields it does not take are dropped.
 * Unless `thinking` is allowed, a model that can answer without thinking is
 * told to, whatever level the agent asked for: left alone, hy4 and hy4-flash
 * spend most of their output on it (measured on 2026-12-29: hy4 14-15 s
 * instead of about 3 s). `enable_thinking: false` has no effect there.
 */
declare function buildDirectBody(body: ChatCompletionsBody, model: string, messages?: unknown[], thinking?: boolean): Json;
declare function resolveAccountConfig(auth: AuthData | undefined | null, options: PluginOptions | undefined, inputMagpieOptions: Json | undefined): AccountConfig | null;
declare function computeBackoffMs(attempt: number, baseDelayMs: number): number;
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
        keysUrl: string;
        options: {
            key: string;
            label: string;
            description: string;
            default: boolean;
        }[];
        methods: {
            type: string;
            label: string;
            prompts: Array<Record<string, unknown>>;
            /** Checks the pair before it is saved, so a wrong paste is reported right away. */
            authorize(inputs?: Json, ctx?: {
                signal?: AbortSignal;
            }): Promise<{
                type: "failed";
                error: string;
                key?: undefined;
                metadata?: undefined;
            } | {
                type: "success";
                key: string;
                metadata: {
                    envId: string;
                    region: Region;
                    email: string;
                };
                error?: undefined;
            }>;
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
        /** Magpie's own hook: how much of the plan is used. Never affects chat or the sign-in. */
        usage(getAuth: () => Promise<AuthData | undefined>): Promise<Json | {
            windows: never[];
            signIn: string;
            error: string;
        }>;
    };
    provider: {
        id: string;
        /** List the models that are turned on in the account's environment. */
        models(provider: {
            models?: Record<string, Json>;
        }, ctx?: {
            auth?: AuthData;
        }): Promise<Record<string, Json>>;
    };
}>;
export declare const _internal: {
    PLUGIN_VERSION: "0.4.2";
    MAX_BODY_BYTES: number;
    MODEL_CATALOG: Readonly<Record<string, ModelSpec>>;
    OMITTED_IMAGE_NOTE: string;
    parseAddress: typeof parseAddress;
    cleanKey: typeof cleanKey;
    normalizeModel: typeof normalizeModel;
    resolveAccountConfig: typeof resolveAccountConfig;
    buildDirectBody: typeof buildDirectBody;
    directUrl: typeof directUrl;
    trimHistoryImages: typeof trimHistoryImages;
    computeBackoffMs: typeof computeBackoffMs;
};
export {};
