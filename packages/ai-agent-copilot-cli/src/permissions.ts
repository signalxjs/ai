/**
 * `onPermissionRequest` / `onUserInputRequest` ↔ the policy. Every question
 * the runtime asks goes through the running turn's `resolve` (policy →
 * session grant → the client → timeout) and comes back as one of Copilot's
 * decisions. Grants stay in the session's memory: the runtime only ever hears
 * `approve-once`, so it remembers nothing on its own.
 *
 * The runtime asks for OUR client tools too (`kind: 'custom-tool'`): that is
 * where they get their permission, so the tool handler runs without asking
 * again.
 */

import { realpathSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import type { PermissionHandler, PermissionRequest, PermissionRequestResult } from '@github/copilot-sdk';
import type { Decision, PolicyRequest, TurnContext } from '@sigx/ai-agent';
import { AgentError } from '@sigx/ai-agent';
import { codingEvent, isWithin } from '@sigx/ai-agent/coding';
import type { UnstampedEvent } from '@sigx/ai-agent';
import type { CopilotSessionLike, UserInputHandler } from './options.js';

/**
 * Put the session in the `manual` permission mode, in which every request
 * comes to `onPermissionRequest`. Throws when the runtime does not end up there.
 */
export async function setManualMode(sdk: CopilotSessionLike): Promise<void> {
    // Read defensively: an app can have an SDK older than the peer range, or hand in its own client.
    const permissions = (sdk.rpc as CopilotSessionLike['rpc'] | undefined)?.permissions;
    if (typeof permissions?.setMode !== 'function') {
        throw new AgentError('protocol_error', '[sigx ai-agent-copilot-cli] the installed @github/copilot-sdk cannot set the permission mode — install 1.0.13 or later (1.x)');
    }
    let now: { mode: string; reason?: string };
    try {
        now = await permissions.setMode({ mode: 'manual' });
    } catch (e) {
        throw new AgentError('protocol_error', `[sigx ai-agent-copilot-cli] the runtime did not set the "manual" permission mode: ${e instanceof Error ? e.message : String(e)}`, false, { cause: e });
    }
    if (now.mode !== 'manual') {
        throw new AgentError('protocol_error', `[sigx ai-agent-copilot-cli] the session needs the "manual" permission mode, but the runtime keeps it in "${now.mode}"${now.reason ? ` (${now.reason})` : ''}`);
    }
}

export interface PermissionTarget {
    /** The turn that is running — its `resolve` is the policy entry point. */
    readonly ctx: TurnContext;
    /** Announce the call the ask is about (idempotent), so a denial has a call to land on. */
    announce(callId: string, name: string, input: unknown): void;
    /** Remember a denial so the call's completion reads `denied`, not `failed`. */
    markDenied(callId: string, message: string): void;
    emit(event: UnstampedEvent): void;
}

/**
 * The runtime reports real paths beside the ones it was given. Where a session
 * folder is itself a link, a real path inside it is written the way the app
 * named that folder, so a policy compares like with like.
 */
export function pathNamer(cwd: string, additionalDirectories: readonly string[] = []): (path: string) => string {
    const roots = [cwd, ...additionalDirectories].flatMap((root) => {
        const named = resolve(cwd, root);
        try {
            const real = realpathSync(named);
            return real === named ? [] : [{ named, real }];
        } catch {
            return []; // Not on this machine: nothing to translate.
        }
    });
    return (path) => {
        const root = roots.find((r) => isWithin(path, r.real));
        return root ? join(root.named, relative(root.real, path)) : path;
    };
}

/** `tool:path` for one file, all of them otherwise — a grant for one never covers another. */
const keyOf = (tool: string, paths: readonly string[]) => `${tool}:${paths.length === 1 ? paths[0] : JSON.stringify(paths)}`;

/** The policy request for one of Copilot's permission asks. `name` translates the real paths the runtime reports (`pathNamer`). */
export function toPolicyRequest(request: PermissionRequest, name: (path: string) => string = (path) => path): PolicyRequest {
    const asked = requestOf(request, name);
    // Running outside the sandbox is a question of its own, also for a command that was allowed before.
    if (!('requestSandboxBypass' in request) || !request.requestSandboxBypass) return asked;
    return { ...asked, input: { ...(asked.input as object), sandboxBypass: true }, permissionKey: `${asked.permissionKey} (outside the sandbox)` };
}

/** `tool:` and the whole input, for asks where every field can change what a yes means. */
const exactKey = (tool: string, input: unknown) => (input === undefined ? tool : `${tool}:${JSON.stringify(input)}`);

function requestOf(request: PermissionRequest, name: (path: string) => string): PolicyRequest {
    const callId = request.toolCallId !== undefined ? { callId: request.toolCallId } : {};
    switch (request.kind) {
        case 'shell':
            return {
                kind: 'permission',
                ...callId,
                toolName: 'shell',
                input: { command: request.fullCommandText, intention: request.intention, ...(request.possiblePaths.length ? { paths: request.possiblePaths } : {}) },
                category: 'execute',
                source: 'native',
                message: request.warning ?? request.intention,
                permissionKey: `shell:${request.fullCommandText}`
            };
        case 'write': {
            // One ask can plan several files; `fileName` is only the first.
            const files = new Set([request.fileName]);
            for (const edit of request.fileEdits ?? []) for (const side of [edit.before, edit.after]) if (side) files.add(name(side.path));
            if (request.resolvedPath !== undefined) files.add(name(request.resolvedPath));
            const [, ...more] = files;
            return {
                kind: 'permission',
                ...callId,
                toolName: 'write',
                input: { path: request.fileName, ...(more.length ? { paths: more } : {}), diff: request.diff, intention: request.intention },
                category: 'edit',
                source: 'native',
                message: request.intention,
                permissionKey: keyOf('write', [...files])
            };
        }
        case 'read': {
            const files = new Set([request.path]);
            if (request.resolvedPath !== undefined) files.add(name(request.resolvedPath));
            const [, ...more] = files;
            return {
                kind: 'permission',
                ...callId,
                toolName: 'read',
                input: { path: request.path, ...(more.length ? { paths: more } : {}), intention: request.intention },
                category: 'read',
                source: 'native',
                message: request.intention,
                permissionKey: keyOf('read', [...files])
            };
        }
        case 'url':
            return { kind: 'permission', ...callId, toolName: 'fetch', input: { url: request.url, intention: request.intention }, category: 'fetch', source: 'native', message: request.intention, permissionKey: `fetch:${request.url}` };
        case 'mcp':
            return {
                kind: 'permission',
                ...callId,
                toolName: `${request.serverName}/${request.toolName}`,
                input: request.args,
                annotations: { readOnly: request.readOnly },
                source: 'mcp',
                message: request.toolTitle,
                permissionKey: exactKey(`mcp:${request.serverName}/${request.toolName}`, request.args)
            };
        case 'custom-tool':
            return { kind: 'permission', ...callId, toolName: request.toolName, input: request.args, source: 'client', message: request.toolDescription, permissionKey: `tool:${request.toolName}` };
        case 'memory': {
            const input = { fact: request.fact, ...(request.action ? { action: request.action } : {}) };
            return { kind: 'permission', ...callId, toolName: 'memory', input, category: 'other', source: 'native', ...(request.reason ? { message: request.reason } : {}), permissionKey: exactKey('memory', input) };
        }
        case 'hook':
            return { kind: 'permission', ...callId, toolName: request.toolName, input: request.toolArgs, category: 'other', source: 'native', ...(request.hookMessage ? { message: request.hookMessage } : {}), permissionKey: exactKey(`hook:${request.toolName}`, request.toolArgs) };
        default: {
            const other = request as { kind: string; toolCallId?: string };
            const { toolCallId: _id, ...what } = other;
            return { kind: 'permission', ...callId, toolName: other.kind, input: request, category: 'other', source: 'native', permissionKey: exactKey(other.kind, what) };
        }
    }
}

/**
 * A decision as the runtime wants it. An allow is always `approve-once`: the
 * session's own grants remember it, for exactly what was asked. Copilot's
 * session approvals cover more (every use of a command, all writes).
 */
export function toCopilotDecision(decision: Decision): PermissionRequestResult {
    if (decision.type === 'permission' && decision.outcome === 'allow') return { kind: 'approve-once' };
    if (decision.type === 'permission') return { kind: 'reject', ...(decision.message !== undefined ? { feedback: decision.message } : {}) };
    return { kind: 'reject', feedback: 'The turn was cancelled.' };
}

export function createPermissionHandler(current: () => PermissionTarget | undefined, name?: (path: string) => string): PermissionHandler {
    return async (request) => {
        const target = current();
        if (!target) return { kind: 'user-not-available' };
        const policy = toPolicyRequest(request, name);
        if (request.toolCallId !== undefined) target.announce(request.toolCallId, policy.toolName ?? request.kind, policy.input);
        // A write shows its diff before it happens; the transcript gets it either way.
        if (request.kind === 'write' && request.diff) {
            target.emit(codingEvent('diff', { path: request.fileName, unifiedDiff: request.diff }, request.toolCallId !== undefined ? { parentCallId: request.toolCallId } : {}));
        }
        const resolved = await target.ctx.resolve(policy);
        const d = resolved.decision;
        if (!(d.type === 'permission' && d.outcome === 'allow') && request.toolCallId !== undefined) {
            target.markDenied(request.toolCallId, d.type === 'permission' ? (d.message ?? `"${policy.toolName}" was denied by policy.`) : 'The turn was cancelled.');
        }
        return toCopilotDecision(d);
    };
}

/** The `ask_user` tool: a question for the operator, resolved as `kind: 'input'`. */
export function createUserInputHandler(current: () => PermissionTarget | undefined): UserInputHandler {
    return async (request) => {
        const target = current();
        if (!target) return { answer: '', wasFreeform: true };
        const choices = request.choices ?? [];
        const resolved = await target.ctx.resolve({
            kind: 'input',
            toolName: 'ask_user',
            input: request,
            source: 'native',
            message: request.question,
            ...(choices.length ? { options: choices.map((c) => ({ id: c, label: c })) } : {}),
            ...(request.allowFreeform !== false || !choices.length ? { schema: { type: 'string' } } : {})
        });
        const d = resolved.decision;
        if (d.type !== 'input') return { answer: '', wasFreeform: true };
        const answer = answerText(d.answers);
        return { answer, wasFreeform: !choices.includes(answer) };
    };
}

/** The operator's answer as the one string the tool takes: a string, a chosen option id, or the first value of an object. */
export function answerText(answers: unknown): string {
    if (typeof answers === 'string') return answers;
    if (Array.isArray(answers)) return answers.map(answerText).filter(Boolean).join(', ');
    if (answers && typeof answers === 'object') {
        const values = Object.values(answers as Record<string, unknown>);
        return values.length ? answerText(values[0]) : '';
    }
    return answers === undefined || answers === null ? '' : String(answers);
}
