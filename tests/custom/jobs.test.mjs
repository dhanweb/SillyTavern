import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import { createGenerationRouter, GenerationJobs } from '../../src/generation-recovery/server-jobs.js';
import { fingerprint } from '../../public/scripts/generation-recovery/shared-state.js';

const id = 'ba69d0b3-d531-4d67-b994-40c4d9b39ea5';
const context = { avatar: 'Test.png', chatId: 'test-chat', type: 'normal', base: { length: 1, hash: 'a', prefixHash: 'b', last: {} } };
test('legacy disk cache is found without moving or duplicating the stored reply', async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'st-legacy-'));
    const dir = path.join(root, 'safari-generations', id);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'meta.json'), JSON.stringify({ id, context, state: 'complete', created: Date.now(), size: 6 }));
    await fs.writeFile(path.join(dir, 'body.bin'), 'legacy');
    const jobs = new GenerationJobs({ graceMs: 7000 });
    t.after(async () => { await jobs.close(); await fs.rm(root, { recursive: true, force: true }); });
    assert.equal(jobs.list(root).length, 1);
    assert.equal(jobs.info(jobs.get(root, id)).graceMs, 7000);
    assert.equal(Buffer.from((await jobs.read(root, id, 0, 'new')).chunk, 'base64').toString(), 'legacy');
});
async function fixture(t, { graceMs=1000, leaseMs=40, chunks=['one', 'two', '[DONE]'], interval=15, maxBytes=1024 }={}) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'st-resume-'));
    let calls=0;
    const fetchImpl = async (_url, { signal }) => {
        calls++;
        return new Response(new ReadableStream({
            async start(controller) {
                try {
                    for (const chunk of chunks) { await delay(interval, undefined, { signal }); controller.enqueue(new TextEncoder().encode(chunk)); }
                    controller.close();
                } catch (error) { controller.error(error); }
            },
        }), { headers: { 'content-type': 'text/event-stream' } });
    };
    const jobs = new GenerationJobs({ graceMs, leaseMs, readWaitMs: 5, fetchImpl, maxBytes });
    t.after(async () => { await jobs.close(); await fs.rm(root, { recursive: true, force: true }); });
    return { root, jobs, fetchImpl, calls:()=>calls };
}
async function start(f, consumer='page') { return f.jobs.start(f.root,id,context,{ stream:true },{},'http://127.0.0.1:8000/api/backends/chat-completions/generate',consumer); }
async function readAll(f, consumer='page') {
    let offset=0, body='';
    for (let attempt=0;attempt<100;attempt++) {
        const read=await f.jobs.read(f.root,id,offset,consumer);
        body+=Buffer.from(read.chunk,'base64').toString(); offset=read.next;
        if(read.done) return { body, read };
        await delay(5);
    }
    throw Error('read did not finish');
}
test('duplicate start and detached/replayed reads invoke upstream exactly once', async t => {
    const f=await fixture(t); await Promise.all([start(f),start(f),start(f)]);
    await delay(70);
    const first=await readAll(f); const replay=await readAll(f);
    assert.equal(first.body,'onetwo[DONE]'); assert.equal(replay.body,first.body); assert.equal(f.calls(),1);
    assert.equal(first.read.state,'complete');
    assert.equal((await fs.stat(path.join(f.root,'generation-recovery',id,'meta.json'))).mode & 0o077, process.platform==='win32' ? 0o066 : 0);
});
test('network loss cancels after grace but preserves the partial cached response', async t => {
    const f=await fixture(t,{graceMs:60,interval:35}); await start(f);
    await delay(170);
    const result=await readAll(f);
    assert.equal(result.read.state,'timedout'); assert.ok(result.body.startsWith('one')); assert.ok(!result.body.includes('[DONE]'));
});
test('explicit stop is immediate and an old receiver cannot cancel a new receiver', async t => {
    const f=await fixture(t,{interval:80}); await start(f);
    await delay(55); await f.jobs.read(f.root,id,0,'new-page');
    await assert.rejects(f.jobs.cancel(f.root,id,'page'), { status:409 });
    await f.jobs.cancel(f.root,id,'new-page');
    assert.equal((await f.jobs.read(f.root,id,0,'new-page')).state,'cancelled');
    assert.equal((await f.jobs.list(f.root)).length,0);
});
test('completed buffers survive process restart without another provider call', async t => {
    const f=await fixture(t); await start(f); await delay(75); await f.jobs.close();
    const restarted=new GenerationJobs({fetchImpl:()=>{throw Error('must not generate again');},readWaitMs:5});
    t.after(()=>restarted.close());
    assert.equal((await restarted.list(f.root))[0].state,'complete');
    const read=await restarted.read(f.root,id,0,'restored-page');
    assert.equal(Buffer.from(read.chunk,'base64').toString(),'onetwo[DONE]');
    assert.equal(f.calls(),1);
});
test('jobs are scoped to user root and reject traversal or invalid byte offsets', async t => {
    const f=await fixture(t); await start(f);
    await assert.rejects(f.jobs.read(f.root+'-other',id,0,'page'),{status:404});
    await assert.rejects(f.jobs.read(f.root,'../meta',0,'page'),{status:400});
    await assert.rejects(f.jobs.read(f.root,id,-1,'page'),{status:400});
    await assert.rejects(f.jobs.start(f.root,id,{...context,chatId:'other'}, {stream:true},{},'http://127.0.0.1:8000/api/backends/chat-completions/generate','page'),{status:409});
});
test('bounded response storage cancels an oversized upstream', async t => {
    const f=await fixture(t,{maxBytes:4}); await start(f); await delay(70);
    assert.equal((await f.jobs.read(f.root,id,0,'page')).state,'failed');
});

