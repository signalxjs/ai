/**
 * `serveSession` — expose one `AgentSession` to remote clients.
 *
 * Commands come in through `handleCommand` (idempotent by `commandId`, run
 * through `authorize` first), events go out through `events(from)`: a
 * `hello`, a replay from the session's buffer — or from an `EventLogStore`
 * when the buffer has moved on — then live. Where events are lost for good, a
 * `gap` says so and the stream continues with what is left.
 * Topology (WebSocket, `serverStream`, a relay) is the app's business.
 */

import type { AgentCapabilities, AgentEvent } from '../protocol/index.js';
import { AgentError, ReplayGapError, SessionBusyError } from '../protocol/index.js';
import type { AgentSession } from '../session/index.js';
import type { EventLogStore } from '../store/index.js';
import { createQueue, type AsyncQueue } from '../utils/queue.js';
import { coalesceFrames, type CoalesceOptions } from './coalesce.js';
import { cursorBefore, isWireCommand, WIRE_PROTOCOL_VERSION, type Cursor, type WireCommand, type WireErrorCode, type WireFrame, type WireReply } from './envelope.js';

export interface ServeSessionOptions {
    readonly agentId: string;
    readonly capabilities: AgentCapabilities;
    /** Durable events for replay beyond the in-memory buffer; every event is appended as it happens. */
    readonly eventLog?: EventLogStore;
    /** Per-principal command authorization; runs before idempotency, so a replayed unauthorized command stays refused. */
    readonly authorize?: (command: WireCommand, principal: unknown) => boolean | Promise<boolean>;
    /** Merge consecutive text deltas on the way out. Off by default. */
    readonly coalesce?: CoalesceOptions | false;
    /** Replies remembered for idempotent retries. Default 256. */
    readonly commandCacheSize?: number;
    /** Live events buffered while a store replay fills a gap; beyond it the stream fails. Default 10 000. */
    readonly tailBufferSize?: number;
}

export interface ServedSession {
    readonly sessionId: string;
    /** The last `(epoch, seq)` the session has emitted. */
    readonly head: Cursor;
    handleCommand(command: WireCommand, principal?: unknown): Promise<WireReply>;
    events(from?: Cursor, options?: { readonly signal?: AbortSignal }): AsyncIterable<WireFrame>;
    /** Stop serving (does not close the session). */
    close(): Promise<void>;
}

const V = WIRE_PROTOCOL_VERSION;
const PART_TYPES: ReadonlySet<string> = new Set(['text', 'image', 'file', 'resource']);
const DECISION_TYPES: ReadonlySet<string> = new Set(['permission', 'input', 'cancel']);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A `PromptPart` with the fields its variant requires: a `text` part its `text`, an `image` / `file` part a `mediaType` and exactly one of `data` / `url`, a `resource` part its `uri`. */
function isPromptPart(p: unknown): boolean {
    if (!isRecord(p) || typeof p.type !== 'string' || !PART_TYPES.has(p.type)) return false;
    switch (p.type) {
        case 'text':
            return typeof p.text === 'string';
        case 'image':
        case 'file':
            return typeof p.mediaType === 'string' && (typeof p.data === 'string') !== (typeof p.url === 'string');
        default:
            return typeof p.uri === 'string';
    }
}

/** The shape each command must have before it may reach the session; the reason it does not, otherwise. */
function validateCommand(command: WireCommand): string | undefined {
    switch (command.type) {
        case 'prompt': {
            if (typeof command.turnId !== 'string' || command.turnId.trim() === '') return 'prompt.turnId must be a non-empty string';
            const input: unknown = command.input;
            if (!Array.isArray(input) || !input.every(isPromptPart)) return 'prompt.input must be an array of prompt parts (text with text; image/file with mediaType and one of data/url; resource with uri)';
            const output: unknown = command.output;
            if (output !== undefined && (!isRecord(output) || !isRecord(output.schema))) return 'prompt.output must carry a JSON Schema object';
            return undefined;
        }
        case 'respond': {
            if (typeof command.requestId !== 'string') return 'respond.requestId must be a string';
            const decision: unknown = command.decision;
            if (!isRecord(decision) || typeof decision.type !== 'string' || !DECISION_TYPES.has(decision.type)) return 'respond.decision must be a permission, input or cancel decision';
            if (decision.type === 'permission' && ((decision.outcome !== 'allow' && decision.outcome !== 'deny') || (decision.scope !== 'once' && decision.scope !== 'session'))) {
                return 'respond.decision: a permission decision needs outcome allow|deny and scope once|session';
            }
            if (decision.type === 'input' && !Object.hasOwn(decision, 'answers')) return 'respond.decision: an input decision needs answers';
            return undefined;
        }
        case 'configure': {
            const patch: unknown = command.patch;
            if (!isRecord(patch) || !Object.values(patch).every((v) => typeof v === 'string')) return 'configure.patch must be an object of strings';
            return undefined;
        }
        case 'cancel': {
            const agentId: unknown = command.agentId;
            if (agentId !== undefined && (typeof agentId !== 'string' || agentId.trim() === '')) return 'cancel.agentId must be a non-empty string when present';
            return undefined;
        }
        default:
            return undefined;
    }
}

