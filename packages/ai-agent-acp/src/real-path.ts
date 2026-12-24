/**
 * Where a path really leads. The fence compares text first; before a file is
 * opened it also has to hold for what the file system makes of that text —
 * symbolic links and Windows junctions included.
 */

import { lstat, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

/**
 * The real path of `path`. For something that does not exist yet: the real
 * path of its nearest existing folder, plus the rest. `undefined` when that
 * cannot be said — a link whose target is missing (writing through it would
 * create the target), a loop, a folder we may not read.
 */
export async function realTarget(path: string): Promise<string | undefined> {
    const rest: string[] = [];
    for (let current = path; ; ) {
        try {
            return join(await realpath(current), ...rest);
        } catch (e) {
            const code = (e as { code?: string }).code;
            if (code !== 'ENOENT' && code !== 'ENOTDIR') return undefined;
        }
        const isLink = await lstat(current).then(
            (s) => s.isSymbolicLink(),
            () => false
        );
        if (isLink) return undefined;
        const parent = dirname(current);
        if (parent === current) return join(current, ...rest);
        rest.unshift(basename(current));
        current = parent;
    }
}
