/** Coding policies — by category, and by where a tool wants to reach. */

import { rule, type Policy, type PolicyResult } from '../policy/index.js';
import type { CodingCategory } from './categories.js';
import { globReach, isHomePath } from './glob.js';
import { isWindowsPath, isWithin, normalizePath, resolveFrom, type NormalizedPath } from './paths.js';

/** Allows permissions whose `category` is listed; no opinion otherwise. */
export function allowCategories(categories: readonly CodingCategory[]): Policy {
    const set = new Set<string>(categories);
    return rule('allowCategories', (request) => (request.kind === 'permission' && request.category !== undefined && set.has(request.category) ? { type: 'permission', outcome: 'allow', scope: 'once' } : undefined));
}

export interface DenyOutsideOptions {
    readonly additionalDirectories?: readonly string[];
    /** Where to find paths in a tool's input; default: the usual keys. */
    readonly paths?: (input: unknown) => readonly string[];
}

const PATH_KEYS = ['path', 'file_path', 'filePath', 'filename', 'file', 'cwd', 'directory', 'dir', 'target', 'destination', 'source', 'notebook_path', 'notebookPath', 'old_path', 'new_path', 'grantRoot'];
const LIST_KEYS = ['paths', 'files', 'additionalDirectories', 'additional_directories'];
/** Lists of `{ path }` — the Agent Client Protocol's `locations`; an adapter uses the second key when the tool's own input has the first. */
const LOCATION_KEYS = ['locations', 'toolLocations'];
/** What touches files: a call in one of these categories has a path, so one that names none is a question. */
const FILE_CATEGORIES = new Set<string>(['read', 'edit', 'delete', 'move'] satisfies CodingCategory[]);

/** Paths from the usual keys of a tool input (and the `path` of each entry in `locations` / `toolLocations`). */
export function pathsOf(input: unknown): string[] {
    if (typeof input !== 'object' || input === null) return [];
    const record = input as Record<string, unknown>;
    const out: string[] = [];
    for (const key of PATH_KEYS) if (typeof record[key] === 'string') out.push(record[key] as string);
    for (const key of LIST_KEYS) {
        const list = record[key];
        if (Array.isArray(list)) for (const v of list) if (typeof v === 'string') out.push(v);
    }
    for (const key of LOCATION_KEYS) {
        const locations = record[key];
        if (Array.isArray(locations)) for (const l of locations) if (typeof l === 'object' && l !== null && typeof (l as { path?: unknown }).path === 'string') out.push((l as { path: string }).path);
    }
    return out;
}

/**
 * Denies a permission whose input names a path outside `cwd` (and the extra
 * directories); relative paths are resolved against `cwd`. No opinion on
 * anything else, so it composes: `firstMatch(denyOutside(cwd), allowCategories([...]))`.
 *
 * An agent's file tool (category `read`, `edit`, `delete` or `move`) that names
 * no path is `'ask'`: the rule cannot tell where it reaches, so a person
 * decides, and a headless session refuses. A `read` may name a glob `pattern`
 * instead of a path: the part before its first wildcard counts as one, and a
 * glob that could climb out after it is `'ask'` too. A home folder (`~/…`) is
 * outside. The app's own tools (`source: 'client'`) are
 * left to the rules after this one.
 *
 * It compares TEXT. This entry runs at the edge and may judge paths of another
 * machine, so it never looks at a file system: a link inside `cwd` that leads
 * elsewhere reads as inside. Where the app itself opens the file (the ACP
 * adapter's `fs`), the real path is checked as well.
 */
export function denyOutside(cwd: string, options: DenyOutsideOptions = {}): Policy {
    const roots: NormalizedPath[] = [cwd, ...(options.additionalDirectories ?? [])].map(normalizePath);
    const extract = options.paths ?? pathsOf;
    const inside = (path: NormalizedPath) => roots.some((r) => isWithin(path, r));
    return rule('denyOutside', (request) => {
        if (request.kind !== 'permission') return undefined;
        const deny = (p: string): PolicyResult => ({ type: 'permission', outcome: 'deny', scope: 'once', message: `Tool "${request.toolName ?? 'unknown'}" may not touch "${p}": it is outside the working directory.` });
        const named = extract(request.input);
        for (const p of named) if (isHomePath(p) || !inside(resolveFrom(cwd, p))) return deny(p);
        const pattern = request.category === 'read' ? patternOf(request.input) : undefined;
        if (pattern !== undefined) {
            // A glob is relative to the folder it is given, if any.
            const folder = (request.input as { path?: unknown }).path;
            const base = typeof folder === 'string' ? joinOnto(cwd, folder) : cwd;
            const reach = globReach(pattern, isWindowsPath(cwd), (p) => resolveFrom(base, p), inside);
            if (reach === 'outside') return deny(pattern);
            return reach === 'unknown' ? 'ask' : undefined;
        }
        if (named.length === 0 && request.source !== 'client' && request.category !== undefined && FILE_CATEGORIES.has(request.category)) return 'ask';
        return undefined;
    });
}

/** `folder` as an absolute path under `cwd` — text again, so `resolveFrom` can take it as a base. */
function joinOnto(cwd: string, folder: string): string {
    const n = resolveFrom(cwd, folder);
    const sep = n.windows ? '\\' : '/';
    return `${n.root}${sep}${n.segments.join(sep)}`;
}

/** The glob a read names (`src/**`, `/etc/*`) — a path as far as "inside or outside" goes. */
function patternOf(input: unknown): string | undefined {
    if (typeof input !== 'object' || input === null) return undefined;
    const pattern = (input as { pattern?: unknown }).pattern;
    return typeof pattern === 'string' && pattern !== '' ? pattern : undefined;
}