test('an interrupted upstream stream keeps its received prefix and reports failure',async t=>{
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'st-partial-'));
    const jobs=new GenerationJobs({readWaitMs:5,fetchImpl:async()=>new Response(new ReadableStream({start(controller){
        controller.enqueue(new TextEncoder().encode('received prefix'));
        setTimeout(()=>controller.error(Error('synthetic upstream disconnect')),10);
    }}),{headers:{'content-type':'text/event-stream'}})});
    t.after(async()=>{await jobs.close();await fs.rm(root,{recursive:true,force:true});});
    await jobs.start(root,id,context,{stream:true},{},'http://localhost/generate','page');
    await delay(40);
    const result=await jobs.read(root,id,0,'page');
    assert.equal(result.state,'failed');assert.equal(Buffer.from(result.chunk,'base64').toString(),'received prefix');
    assert.ok(result.error);assert.equal(result.done,true);
});

test('router accepts streaming chat requests with function tools, buffers tool_calls, and acks after done mark', async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'st-tools-'));
    const chatsDir = path.join(root, 'chats');
    const charDir = path.join(chatsDir, 'Test');
    await fs.mkdir(charDir, { recursive: true });
    const chatFilePath = path.join(charDir, 'test-chat.jsonl');
    const header = { user_name: 'User', character_name: 'Test' };
    const initialMessages = [{ name: 'User', is_user: true, mes: 'hello' }];
    await fs.writeFile(chatFilePath, [header, ...initialMessages].map(row => JSON.stringify(row)).join('\n') + '\n');

    const base = {
        length: initialMessages.length,
        hash: await fingerprint(initialMessages),
        prefixHash: await fingerprint([]),
        last: initialMessages[0],
    };
    const sseBody = [
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"actual_content","arguments":"{\\"content\\":\\"hi\\"}"}}]}}]}\n\n',
        'data: [DONE]\n\n',
    ].join('');

    let upstreamCalls = 0;
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        req.user = { directories: { root, chats: chatsDir } };
        next();
    });
    app.post('/api/backends/chat-completions/generate', (_req, res) => {
        upstreamCalls++;
        res.setHeader('content-type', 'text/event-stream');
        res.write(sseBody.slice(0, 60));
        setTimeout(() => { res.end(sseBody.slice(60)); }, 20);
    });
    app.use('/api/generation-recovery', createGenerationRouter(express, { graceMs: 2000, leaseMs: 30, readWaitMs: 10 }));

    const server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    t.after(async () => {
        await new Promise(resolve => server.close(resolve));
        await fs.rm(root, { recursive: true, force: true });
    });

    const urlBase = `http://127.0.0.1:${port}/api/generation-recovery`;
    const jobId = '11111111-2222-4333-8444-555555555555';
    const createRes = await fetch(`${urlBase}/jobs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
            id: jobId,
            consumer: 'phone-a',
            context: { avatar: 'Test.png', chatId: 'test-chat', type: 'normal', base },
            payload: {
                stream: true,
                n: 1,
                tools: [{ type: 'function', function: { name: 'actual_content', parameters: { type: 'object' } } }],
            },
        }),
    });
    assert.equal(createRes.status, 200);
    await delay(60);

    let offset = 0;
    let combined = '';
    let readJson;
    for (let i = 0; i < 20; i++) {
        const readRes = await fetch(`${urlBase}/jobs/${jobId}/read?offset=${offset}&consumer=phone-b`);
        assert.equal(readRes.status, 200);
        readJson = await readRes.json();
        combined += Buffer.from(readJson.chunk, 'base64').toString();
        offset = readJson.next;
        if (readJson.done) break;
        await delay(10);
    }
    assert.equal(readJson.state, 'complete');
    assert.equal(combined, sseBody);
    assert.equal(upstreamCalls, 1);

    const savedMessages = [
        ...initialMessages,
        { name: 'Test', is_user: false, mes: 'hi', extra: { generation_recovery_done: jobId } },
    ];
    await fs.writeFile(chatFilePath, [header, ...savedMessages].map(row => JSON.stringify(row)).join('\n') + '\n');

    const ackRes = await fetch(`${urlBase}/jobs/${jobId}/ack`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(ackRes.status, 200);
    const listRes = await fetch(`${urlBase}/jobs`);
    assert.deepEqual(await listRes.json(), []);
});
