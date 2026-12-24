/** Construction and session options for the Copilot adapter, and the slice of the SDK it uses. */

import type {
    ClientObservabilityOptions,
    CreateSessionOptions,
    GetAuthStatusResponse,
    MCPServerConfig,
    MessageOptions,
    Model,
    NamedProviderConfig,
    ResumeSessionOptions,
    SessionEvent,
    SessionListFilter,
    SessionMetadata,
    ToolSet
} from '@microsoft/copilot-sdk';
import type { ConfigValue } from '@sigx/ai-agent';
import type { CodingSessionOptions } from '@sigx/ai-agent/coding';

/** The SDK's effort levels: a string, because a model can define its own. */
export type ReasoningEffort = NonNullable<NonNullable<CreateSessionOptions['inference']>['reasoningEffort']>;
/** The SDK's handler type for the question-and-answer form of `ask_user`. */
export type UserInputHandler = NonNullable<NonNullable<CreateSessionOptions['interaction']>['onUserInputRequest']>;

/** A bring-your-own-key provider: the SDK's `NamedProviderConfig`, with an optional name. */
export type CopilotProvider = Omit<NamedProviderConfig, 'name'> & { readonly name?: string };

export const COPILOT_CLI_NS = 'copilot-cli';

/**
 * What the adapter needs from a `CopilotSession` — the real class satisfies
 * it (checked by `__tests__/sdk.test-d.ts`); a test hands in a scripted one.
 */
export interface CopilotSessionLike {
    readonly sessionId: string;
    /** The runtime's own calls; the adapter sets the permission mode with it. */
    readonly rpc: { readonly permissions: { setMode(params: { mode: 'manual' }): Promise<{ success: boolean; mode: string; reason?: string }>; getMode(): Promise<{ mode: string }> } };
    send(options: MessageOptions): Promise<string>;
    abort(): Promise<void>;
    setModel(model: string, options?: { reasoningEffort?: ReasoningEffort }): Promise<void>;
    on(handler: (event: SessionEvent) => void): () => void;
    disconnect(): Promise<void>;
}

/** What the adapter needs from a `CopilotClient`; `copilotCli({ client })` injects one. */
export interface CopilotClientLike {
    start(): Promise<void>;
    stop(): Promise<Error[]>;
    createSession(config: CreateSessionOptions): Promise<CopilotSessionLike>;
    resumeSession(sessionId: string, config: ResumeSessionOptions): Promise<CopilotSessionLike>;
    listSessions(filter?: SessionListFilter): Promise<SessionMetadata[]>;
    listModels(): Promise<Model[]>;
    getAuthStatus(): Promise<GetAuthStatusResponse>;
}

export interface CopilotCliOptions {
    /** Default `'copilot-cli'`. */
    readonly id?: string;
    /** A client to use instead of constructing a `CopilotClient` — a scripted fake in tests, a shared client in an app. */
    readonly client?: CopilotClientLike;
    /** The CLI runtime to spawn; default: the one the SDK bundles (or `COPILOT_CLI_PATH`). */
    readonly cliPath?: string;
    /** Environment of the runtime process; default: `process.env`. */
    readonly env?: Readonly<Record<string, string | undefined>>;
    /** Working directory of the runtime process itself (sessions have their own `cwd`). */
    readonly cwd?: string;
    readonly logLevel?: ClientObservabilityOptions['logLevel'];
    /** A GitHub token, over the CLI's own login. The adapter never stores it; the SDK hands it to the runtime. */
    readonly gitHubToken?: string;
    /** Use the CLI's stored login (`copilot login`, `gh auth`). Default `true`; `false` when `gitHubToken` is set. */
    readonly useLoggedInUser?: boolean;
    /** `COPILOT_HOME` — where the runtime keeps sessions and settings. */
    readonly baseDirectory?: string;
    /**
     * The models the `model` config option offers; default: what the runtime
     * lists (`client.listModels()`, the enabled ones). The session's current
     * model is always offered as well.
     */
    readonly models?: readonly ConfigValue[];
    /**
     * A `session.error` the runtime does not follow with `session.idle` within
     * this many milliseconds ends the turn as an error. Default 2000.
     */
    readonly errorSettleMs?: number;
}

export interface CopilotCliSessionOptions extends CodingSessionOptions {
    readonly reasoningEffort?: ReasoningEffort;
    /** Restrict the runtime's built-in tools to these (names, or an SDK `ToolSet`). */
    readonly availableTools?: readonly string[] | ToolSet;
    readonly excludedTools?: readonly string[] | ToolSet;
    /** MCP servers the runtime should connect to, keyed by name. */
    readonly mcpServers?: Readonly<Record<string, MCPServerConfig>>;
    /** A bring-your-own-key provider; such a session runs without a GitHub login and needs a `model`. */
    readonly provider?: CopilotProvider;
    /** Stream message and reasoning deltas. Default `true`. */
    readonly streaming?: boolean;
}