/** Everything the session still has, then live. */
function subscribeKept(session: AgentSession): AsyncIterable<AgentEvent> {
    try {
        return session.subscribe({ epoch: 0, seq: 0 });
    } catch (e) {
        if (!(e instanceof ReplayGapError)) throw e;
        return session.subscribe(e.oldest);
    }
}

/**
 * Whether events between `after` and `next` are missing. An older epoch's end
 * is not known, so the next epoch only has to be there from its start; one that
 * is left out altogether (`after` is before a resume) is missing. A merged
 * `part-delta` (a served client of another server) stands for several `seq`s
 * and is no proof — but no session starts with one.
 */
function skips(after: Cursor, next: AgentEvent): boolean {
    const seq = after.epoch < next.epoch ? 0 : after.seq;
    if (next.epoch > after.epoch + 1) return true;
    return next.seq > seq + 1 && (seq === 0 || next.type !== 'part-delta');
}

/** What a session emits of its conversation. In a live one these come inside a turn. */
const CONVERSATION: ReadonlySet<string> = new Set(['user-message', 'part-start', 'tool-call']);

/**
 * Watches an epoch from its first event for a replayed history. Some harnesses
 * repeat the whole conversation after a resume, before any turn; what the log
 * has from earlier epochs would then show up twice.
 */
function createHistoryWatch(): { see(event: AgentEvent): void; /** The latest epoch that began with a replayed history. */ readonly epoch: number | undefined } {
    let undecided: number | undefined;
    let epoch: number | undefined;
    return {
        see(event) {
            if (event.seq === 1) undecided = event.epoch;
            if (undecided !== event.epoch) return;
            if (CONVERSATION.has(event.type)) epoch = event.epoch;
            if (event.type === 'turn-start' || epoch === event.epoch) undecided = undefined;
        },
        get epoch() {
            return epoch;
        }
    };
}

interface Tail {
    readonly events: AsyncIterable<AgentEvent>;
    /** The first event the session replayed, if any. */
    readonly first: AgentEvent | undefined;
    /** The epoch that began with a replayed history, if one did. */
    readonly historyEpoch: number | undefined;
    release(): void;
}

/**
 * Move a subscription into a queue of our own: a long store replay must not
 * overflow the session's per-subscriber backlog. Resolves once everything the
 * session replayed is in; `limit` bounds what may pile up on top of that — a
 * stalled store must fail the stream, not grow memory without limit.
 */
async function drain(source: AsyncIterable<AgentEvent>, limit: number): Promise<Tail> {
    const iterator = source[Symbol.asyncIterator]();
    const replayed: AgentEvent[] = [];
    const watch = createHistoryWatch();
    let queue: AsyncQueue<AgentEvent> | undefined;
    let done: ((q: AsyncQueue<AgentEvent>) => void) | undefined;
    const finish = (fn: (q: AsyncQueue<AgentEvent>) => void) => {
        done = fn;
        if (queue) fn(queue);
    };
    void (async () => {
        try {
            for (;;) {
                const next = await iterator.next();
                if (next.done) break;
                if (queue) queue.push(next.value);
                else {
                    watch.see(next.value);
                    replayed.push(next.value);
                }
            }
            finish((q) => q.end());
        } catch (e) {
            finish((q) => q.fail(e));
        }
    })();
    // The replay is in the subscription already; a macrotask lets all of it through.
    await new Promise((r) => setTimeout(r));
    let released = false;
    const release = () => {
        if (released) return;
        released = true;
        void iterator.return?.();
    };
    const own = createQueue<AgentEvent>({ onClose: release, maxSize: limit + replayed.length });
    for (const e of replayed) own.push(e);
    queue = own;
    done?.(own);
    return {
        events: own,
        first: replayed[0],
        historyEpoch: watch.epoch,
        release() {
            own.end();
            release();
        }
    };
}

