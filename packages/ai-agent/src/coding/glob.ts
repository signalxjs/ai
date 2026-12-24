/**
 * Where a glob can reach — for a rule that has to say "inside" or "outside"
 * without a file system. The fixed part before the first wildcard is a path
 * and is judged like one; whatever could climb out after it is `'unknown'`,
 * never guessed.
 */

import type { NormalizedPath } from './paths.js';

export type GlobReach = 'inside' | 'outside' | 'unknown';

const MAX_EXPANSIONS = 256;

/** `~`, `~/x`, `~name/x`: a home folder to whoever expands it. A file that merely starts with a tilde (`~$a.docx`) is not. */
export function isHomePath(path: string): boolean {
    return /^~(?:$|[\\/]|[A-Za-z_][\w.-]*(?:$|[\\/]))/.test(path);
}

/** `{a,b}` written out; `undefined` for more than we care to look at, or braces that do not match. */
function expandBraces(pattern: string): string[] | undefined {
    const out: string[] = [];
    const queue = [pattern];
    while (queue.length) {
        if (out.length + queue.length > MAX_EXPANSIONS) return undefined;
        const current = queue.pop()!;
        const open = current.indexOf('{');
        if (open < 0) {
            if (current.includes('}')) return undefined;
            out.push(current);
            continue;
        }
        const alternatives: string[] = [];
        let depth = 0;
        let start = open + 1;
        let close = -1;
        for (let i = open; i < current.length; i++) {
            const c = current[i];
            if (c === '{') depth++;
            else if (c === ',' && depth === 1) {
                alternatives.push(current.slice(start, i));
                start = i + 1;
            } else if (c === '}' && --depth === 0) {
                close = i;
                break;
            }
        }
        if (close < 0) return undefined;
        alternatives.push(current.slice(start, close));
        // `{x}` and `{1..3}` are not alternatives; what they mean depends on the tool.
        if (alternatives.length < 2) return undefined;
        for (const a of alternatives) queue.push(current.slice(0, open) + a + current.slice(close + 1));
    }
    return out;
}

/** A character class of letters and digits, which cannot stand for a dot or a separator. */
const PLAIN_CLASS = /\[[!^]?(?:[A-Za-z0-9](?:-[A-Za-z0-9])?)+\]/g;

/**
 * `resolve` turns a path into its normalized form, `inside` says whether that
 * is allowed; `windows` says how the machine the glob runs on reads `\\`.
 */
export function globReach(pattern: string, windows: boolean, resolve: (path: string) => NormalizedPath, inside: (path: NormalizedPath) => boolean): GlobReach {
    if (isHomePath(pattern)) return 'outside';
    // Extended globs, and escapes where a backslash is no separator.
    if (/[?*+@!]\(/.test(pattern) || (!windows && pattern.includes('\\'))) return 'unknown';
    const expansions = expandBraces(pattern);
    if (!expansions) return 'unknown';
    let reach: GlobReach = 'inside';
    for (const glob of expansions) {
        if (isHomePath(glob)) return 'outside';
        const wildcard = glob.search(/[*?[]/);
        const fixed = wildcard < 0 ? glob : glob.slice(0, Math.max(glob.lastIndexOf('/', wildcard), glob.lastIndexOf('\\', wildcard), /^[A-Za-z]:/.test(glob) ? 1 : -1) + 1);
        const rest = glob.slice(fixed.length);
        if (!inside(resolve(fixed))) return 'outside';
        if (rest.includes('..') || rest.replace(PLAIN_CLASS, '').includes('[')) reach = 'unknown';
    }
    return reach;
}
