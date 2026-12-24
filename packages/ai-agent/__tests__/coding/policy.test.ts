import { describe, it, expect } from 'vitest';
import { createGrants, firstMatch, type PolicyContext, type PolicyRequest } from '@sigx/ai-agent';
import { allowCategories, denyOutside, pathsOf } from '@sigx/ai-agent/coding';

const ctx: PolicyContext = { sessionId: 's', interactive: false, grants: createGrants(), signal: new AbortController().signal };
const perm = (toolName: string, input: unknown, category?: string): PolicyRequest => ({ kind: 'permission', toolName, input, source: 'native', ...(category ? { category } : {}) });

describe('coding policies', () => {
    it('allowCategories allows listed categories and has no opinion otherwise', async () => {
        const policy = allowCategories(['read', 'search']);
        expect(await policy(perm('Read', {}, 'read'), ctx)).toMatchObject({ outcome: 'allow' });
        expect(await policy(perm('Bash', {}, 'execute'), ctx)).toBeUndefined();
        expect(await policy(perm('X', {}), ctx)).toBeUndefined();
        expect(await policy({ kind: 'input', source: 'native' }, ctx)).toBeUndefined();
    });

    it('pathsOf finds the usual keys', () => {
        expect(pathsOf({ file_path: '/a', paths: ['/b', '/c'], locations: [{ path: '/d' }], other: '/e' })).toEqual(['/a', '/b', '/c', '/d']);
        expect(pathsOf({ grantRoot: '/g', toolLocations: [{ path: '/h' }] })).toEqual(['/g', '/h']);
        expect(pathsOf('nope')).toEqual([]);
    });

    it('denyOutside denies paths outside cwd (POSIX, Windows, UNC), resolves relative ones, composes', async () => {
        const posix = denyOutside('/home/andy/repo', { additionalDirectories: ['/tmp/scratch'] });
        expect(await posix(perm('Edit', { file_path: '/home/andy/repo/src/a.ts' }), ctx)).toBeUndefined();
        expect(await posix(perm('Edit', { file_path: 'src/a.ts' }), ctx)).toBeUndefined();
        expect(await posix(perm('Edit', { file_path: '../secrets' }), ctx)).toMatchObject({ outcome: 'deny', message: expect.stringContaining('../secrets') });
        expect(await posix(perm('Edit', { file_path: '/etc/passwd' }), ctx)).toMatchObject({ outcome: 'deny' });
        expect(await posix(perm('Read', { path: '/tmp/scratch/x' }), ctx)).toBeUndefined();
        expect(await posix(perm('Bash', { command: 'ls' }), ctx)).toBeUndefined();

        const win = denyOutside('C:\\Users\\andy\\My Repo');
        expect(await win(perm('Edit', { file_path: 'c:/users/ANDY/my repo/src/a.ts' }), ctx)).toBeUndefined();
        expect(await win(perm('Edit', { file_path: 'C:\\Users\\andy\\Other' }), ctx)).toMatchObject({ outcome: 'deny' });
        expect(await win(perm('Edit', { file_path: 'src\\..\\..\\Other' }), ctx)).toMatchObject({ outcome: 'deny' });
        expect(await win(perm('Edit', { file_path: 'D:\\Users\\andy\\My Repo\\a' }), ctx)).toMatchObject({ outcome: 'deny' });
        expect(await win(perm('Edit', { file_path: 'D:src\\a.ts' }), ctx)).toMatchObject({ outcome: 'deny' });
        expect(await win(perm('Edit', { file_path: 'C:src\\a.ts' }), ctx)).toBeUndefined();

        const unc = denyOutside('\\\\server\\share\\repo');
        expect(await unc(perm('Read', { path: '//server/share/repo/a' }), ctx)).toBeUndefined();
        expect(await unc(perm('Read', { path: '\\\\server\\share\\other' }), ctx)).toMatchObject({ outcome: 'deny' });

        const composed = firstMatch(denyOutside('/repo'), allowCategories(['edit']));
        expect(await composed(perm('Edit', { file_path: '/repo/a' }, 'edit'), ctx)).toMatchObject({ outcome: 'allow', ruleId: 'allowCategories' });
        expect(await composed(perm('Edit', { file_path: '/x' }, 'edit'), ctx)).toMatchObject({ outcome: 'deny', ruleId: 'denyOutside' });
    });

    it('asks about a file tool that names no path; commands, searches and the app\'s own tools are left alone', async () => {
        const policy = denyOutside('/repo');
        for (const category of ['read', 'edit', 'delete', 'move']) {
            expect(await policy(perm('X', {}, category), ctx), category).toBe('ask');
            expect(await policy(perm('X', undefined, category), ctx), category).toBe('ask');
            expect(await policy({ ...perm('X', {}, category), source: 'mcp' }, ctx), category).toBe('ask');
            expect(await policy({ ...perm('X', {}, category), source: 'client' }, ctx), category).toBeUndefined();
            expect(await policy(perm('X', { path: 'src/a.ts' }, category), ctx), category).toBeUndefined();
        }
        expect(await policy(perm('Bash', { command: 'ls' }, 'execute'), ctx)).toBeUndefined();
        expect(await policy(perm('Grep', { pattern: '^/x' }, 'search'), ctx)).toBeUndefined();
        expect(await policy(perm('X', {}), ctx)).toBeUndefined();
        // Inside `firstMatch` the question stands: a later rule does not answer it.
        expect(await firstMatch(denyOutside('/repo'), allowCategories(['edit']))(perm('Edit', {}, 'edit'), ctx)).toBe('ask');
    });

    it('a home folder is outside; a name that starts with a tilde is not', async () => {
        const policy = denyOutside('/repo');
        for (const path of ['~', '~/notes.md', '~andy/notes.md', '~\\notes.md']) expect(await policy(perm('Read', { path }, 'read'), ctx), path).toMatchObject({ outcome: 'deny' });
        for (const path of ['~$report.docx', 'src/~tmp']) expect(await policy(perm('Read', { path }, 'read'), ctx), path).toBeUndefined();
    });

    it('reads a glob as a path up to its first wildcard, and asks when it could climb after it', async () => {
        const read = (cwd: string, input: object) => denyOutside(cwd)(perm('Glob', input, 'read'), ctx);
        const inside = ['src/**', '**/*.ts', '*', 'src/*.{ts,tsx}', '{src,test}/**', '/repo/src/**', 'src/../test/*', '[a-z]*.ts', 'src/a.ts'];
        const outside = ['/etc/**', '../**', 'src/../../x/*', '~/x/*', '{src,../x}/**', '{/x,src}/**', '{~/x,src}/*', '/etc/hosts', '/repo-2/*', '{.{.,x},src}/x/*'];
        const unknown = ['src/*/../../../x/**', '*/../../x', 'src/**/{a,../../../x}', '{src', 'a}', '{a}/x', 'x{1..3}', '@(src|test)/**', '\\.\\./x', '[.][.]/x', '[!-~][!-~]/x', `{${Array.from({ length: 300 }, (_, i) => i).join(',')}}`];
        for (const pattern of inside) expect(await read('/repo', { pattern }), pattern).toBeUndefined();
        for (const pattern of outside) expect(await read('/repo', { pattern }), pattern).toMatchObject({ outcome: 'deny' });
        for (const pattern of unknown) expect(await read('/repo', { pattern }), pattern).toBe('ask');
        // Relative to the folder the call names.
        expect(await read('/repo', { path: 'src', pattern: '../test/*' })).toBeUndefined();
        expect(await read('/repo', { path: 'src', pattern: '../../x/*' })).toMatchObject({ outcome: 'deny' });
        expect(await read('/repo', { path: '/x', pattern: '*' })).toMatchObject({ outcome: 'deny' });

        const win = 'C:\\Users\\andy\\repo';
        for (const pattern of ['src\\**', 'src/**', 'C:\\Users\\andy\\repo\\src\\*', 'c:/users/ANDY/repo/*']) expect(await read(win, { pattern }), pattern).toBeUndefined();
        for (const pattern of ['C:\\Windows\\*', 'D:\\*', 'D:*', '..\\**', '\\\\server\\share\\*', '{src,D:\\x}\\*']) expect(await read(win, { pattern }), pattern).toMatchObject({ outcome: 'deny' });
        expect(await read(win, { pattern: 'src\\*\\..\\..\\..\\x' })).toBe('ask');
        expect(await read(win, { path: 'src', pattern: '..\\test\\*' })).toBeUndefined();
        const unc = '\\\\server\\share\\repo';
        expect(await read(unc, { path: 'src', pattern: '*' })).toBeUndefined();
        expect(await read(unc, { pattern: '\\\\server\\other\\*' })).toMatchObject({ outcome: 'deny' });
    });

    it('a custom path extractor replaces the default', async () => {
        const policy = denyOutside('/repo', { paths: (input) => [(input as { target: string }).target] });
        expect(await policy(perm('X', { target: '/repo/ok', file_path: '/elsewhere' }), ctx)).toBeUndefined();
        expect(await policy(perm('X', { target: '/elsewhere' }), ctx)).toMatchObject({ outcome: 'deny' });
    });
});
