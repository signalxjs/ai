/** A spec reaches what the host registered and nothing else: no inherited names, no objects passed off as elements. */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { signal } from '@sigx/reactivity';
import { defineApp, jsx } from 'sigx';
import { UIView, createUIRuntime, type UIComponentProps, type UIRuntime } from '../../src/app/index.js';
import { baseCatalog, createActionRunner, defaultHelpers, defineCatalog, evaluateSource, validateSpec, type UISpec } from '../../src/index.js';
import { webRegistry } from '../../src/web/index.js';

const INHERITED = ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__', '__defineGetter__'];
const closers: (() => void)[] = [];
afterEach(() => {
    for (const close of closers.splice(0).reverse()) close();
    vi.restoreAllMocks();
});

function mount(props: Record<string, unknown>): { html(): string; runtime(): UIRuntime } {
    const host = document.createElement('div');
    let runtime!: UIRuntime;
    const app = defineApp(jsx(UIView, { registry: webRegistry(), onRuntime: (r: UIRuntime) => { runtime = r; }, ...props } as never) as never);
    app.mount(host);
    closers.push(() => app.unmount());
    return { html: () => host.innerHTML.replace(/<!--.*?-->/g, ''), runtime: () => runtime };
}

/** Shaped like an element, in case something takes it for one. */
const element = { type: 'section', props: { id: 'forged' }, children: [], key: null, dom: null };

describe('names every object inherits', () => {
    it.each(INHERITED)('node type "%s" renders nothing, streaming or done', (type) => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const spec = { version: 1, root: { type: 'stack', children: [{ type, props: { ...element }, children: [{ type: 'text', props: { text: 'inside' } }] }, { type: 'text', props: { text: 'after' } }] } } as UISpec;
        for (const done of [true, false]) {
            const html = mount({ spec, done }).html();
            expect(html).toContain('after');
            expect(html).not.toContain('inside');
            expect(html).not.toContain('forged');
        }
    });

    it.each(INHERITED)('"%s" is unknown to the validator as component, prop, event, helper, method and action', (name) => {
        const messages = validateSpec({ version: 1, root: { type: 'stack', children: [
            { type: name },
            { type: 'text', props: Object.fromEntries([['text', { $: `${name}(1)` }], [name, 1]]) },
            { type: 'text', props: { text: { $: `(1).${name}()` } } },
            { type: 'button', props: { label: 'x' }, on: Object.fromEntries([[name, []], ['press', [{ do: name }]]]) }
        ] } }, baseCatalog).map((i) => i.message);
        expect(messages).toContain(`unknown component "${name}"`);
        expect(messages).toContain(`unknown prop "${name}" on text`);
        expect(messages).toContain(`unknown helper "${name}"`);
        expect(messages.some((m) => m.startsWith(`unknown method ".${name}()"`))).toBe(true);
        expect(messages).toContain(`button has no "${name}" event`);
        expect(messages).toContain(`unknown action "${name}"`);
    });

    it.each(INHERITED)('"%s" is no action, no named action, no value and no computed', async (name) => {
        const errors: string[] = [];
        const runner = createActionRunner({
            env: { helpers: defaultHelpers, state: signal({}) as Record<string, unknown> },
            spec: () => ({ actions: {} }),
            onError: (e) => errors.push(e.message)
        });
        await runner.run([{ do: name }]);
        await runner.run([{ do: 'call', action: name }]);
        expect(errors).toEqual([`unknown action "${name}"`, `no spec action named "${name}"`]);

        const rt = createUIRuntime();
        rt.apply({ type: 'spec', spec: { version: 1, state: { obj: {} }, computed: { ok: { $: '1' } } } });
        expect(evaluateSource(name, rt.rootScope, rt.env)).toBeUndefined();
        expect(evaluateSource(`obj.${name}`, rt.rootScope, rt.env)).toBeUndefined();
        expect(evaluateSource(`obj["${name}"]`, rt.rootScope, rt.env)).toBeUndefined();
        expect(evaluateSource('ok', rt.rootScope, rt.env)).toBe(1);
        rt.dispose();
    });

    it.each(INHERITED)('the web components take "%s" for an unknown variant or alignment', (name) => {
        const html = mount({ spec: { version: 1, root: { type: 'stack', props: { align: name, justify: name }, children: [{ type: 'text', props: { text: 'hello', variant: name } }] } } }).html();
        expect(html).toContain('<span');
        expect(html).toContain('hello');
        expect(html).not.toContain('native code');
    });

    it.each(INHERITED)('an event named "%s" keeps the default mode: a second one is dropped', async (name) => {
        let runs = 0;
        const rt = createUIRuntime({ actions: { slow: async () => { runs++; await new Promise((r) => setTimeout(r, 5)); } } });
        const node = { type: 'button' };
        rt.dispatch(node, name, [{ do: 'slow' }], rt.rootScope);
        rt.dispatch(node, name, [{ do: 'slow' }], rt.rootScope);
        await new Promise((r) => setTimeout(r, 20));
        expect(runs).toBe(1);
        rt.dispose();
    });
});

describe('objects where text belongs', () => {
    const catalog = defineCatalog({
        extends: baseCatalog,
        components: { heading: { description: 'A heading', props: { title: { type: 'string' }, level: { type: 'number' }, data: { type: 'array' } } } }
    });
    const seen: UIComponentProps[] = [];
    const registry = webRegistry({
        // What a host component does: it shows its props as children.
        heading: (p) => {
            seen.push(p);
            return jsx('h1', { children: [p.title, p.level, p.extra] as never });
        }
    });
    const show = (value: unknown) => mount({
        catalog, registry,
        spec: { version: 1, state: { value }, root: { type: 'heading', props: { title: { $: 'value' }, level: { $: 'value' }, extra: { $: 'value' }, data: { $: 'value' } } } }
    }).html();

    it('a declared text prop arrives as text, a number or an undeclared one not at all', () => {
        for (const value of [element, [element], { type: 'section' }]) {
            const html = show(value);
            expect(html).not.toContain('<section');
            expect(html).toContain('"type":"section"');
        }
        expect(seen.at(-1)).not.toHaveProperty('level');
        expect(seen.at(-1)).not.toHaveProperty('extra');
    });

    it('plain values and declared arrays are untouched', () => {
        const html = show(7);
        expect(html).toBe('<h1>777</h1>');
        show([1, 2]);
        expect(seen.at(-1)!.title).toBe('1,2');
        expect(seen.at(-1)!.data).toEqual([1, 2]);
    });

    it('no prop of a base component turns an object into an element', () => {
        const v = { $: 'value' };
        const props = Object.fromEntries(['title', 'text', 'label', 'placeholder', 'kind', 'src', 'alt', 'width', 'variant', 'color', 'align', 'class', 'padding', 'gap', 'size', 'disabled', 'style'].map((k) => [k, v]));
        const children = Object.keys(baseCatalog.components).map((type) => ({ type, props }));
        for (const value of [element, [element]]) {
            expect(mount({ spec: { version: 1, state: { value }, root: { type: 'card', props, children } } }).html()).not.toContain('<section');
        }
    });
});
