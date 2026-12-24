/**
 * `reduceAgentEvent` — fold one event into a transcript, IN PLACE.
 *
 * In place, because every surface that renders a transcript (a reactive
 * proxy in `./app`, a terminal, a server-side store) wants the smallest
 * possible write per event — a `part-delta` is one string append. Still
 * deterministic: nothing here reads a clock or generates an id, so replaying
 * the same events over a clone yields a deep-equal transcript, which is what
 * the conformance suite asserts. Callers who want immutability
 * `structuredClone` first.
 *
 * In place also means THROUGH the transcript it was handed, always. `./app`
 * passes a reactive proxy and renders what that proxy notifies, so a reducer
 * must never keep the object literal it just stored — `push(x); return x`,
 * `(t.turn = {…})`, `(o[k] ??= {…})` all evaluate to the raw object behind
 * the proxy, and writing through it notifies nobody. Store it, then read it
 * back out. It matters because storing is itself observable: pushing a
 * message re-renders the message list synchronously, and the row that render
 * creates starts observing `parts` before the part is pushed.
 *
 * Unknown `ext` namespaces are ignored; a registered extension owns
 * `transcript.ext[ns]`.
 */

import { addUsage, parsePartialJson } from '@sigx/ai';
import type { AgentEvent, EventOf } from '../protocol/index.js';
import { findToolMessage, spawnedAgent } from './agents.js';
import type { AgentMessage, AgentTranscript, ToolPartState } from './transcript.js';

export interface ReducerExtension {
    readonly ns: string;
    /** Called for every `ext` event in this namespace. */
    reduce(transcript: AgentTranscript, event: EventOf<'ext'>): void;
}

export type AgentReducer = (transcript: AgentTranscript, event: AgentEvent) => AgentTranscript;

export interface CreateReducerOptions {
    readonly extensions?: readonly ReducerExtension[];
}

