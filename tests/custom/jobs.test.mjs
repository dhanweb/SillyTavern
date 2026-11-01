import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { GenerationJobs } from '../../src/generation-recovery/server-jobs.js';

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
