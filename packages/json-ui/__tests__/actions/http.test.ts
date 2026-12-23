import { describe, it, expect, vi, afterEach } from 'vitest';
import { signal } from '@sigx/reactivity';
import { createActionRunner, defaultHelpers, type HttpOptions } from '../../src/index.js';

/** Where a request for `url` went, or the error it was refused with. */
async function request(url: string, http: HttpOptions = {}): Promise<{ sent?: string; init?: RequestInit; error?: string }> {
    const out: { sent?: string; init?: RequestInit; error?: string } = {};
    const fetchMock = (async (target: string, init: RequestInit) => {
        out.sent = target;
        out.init = init;
        return new Response('{}');
    }) as unknown as typeof fetch;
    const runner = createActionRunner({
        env: { helpers: defaultHelpers, state: signal({}) as Record<string, unknown> },
        spec: () => ({}),
        http: { fetch: fetchMock, ...http },
        onError: (e) => { out.error = e.message; }
    });
    await runner.run([{ do: 'http', url }]);
    return out;
}

const APP = 'https://app.example/page/';

afterEach(() => vi.unstubAllGlobals());

describe('http: where a request may go', () => {
    const own: [string, string][] = [
        ['/api', 'https://app.example/api'],
        ['api?q=1', 'https://app.example/page/api?q=1'],
        ['https://app.example/api', 'https://app.example/api'],
        ['//app.example/api', 'https://app.example/api'],
        ['https://APP.example:443/api', 'https://app.example/api'],
        ['/go?to=https://other.example/', 'https://app.example/go?to=https://other.example/'],
        ['/a//other.example/x', 'https://app.example/a//other.example/x']
    ];
    it.each(own)('own origin: %s', async (url, sent) => {
        expect(await request(url, { baseUrl: APP })).toMatchObject({ sent });
    });

    const refused = [
        '//other.example/x', '/\\other.example/x', '\\\\other.example/x', '\\/other.example/x', '///other.example/x',
        '/\t/other.example/x', '/\n/other.example/x', ' //other.example/x', '\t//other.example/x', 'ht\ntps://other.example/x',
        'https://other.example/x', 'https:other.example/x', 'HTTPS:\\\\other.example/x',
        'https://app.example.other.example/', 'https://app.example@other.example/',
        'http://app.example/api', 'https://app.example:8443/api', 'https://sub.app.example/api'
    ];
    it.each(refused)('refused, however it is written: %j', async (url) => {
        const r = await request(url, { baseUrl: APP });
        expect(r.sent).toBeUndefined();
        expect(r.error).toMatch(/not an allowed host/);
    });

    it.each(['javascript:alert(1)', 'data:text/plain,x', 'file:///etc/hosts', 'blob:https://app.example/1'])('refused, not http(s): %s', async (url) => {
        const r = await request(url, { baseUrl: APP, allowHosts: ['app.example'] });
        expect(r.sent).toBeUndefined();
        expect(r.error).toMatch(/only http\(s\)/);
    });

    it('a listed host is reached however the address is written, and only that host', async () => {
        const http = { baseUrl: APP, allowHosts: ['api.example', '*.trusted.example'] };
        expect(await request('//api.example/x', http)).toMatchObject({ sent: 'https://api.example/x' });
        expect(await request('https://deep.trusted.example/x', http)).toMatchObject({ sent: 'https://deep.trusted.example/x' });
        expect((await request('//nottrusted.example/x', http)).error).toMatch(/not an allowed host/);
        expect((await request('https://api.example.other.example/x', http)).error).toMatch(/not an allowed host/);
    });

    it('the page is the base in a browser; `baseUrl` replaces it, and its origin is then the own one', async () => {
        vi.stubGlobal('location', { href: APP });
        expect(await request('/api')).toMatchObject({ sent: 'https://app.example/api' });
        expect((await request('//other.example/x')).error).toMatch(/not an allowed host/);
        const http = { baseUrl: 'https://api.example/v1/' };
        expect(await request('items', http)).toMatchObject({ sent: 'https://api.example/v1/items' });
        expect((await request(APP, http)).error).toMatch(/not an allowed host/);
    });

    it('without a base the custom fetch gets a path, never something that names a host', async () => {
        vi.stubGlobal('location', undefined);
        expect(await request('/api?q=1')).toMatchObject({ sent: '/api?q=1' });
        for (const url of ['//other.example/x', '/\\other.example/x']) expect((await request(url)).error).toMatch(/not an allowed host/);
        for (const url of ['/.//other.example/x', '/a/..//other.example/x', './/other.example/x']) {
            const r = await request(url);
            expect(r.sent).toBeUndefined();
            expect(r.error).toMatch(/not a valid URL/);
        }
        expect(await request('https://api.example/x', { allowHosts: ['api.example'] })).toMatchObject({ sent: 'https://api.example/x' });
    });

    it('a base that is no URL refuses relative addresses; listed hosts still work', async () => {
        const http = { baseUrl: '/api/', allowHosts: ['api.example'] };
        expect((await request('items', http)).error).toMatch(/not a valid URL/);
        expect(await request('https://api.example/x', http)).toMatchObject({ sent: 'https://api.example/x' });
    });

    it('redirects are refused: the platform is told not to follow them', async () => {
        expect((await request('/api', { baseUrl: APP })).init).toMatchObject({ redirect: 'error' });
    });
});