export function createReducer(options: CreateReducerOptions = {}): AgentReducer {
    const extensions = new Map<string, ReducerExtension>();
    for (const x of options.extensions ?? []) extensions.set(x.ns, x);

    return (t, e) => {
        if (e.epoch > t.epoch && t.epoch > 0) {
            // The session was resumed: it is open again, and what the earlier
            // epoch left open (it may have crashed) cannot be answered any more.
            if (t.state !== 'idle') t.state = 'idle';
            for (const { requestId, callId } of Object.values(t.requests)) {
                delete t.requests[requestId];
                const tool = callId !== undefined ? findTool(t, callId) : undefined;
                if (tool?.requestId === requestId) delete tool.requestId;
            }
        }
        t.epoch = e.epoch;
        t.seq = e.seq;
        switch (e.type) {
            case 'turn-start':
                t.turn = { turnId: e.turnId ?? '' };
                break;
            case 'turn-end': {
                // Assign, then read back — `(t.turn = {…})` evaluates to the
                // literal, which aliases around a reactive proxy (see
                // `assistantMessage`), so the writes below would notify nobody.
                if (!t.turn || t.turn.turnId !== (e.turnId ?? '')) t.turn = { turnId: e.turnId ?? '' };
                const turn = t.turn!;
                turn.stopReason = e.stopReason;
                if (e.usage !== undefined) turn.usage = e.usage;
                if (e.costUsd !== undefined) turn.costUsd = e.costUsd;
                if (e.output !== undefined) turn.output = e.output;
                if (e.error !== undefined) turn.error = e.error;
                break;
            }
            case 'user-message':
                t.messages.push({
                    id: e.messageId,
                    role: 'user',
                    ...(e.turnId !== undefined ? { turnId: e.turnId } : {}),
                    ...(e.parentCallId !== undefined ? { parentCallId: e.parentCallId } : {}),
                    ...(e.author !== undefined ? { author: e.author } : {}),
                    parts: e.parts.map((p) => ({ ...p }))
                });
                break;
            case 'part-start': {
                const message = assistantMessage(t, e.messageId, e);
                message.parts.push(e.kind === 'text' ? { type: 'text', id: e.partId, text: '' } : { type: 'reasoning', id: e.partId, text: '' });
                break;
            }
            case 'part-delta': {
                const part = findPart(t, e.partId);
                if (part) part.text += e.delta;
                break;
            }
            case 'part-end': {
                const part = findPart(t, e.partId);
                if (part && part.type === 'reasoning') {
                    part.done = true;
                    if (e.providerData !== undefined) part.providerData = e.providerData;
                }
                break;
            }
            case 'tool-input-delta': {
                const open = findTool(t, e.callId);
                if (open) {
                    // A delta for a call that already landed is stale — never reopen it.
                    if (open.status === 'streaming') growInput(open, e.delta);
                    break;
                }
                const message = e.messageId !== undefined ? assistantMessage(t, e.messageId, e) : currentAssistant(t, e);
                message.parts.push({ type: 'tool', callId: e.callId, name: e.name, status: 'streaming', inputText: '' });
                // Read it back OUT: the literal aliases around the reactive
                // proxy, and writes to it notify nobody (see the header).
                const part = findTool(t, e.callId);
                if (part) growInput(part, e.delta);
                break;
            }
            case 'tool-call': {
                // Settle the part the input deltas opened, IN PLACE, so a view
                // keeps one card rather than gaining a second. Deliberately
                // does NOT move the part to `e.messageId`'s message or rewrite
                // `name`: every adapter that streams input knows both from the
                // first delta.
                const open = findTool(t, e.callId);
                if (open && open.status === 'streaming') {
                    // The call says how it was actually made. When it names no
                    // input the part must end up exactly as the non-streaming
                    // path leaves it — a repaired prefix is a reading of what
                    // was being written, not the arguments the call confirmed.
                    if (e.input !== undefined) open.input = e.input;
                    else delete open.input;
                    if (e.title !== undefined) open.title = e.title;
                    if (e.annotations !== undefined) open.annotations = e.annotations;
                    if (e.category !== undefined) open.category = e.category;
                    delete open.inputText;
                    open.status = 'pending';
                    break;
                }
                const message = e.messageId !== undefined ? assistantMessage(t, e.messageId, e) : currentAssistant(t, e);
                message.parts.push({
                    type: 'tool',
                    callId: e.callId,
                    name: e.name,
                    ...(e.input !== undefined ? { input: e.input } : {}),
                    ...(e.title !== undefined ? { title: e.title } : {}),
                    ...(e.annotations !== undefined ? { annotations: e.annotations } : {}),
                    ...(e.category !== undefined ? { category: e.category } : {}),
                    status: 'pending'
                });
                break;
            }
            case 'tool-update': {
                const tool = findTool(t, e.callId);
                if (!tool) break;
                tool.status = e.status;
                if (e.output !== undefined) tool.output = e.output;
                if (e.error !== undefined) tool.error = e.error;
                if (e.content !== undefined) tool.content = e.content;
                break;
            }
            case 'agent-start': {
                // One start per agent; a repeat (a harness that announces twice) changes nothing.
                if (t.agents[e.agentId]) break;
                const spawn = e.callId !== undefined ? findToolMessage(t, e.callId) : undefined;
                // The parent is the agent inside which the spawn happened: for a
                // call-bound agent, the call that the spawning call's message sits
                // in; for an ambient one, the call the event itself sits in.
                const within = spawn ? spawn.message.parentCallId : e.parentCallId;
                const parent = within !== undefined ? spawnedAgent(t, within) : undefined;
                // Depth comes from the call chain whenever the chain is conclusive: a
                // parent agent gives parent + 1, and a spawning call that sits in no
                // other call gives 0. The harness's own `depth` only counts when the
                // chain cannot say — an ambient agent, or a spawn inside a call no
                // agent claimed.
                const depth = parent ? parent.depth + 1 : spawn && within === undefined ? 0 : (e.depth ?? 0);
                t.agents[e.agentId] = {
                    agentId: e.agentId,
                    ...(e.callId !== undefined ? { callId: e.callId } : {}),
                    ...(parent ? { parentAgentId: parent.agentId } : {}),
                    depth,
                    ...(e.turnId !== undefined ? { turnId: e.turnId } : {}),
                    seq: e.seq,
                    ...(e.kind !== undefined ? { kind: e.kind } : {}),
                    ...(e.title !== undefined ? { title: e.title } : {}),
                    ...(e.description !== undefined ? { description: e.description } : {}),
                    ...(e.model !== undefined ? { model: e.model } : {}),
                    ...(e.background !== undefined ? { background: e.background } : {}),
                    status: 'running'
                };
                // Link the spawning tool part — through the transcript, never the
                // `spawn.part` we found before the store (same aliasing rule as
                // `assistantMessage`; the lookup is repeated on purpose).
                if (spawn) {
                    const part = findTool(t, e.callId!);
                    if (part) part.agentId = e.agentId;
                }
                break;
            }
            case 'agent-update': {
                const agent = t.agents[e.agentId];
                if (!agent) break;
                agent.status = e.status;
                if (e.summary !== undefined) agent.summary = e.summary;
                if (e.usage !== undefined) agent.usage = e.usage;
                if (e.costUsd !== undefined) agent.costUsd = e.costUsd;
                if (e.output !== undefined) agent.output = e.output;
                if (e.error !== undefined) agent.error = e.error;
                break;
            }
            case 'request': {
                t.requests[e.requestId] = {
                    requestId: e.requestId,
                    kind: e.kind,
                    seq: e.seq,
                    ...(e.turnId !== undefined ? { turnId: e.turnId } : {}),
                    ...(e.callId !== undefined ? { callId: e.callId } : {}),
                    ...(e.toolName !== undefined ? { toolName: e.toolName } : {}),
                    ...(e.message !== undefined ? { message: e.message } : {}),
                    ...(e.options !== undefined ? { options: e.options } : {}),
                    ...(e.schema !== undefined ? { schema: e.schema } : {}),
                    ...(e.permissionKey !== undefined ? { permissionKey: e.permissionKey } : {})
                };
                if (e.callId !== undefined) {
                    const tool = findTool(t, e.callId);
                    if (tool) tool.requestId = e.requestId;
                }
                break;
            }
            case 'request-resolved': {
                const open = t.requests[e.requestId];
                delete t.requests[e.requestId];
                if (open?.callId !== undefined) {
                    const tool = findTool(t, open.callId);
                    if (tool && tool.requestId === e.requestId) delete tool.requestId;
                }
                if (e.outcome === 'allow' && e.scope === 'session') {
                    const key = e.permissionKey ?? open?.permissionKey;
                    if (key !== undefined && !t.grants.includes(key)) t.grants.push(key);
                }
                break;
            }
            case 'config':
                t.config = [...e.options];
                break;
            case 'usage':
                if (e.scope === 'session') {
                    t.usage = e.usage;
                    if (e.costUsd !== undefined) t.costUsd = e.costUsd;
                } else {
                    t.usage = addUsage(t.usage, e.usage);
                    if (e.costUsd !== undefined) t.costUsd = (t.costUsd ?? 0) + e.costUsd;
                }
                break;
            case 'state':
                t.state = e.value;
                break;
            case 'error':
                t.error = { code: e.code, message: e.message, recoverable: e.recoverable };
                break;
            case 'ext':
                extensions.get(e.ns)?.reduce(t, e);
                break;
        }
        return t;
    };
}

