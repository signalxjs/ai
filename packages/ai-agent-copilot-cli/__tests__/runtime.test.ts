// @vitest-environment node
/**
 * The adapter against the REAL Copilot runtime the SDK brings along, without a
 * login: the session has a provider of its own, a small server in this file
 * that speaks just enough of the chat-completions API.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { defineTool } from '@sigx/ai';
import type { AgentEvent, Policy } from '@sigx/ai-agent';
import { checkEventInvariants } from '@sigx/ai-agent/testing';
import { copilotCli, type CopilotCliAgent } from '@sigx/ai-agent-copilot-cli';

interface ToolCall {
    readonly name: string;
    readonly args: Record<string, unknown>;
}

/** Calls the tool it is given once per prompt, then answers with a text. */
function modelServer(call: () => ToolCall): Server {
    return createServer((request, response) => {
        let body = '';
        request.on('data', (d: Buffer) => (body += d.toString()));
        request.on('end', () => {
            const { model, messages } = JSON.parse(body) as { model: string; messages: { role: string }[] };
            const chunk = (rest: object) => response.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model, ...rest })}\n\n`);
            const send = (delta: object, finish: string | null = null) => chunk({ choices: [{ index: 0, delta, finish_reason: finish }] });
            response.writeHead(200, { 'content-type': 'text/event-stream' });
            if (messages.at(-1)!.role === 'tool') {
                send({ role: 'assistant', content: 'All ' });
                send({ content: 'done.' });
                send({}, 'stop');
            } else {
                const { name, args } = call();
                send({ role: 'assistant', tool_calls: [{ index: 0, id: `call_${messages.length}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
                send({}, 'tool_calls');
            }
            chunk({ choices: [], usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 } });
            response.end('data: [DONE]\n\n');
        });
    });
}

const echo = defineTool({
    name: 'echo',
    description: 'Echoes its input.',
    input: { '~standard': { version: 1, vendor: 'test', validate: (value) => ({ value }) } },
    jsonSchema: { type: 'object', properties: { n: { type: 'number' } } },
    execute: (input) => ({ echoed: input })
});

describe('@sigx/ai-agent-copilot-cli with the real runtime', () => {
    let root: string;
    let cwd: string;
    let server: Server;
    let agent: CopilotCliAgent;
    let call: ToolCall;

    beforeEach(async () => {
        root = await mkdtemp(join(tmpdir(), 'sigx-copilot-'));
        cwd = join(root, 'repo');
        await mkdir(cwd);
        server = modelServer(() => call);
        await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
        const env: Record<string, string | undefined> = { ...process.env, HOME: root, USERPROFILE: root, COPILOT_TELEMETRY_DISABLED: 'true' };
        for (const key of ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN', 'COPILOT_CLI_PATH']) delete env[key];
        agent = copilotCli({ env, baseDirectory: join(root, '.copilot'), logLevel: 'error' });
    });
    afterEach(async () => {
        await agent.dispose();
        await new Promise((r) => server.close(r));
        await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });

    const open = (policy: Policy, options: object = {}) =>
        agent.session({ cwd, model: 'local', provider: { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, apiKey: 'none' }, tools: [echo], policy, ...options });
    const run = async (session: Awaited<ReturnType<typeof open>>) => {
        const events: AgentEvent[] = [];
        const turn = session.prompt('go');
        for await (const e of turn) events.push(e);
        return { events, result: await turn.result };
    };

    it('runs a client tool after asking the policy, streams the answer, and resumes', async () => {
        call = { name: 'echo', args: { n: 1 } };
        const asked: unknown[] = [];
        const policy: Policy = (r) => (asked.push([r.toolName, r.input]), { type: 'permission', outcome: 'allow', scope: 'once' });
        const session = await open(policy);
        const all: AgentEvent[] = [];
        const reading = (async () => {
            for await (const e of session.subscribe({ epoch: 0, seq: 0 })) all.push(e);
        })();
        const { events, result } = await run(session);
        expect(result).toMatchObject({ stopReason: 'end_turn', usage: { inputTokens: 22, outputTokens: 14 } });
        expect(asked).toEqual([['echo', { n: 1 }]]);
        expect(events.find((e) => e.type === 'tool-update' && e.status === 'completed')).toMatchObject({ output: { echoed: { n: 1 } } });
        expect(events.flatMap((e) => (e.type === 'part-delta' ? [e.delta] : [])).join('')).toBe('All done.');
        const { ref } = session;
        await session.close();
        await reading;
        checkEventInvariants(all, { fromStart: true });

        const resumed = await open(policy, { resume: ref });
        expect((await run(resumed)).result.stopReason).toBe('end_turn');
        expect(asked).toHaveLength(2);
        await resumed.close();
    }, 60_000);

    it.skipIf(process.platform === 'win32')('a denied command does not run; an allowed one does, with its output', async () => {
        call = { name: 'bash', args: { command: 'echo out; echo err 1>&2; touch made.txt', description: 'Makes a file.' } };
        let outcome: 'allow' | 'deny' = 'deny';
        const session = await open(() => ({ type: 'permission', outcome, scope: 'once' }));
        const denied = await run(session);
        expect(denied.events.some((e) => e.type === 'tool-update' && e.status === 'denied')).toBe(true);
        expect(existsSync(join(cwd, 'made.txt'))).toBe(false);

        outcome = 'allow';
        const allowed = await run(session);
        expect(existsSync(join(cwd, 'made.txt'))).toBe(true);
        const output = (stream: string) => allowed.events.flatMap((e) => (e.type === 'ext' && e.name === 'terminal' && (e.data as { stream: string }).stream === stream ? [(e.data as { delta: string }).delta] : [])).join('');
        expect(output('stdout')).toContain('out');
        expect(output('stderr')).toContain('err');
        await session.close();
    }, 60_000);

    it('fails with auth_required when there is no login and no provider', async () => {
        await expect(agent.session({ cwd })).rejects.toMatchObject({ code: 'auth_required' });
    }, 60_000);
});