export function serveSession(session: AgentSession, options: ServeSessionOptions): ServedSession {
    const cacheSize = options.commandCacheSize ?? 256;
    const replies = new Map<string, Promise<WireReply>>();
    let head: Cursor = { epoch: 0, seq: 0 };
    let serving = true;
    const history = createHistoryWatch();

    // Track the head (and feed the store) from everything the session has
    // buffered. Serving ends with this subscription: when it drops, `hello.head`
    // and `gap.resumeAt` would go stale, so commands are refused from then on.
    const tracking = subscribeKept(session)[Symbol.asyncIterator]();
    const tracker = (async () => {
        try {
            for (;;) {
                const next = await tracking.next();
                if (next.done) break;
                head = { epoch: next.value.epoch, seq: next.value.seq };
                history.see(next.value);
                if (options.eventLog) await options.eventLog.append(next.value);
            }
        } catch (e) {
            if (__DEV__) console.warn(`[sigx ai-agent] serveSession("${session.id}") stopped tracking events: ${e instanceof Error ? e.message : String(e)}`);
        } finally {
            serving = false;
        }
    })();

    const remember = (commandId: string, reply: Promise<WireReply>) => {
        replies.set(commandId, reply);
        if (replies.size > cacheSize) replies.delete(replies.keys().next().value as string);
    };

    const execute = async (command: WireCommand): Promise<WireReply> => {
        const ack = (turnId?: string): WireReply => ({ v: V, kind: 'ack', commandId: command.commandId, ...(turnId !== undefined ? { turnId } : {}) });
        const error = (code: WireErrorCode, message: string): WireReply => ({ v: V, kind: 'error', commandId: command.commandId, code, message });
        try {
            switch (command.type) {
                case 'prompt': {
                    const turn = session.prompt(command.input, { turnId: command.turnId, ...(command.output ? { output: command.output } : {}) });
                    // A busy session surfaces on the turn's result; anything else is the client's to observe.
                    const busy = await Promise.race([turn.result.then(() => undefined, (e: unknown) => e), Promise.resolve().then(() => undefined)]);
                    if (busy instanceof SessionBusyError) return error('busy', busy.message);
                    if (busy instanceof Error) return error(busy instanceof AgentError && busy.code === 'protocol_error' && /closed/.test(busy.message) ? 'closed' : 'internal', busy.message);
                    turn.result.catch(() => {});
                    return ack(turn.id);
                }
                case 'respond':
                    await session.respond(command.requestId, command.decision);
                    return ack();
                case 'cancel':
                    // The session's own id targets the running turn, like no target at all. A sub-agent target is
                    // refused here, not by the session: the capability is the served fact a client sees in `hello`.
                    if (command.agentId !== undefined && command.agentId !== session.id && options.capabilities.subagents !== 'control') {
                        return error('unsupported', `session "${session.id}" cannot cancel a sub-agent (subagents: "${options.capabilities.subagents}")`);
                    }
                    await session.cancel(command.agentId !== undefined ? { agentId: command.agentId } : undefined);
                    return ack();
                case 'configure':
                    if (!session.configure) return error('unsupported', `session "${session.id}" does not support configure()`);
                    await session.configure(command.patch);
                    return ack();
                case 'close':
                    await session.close();
                    return ack();
            }
        } catch (e) {
            return error('internal', e instanceof Error ? e.message : String(e));
        }
        return error('invalid', `unknown command type "${String((command as { type: unknown }).type)}"`);
    };

    const toFrame = (e: AgentEvent): WireFrame => ({ v: V, kind: 'event', epoch: e.epoch, seq: e.seq, event: e });

    async function* frames(from: Cursor | undefined, signal: AbortSignal | undefined): AsyncGenerator<WireFrame, void, undefined> {
        // Subscribe BEFORE the `hello` goes out: a consumer may act on the hello
        // (prompt, say) before it pulls the next frame, and nothing emitted in
        // between may be lost.
        let source: AsyncIterable<AgentEvent>;
        /** The buffer moved on: without a log, events after `from` are lost. */
        let evicted = false;
        /** Where `source` starts then; unknown for a session that does not say. */
        let oldest: Cursor | undefined;
        if (!from) source = session.subscribe();
        else {
            try {
                source = session.subscribe(from);
            } catch (e) {
                if (!(e instanceof AgentError) || e.code !== 'protocol_error') throw e;
                // Subscribe to what is left of the buffer and the live tail now:
                // nothing is missed, not even events a slow store has yet to append.
                evicted = true;
                if (e instanceof ReplayGapError) oldest = e.oldest;
                source = session.subscribe(oldest);
            }
        }
        /** Lets go of the subscription when the stream ends before it is read. */
        let release = async (): Promise<void> => {
            await source[Symbol.asyncIterator]().return?.();
        };
        /** Where the client stands. */
        let last: Cursor | undefined = from;
        let readLog = false;
        // The buffer has only the current epoch. A client from an older one may
        // miss the events before a resume, so what the session has comes first
        // into a queue of our own, to see which epoch that is. (`head` may not know
        // yet: it follows the session a moment later.)
        if (from && (evicted || from.epoch === 0 || from.epoch !== head.epoch)) {
            const tail = await drain(source, options.tailBufferSize ?? 10_000);
            source = tail.events;
            release = async () => tail.release();
            const epoch = tail.first?.epoch ?? head.epoch;
            // A replayed history stands for every epoch before it.
            const replayed = from.epoch < epoch && (tail.historyEpoch === epoch || history.epoch === epoch);
            if (replayed) last = { epoch, seq: 0 };
            readLog = options.eventLog !== undefined && (evicted || (!replayed && epoch > from.epoch + (from.epoch === 0 ? 1 : 0)));
        }
        const hello: WireFrame = { v: V, kind: 'hello', agentId: options.agentId, sessionId: session.id, sessionRef: session.ref, capabilities: options.capabilities, head };
        // The store may start too late as well (it was attached to a session that
        // had run for a while), and without one a resumed session has nothing from
        // before: the first event after the client's cursor tells.
        const asked = last;
        let unchecked = asked !== undefined;
        const gapBefore = (e: AgentEvent): WireFrame | undefined => {
            if (!unchecked) return undefined;
            unchecked = false;
            return skips(asked!, e) ? { v: V, kind: 'gap', from: from!, resumeAt: { epoch: e.epoch, seq: e.seq - 1 } } : undefined;
        };
        let handedOff = false;
        try {
            yield hello;
            if (readLog) {
                for await (const e of options.eventLog!.read(session.id, asked)) {
                    if (signal?.aborted) return;
                    if (last && !cursorBefore(last, e)) continue;
                    const gap = gapBefore(e);
                    if (gap) yield gap;
                    last = { epoch: e.epoch, seq: e.seq };
                    yield toFrame(e);
                }
            } else if (evicted) {
                unchecked = false;
                last = oldest ?? head;
                yield { v: V, kind: 'gap', from: from!, resumeAt: last };
            }
            handedOff = true;
        } finally {
            // Left before the tail took over (abort, a store error): release the subscription.
            if (!handedOff) await release();
        }
        const iterator = source[Symbol.asyncIterator]();
        const onAbort = () => {
            void iterator.return?.();
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        try {
            for (;;) {
                const next = await iterator.next();
                if (next.done || signal?.aborted) return;
                const e = next.value;
                if (last && !cursorBefore(last, e)) continue; // already delivered from the store
                const gap = gapBefore(e);
                if (gap) yield gap;
                last = { epoch: e.epoch, seq: e.seq };
                yield toFrame(e);
            }
        } finally {
            signal?.removeEventListener('abort', onAbort);
            await iterator.return?.();
        }
    }

    return {
        sessionId: session.id,
        get head() {
            return head;
        },
        async handleCommand(command, principal) {
            const commandId = (command as { commandId?: string } | null | undefined)?.commandId ?? '';
            if (!serving) return { v: V, kind: 'error', commandId, code: 'closed', message: `session "${session.id}" is no longer served` };
            if (!isWireCommand(command)) return { v: V, kind: 'error', commandId, code: 'invalid', message: 'not a wire command' };
            // Payloads come from a transport that parsed JSON from elsewhere: a
            // malformed one is refused here, never handed to the session. Not cached,
            // so the corrected command runs under the same id.
            const invalid = validateCommand(command);
            if (invalid) return { v: V, kind: 'error', commandId: command.commandId, code: 'invalid', message: invalid };
            if (options.authorize) {
                // One structured reply per command, even when the app's authorizer fails.
                let allowed: boolean;
                try {
                    allowed = await options.authorize(command, principal);
                } catch (e) {
                    return { v: V, kind: 'error', commandId: command.commandId, code: 'internal', message: `authorization failed: ${e instanceof Error ? e.message : String(e)}` };
                }
                if (!allowed) return { v: V, kind: 'error', commandId: command.commandId, code: 'unauthorized', message: `command "${command.type}" is not allowed` };
            }
            const cached = replies.get(command.commandId);
            if (cached) {
                // Least recently USED: a retried command stays hot.
                replies.delete(command.commandId);
                replies.set(command.commandId, cached);
                return cached;
            }
            const reply = execute(command);
            remember(command.commandId, reply);
            return reply;
        },
        events(from, o) {
            const stream = frames(from, o?.signal);
            return options.coalesce ? coalesceFrames(stream, options.coalesce) : stream;
        },
        async close() {
            serving = false;
            await tracking.return?.();
            await tracker;
        }
    };
}