/** The default reducer — no extensions. */
export const reduceAgentEvent: AgentReducer = createReducer();

function assistantMessage(t: AgentTranscript, id: string, e: AgentEvent): AgentMessage {
    for (let i = t.messages.length - 1; i >= 0; i--) {
        const m = t.messages[i]!;
        if (m.id === id) return m;
    }
    const actor = 'actor' in e && typeof e.actor === 'string' ? e.actor : undefined;
    t.messages.push({
        id,
        role: 'assistant',
        ...(e.turnId !== undefined ? { turnId: e.turnId } : {}),
        ...(actor !== undefined ? { actor } : {}),
        ...(e.parentCallId !== undefined ? { parentCallId: e.parentCallId } : {}),
        parts: []
    });
    // Read it back OUT of the transcript instead of returning the literal.
    // `t` may be a reactive proxy: it stores the raw object and hands out a
    // proxy on read, and the push itself notifies — synchronously, so a view
    // can render this message, and start observing its `parts`, before we
    // return. The caller's `message.parts.push(...)` must therefore go
    // through the proxy; the literal is an alias around it and its writes
    // would notify nobody, leaving that message rendered for ever as empty.
    return t.messages[t.messages.length - 1]!;
}

/** The turn's latest assistant message at this nesting level, or a new `a:<turnId>:<n>`. */
function currentAssistant(t: AgentTranscript, e: AgentEvent): AgentMessage {
    let count = 0;
    for (let i = t.messages.length - 1; i >= 0; i--) {
        const m = t.messages[i]!;
        if (m.role !== 'assistant' || m.turnId !== e.turnId) continue;
        if (m.parentCallId === e.parentCallId) return m;
        count++;
    }
    return assistantMessage(t, `a:${e.turnId ?? ''}:${count}`, e);
}

function findPart(t: AgentTranscript, partId: string) {
    for (let i = t.messages.length - 1; i >= 0; i--) {
        const parts = t.messages[i]!.parts;
        for (let j = parts.length - 1; j >= 0; j--) {
            const p = parts[j]!;
            if ((p.type === 'text' || p.type === 'reasoning') && p.id === partId) return p;
        }
    }
    return undefined;
}

/**
 * How much raw argument text a streaming part accumulates before it stops
 * growing. Every delta re-reads the whole text, so an uncapped part is
 * unbounded memory and quadratic work over a stream we do not control. Past
 * the cap the part keeps what it has and further deltas are dropped: a DISPLAY
 * degrades, and the `tool-call` settles the part with the real input
 * regardless. The same cap, for the same reason, as `applyChunk`.
 */
const MAX_STREAMING_INPUT_TEXT = 100_000;

/** Grow a streaming part's raw text and re-read the arguments from the whole of it. */
function growInput(part: ToolPartState, delta: string): void {
    const soFar = part.inputText ?? '';
    if (soFar.length >= MAX_STREAMING_INPUT_TEXT) return;
    part.inputText = (soFar + delta).slice(0, MAX_STREAMING_INPUT_TEXT);
    const parsed = parsePartialJson(part.inputText);
    // ABSENT, not `undefined`: `'input' in part` is what a view branches on.
    if (parsed === undefined) delete part.input;
    else part.input = parsed;
}

function findTool(t: AgentTranscript, callId: string): ToolPartState | undefined {
    for (let i = t.messages.length - 1; i >= 0; i--) {
        const parts = t.messages[i]!.parts;
        for (let j = parts.length - 1; j >= 0; j--) {
            const p = parts[j]!;
            if (p.type === 'tool' && p.callId === callId) return p;
        }
    }
    return undefined;
}
