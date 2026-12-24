/**
 * Approvals and questions — Codex's server→client requests, answered through
 * the session's policy (`resolveRequest`) and mapped back onto Codex's
 * decisions. Grants stay in the session's memory; nothing is written to
 * Codex's own trust settings.
 */

import type { JsonSchema } from '@sigx/ai';
import type { Decision, PolicyRequest, Resolved } from '@sigx/ai-agent';
import type {
    CommandExecutionRequestApprovalParams,
    CommandExecutionRequestApprovalResponse,
    FileChangeRequestApprovalParams,
    FileChangeRequestApprovalResponse,
    PermissionsRequestApprovalParams,
    PermissionsRequestApprovalResponse,
    ToolRequestUserInputParams,
    ToolRequestUserInputResponse
} from './schema.js';

export type Resolve = (request: PolicyRequest) => Promise<Resolved>;

/**
 * `accept` / `decline` / `cancel`. Never `acceptForSession`: the session's own
 * grants remember an answer, for exactly what was asked, and Codex asks again.
 */
export function toCodexDecision(decision: Decision): 'accept' | 'decline' | 'cancel' {
    if (decision.type === 'cancel') return 'cancel';
    return decision.type === 'permission' && decision.outcome === 'allow' ? 'accept' : 'decline';
}

export async function approveCommand(params: CommandExecutionRequestApprovalParams, resolve: Resolve): Promise<CommandExecutionRequestApprovalResponse> {
    const command = params.command ?? '';
    // Everything beside the command that changes what a yes means.
    const rest = {
        ...(params.cwd ? { cwd: params.cwd } : {}),
        ...(params.kind === 'writeStdin' ? { stdin: true } : {}),
        ...(params.networkApprovalContext ? { network: params.networkApprovalContext } : {}),
        ...(params.additionalPermissions ? { additionalPermissions: params.additionalPermissions } : {})
    };
    const resolved = await resolve({
        kind: 'permission',
        callId: params.itemId,
        toolName: 'shell',
        input: { command, ...rest },
        category: 'execute',
        source: 'native',
        ...(params.reason ? { message: params.reason } : {}),
        permissionKey: `shell:${Object.keys(rest).length ? JSON.stringify([command, rest]) : command}`
    });
    return { decision: toCodexDecision(resolved.decision) };
}

/**
 * `paths` are the files of the `fileChange` item; Codex's request does not name
 * them itself. The grant key covers exactly what is named; a change that names
 * nothing has no key, so an answer to it is never remembered.
 */
export async function approveFileChange(params: FileChangeRequestApprovalParams, resolve: Resolve, paths: readonly string[] = []): Promise<FileChangeRequestApprovalResponse> {
    const named = [...(params.grantRoot ? [params.grantRoot] : []), ...paths];
    const resolved = await resolve({
        kind: 'permission',
        callId: params.itemId,
        toolName: 'apply_patch',
        input: { ...(params.grantRoot ? { grantRoot: params.grantRoot } : {}), ...(paths.length ? { paths: [...paths] } : {}) },
        category: 'edit',
        source: 'native',
        ...(params.reason ? { message: params.reason } : {}),
        ...(named.length ? { permissionKey: `apply_patch:${params.grantRoot && !paths.length ? params.grantRoot : JSON.stringify(named)}` } : {})
    });
    return { decision: toCodexDecision(resolved.decision) };
}

/** Allow grants the requested profile for the decision's scope; deny grants nothing. */
export async function approvePermissions(params: PermissionsRequestApprovalParams, resolve: Resolve): Promise<PermissionsRequestApprovalResponse> {
    const resolved = await resolve({
        kind: 'permission',
        callId: params.itemId,
        toolName: 'permissions',
        input: { permissions: params.permissions, cwd: params.cwd },
        category: 'other',
        source: 'native',
        ...(params.reason ? { message: params.reason } : {}),
        permissionKey: `permissions:${JSON.stringify(params.permissions)}`
    });
    const d = resolved.decision;
    if (d.type === 'permission' && d.outcome === 'allow') {
        return {
            permissions: {
                ...(params.permissions.network ? { network: params.permissions.network } : {}),
                ...(params.permissions.fileSystem ? { fileSystem: params.permissions.fileSystem } : {})
            },
            scope: d.scope === 'session' ? 'session' : 'turn'
        };
    }
    return { permissions: {}, scope: 'turn' };
}

/** One string (or enum) property per question. */
export function questionsSchema(params: ToolRequestUserInputParams): JsonSchema {
    const properties: Record<string, JsonSchema> = {};
    for (const q of params.questions) {
        properties[q.id] = {
            type: 'string',
            title: q.header,
            description: q.question,
            ...(q.options && !q.isOther ? { enum: q.options.map((o) => o.label) } : {}),
            ...(q.isSecret ? { format: 'password' } : {})
        };
    }
    return { type: 'object', properties, required: params.questions.map((q) => q.id), additionalProperties: false };
}

export async function askUserInput(params: ToolRequestUserInputParams, resolve: Resolve): Promise<ToolRequestUserInputResponse> {
    const resolved = await resolve({
        kind: 'input',
        callId: params.itemId,
        source: 'native',
        message: params.questions.map((q) => `${q.header}: ${q.question}`).join('\n'),
        options: params.questions.flatMap((q) => (q.options ?? []).map((o) => ({ id: `${q.id}:${o.label}`, label: o.label, description: o.description }))),
        schema: questionsSchema(params)
    });
    const answers: Record<string, { answers: string[] }> = {};
    const given = resolved.decision.type === 'input' ? resolved.decision.answers : undefined;
    for (const q of params.questions) {
        const value = typeof given === 'object' && given !== null ? (given as Record<string, unknown>)[q.id] : undefined;
        answers[q.id] = { answers: Array.isArray(value) ? value.map(String) : value === undefined || value === null ? [] : [String(value)] };
    }
    return { answers };
}
