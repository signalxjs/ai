/**
 * What a `session/request_permission` asks, in the shape a policy reads: every
 * file the tool call names, and a grant key that covers exactly those.
 */

import { pathsOf } from '@sigx/ai-agent/coding';
import type { AcpToolCallUpdate } from './schema.js';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The files a call names beside its input: its `locations`, and the diffs it carries. */
function namedPaths(call: AcpToolCallUpdate): string[] {
    const paths = new Set<string>();
    for (const l of call.locations ?? []) if (typeof l.path === 'string') paths.add(l.path);
    for (const c of call.content ?? []) if (c.type === 'diff' && typeof c.path === 'string') paths.add(c.path);
    return [...paths];
}

/**
 * `rawInput` plus the files the call names, as `locations`. A field of
 * `rawInput` is never replaced: if the tool has a `locations` of its own, ours
 * go under `toolLocations`. An input that is not an object is kept as `rawInput`.
 */
export function toPolicyInput(call: AcpToolCallUpdate): unknown {
    const locations = namedPaths(call).map((path) => ({ path }));
    const raw = call.rawInput;
    if (!locations.length) return raw;
    if (raw === undefined || raw === null) return { locations };
    if (!isRecord(raw)) return { rawInput: raw, locations };
    return 'locations' in raw ? { ...raw, toolLocations: locations } : { ...raw, locations };
}

/**
 * The key a session grant is kept under: the tool, and EVERYTHING the call
 * names — its command and all its files, or the whole input when it has
 * neither. A grant for one file never covers a call that names another.
 */
export function toPermissionKey(toolName: string, input: unknown): string {
    const paths = [...new Set(pathsOf(input))];
    const command = isRecord(input) ? input.command : undefined;
    if (command !== undefined) return `${toolName}:${JSON.stringify([command, ...paths])}`;
    if (paths.length) return `${toolName}:${paths.length === 1 && !paths[0]!.startsWith('[') ? paths[0] : JSON.stringify(paths)}`;
    return input === undefined ? toolName : `${toolName}:${JSON.stringify(input)}`;
}

/**
 * The call a permission request is about. The request carries a tool call
 * UPDATE: a field it leaves out still has the value announced earlier.
 */
export function mergeCall(known: AcpToolCallUpdate | undefined, update: AcpToolCallUpdate): AcpToolCallUpdate {
    if (!known) return update;
    const stated = Object.fromEntries(Object.entries(update).filter(([, v]) => v !== undefined && v !== null));
    return { ...known, ...stated } as AcpToolCallUpdate;
}
