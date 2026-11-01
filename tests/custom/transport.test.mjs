import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { GenerationJobs } from '../../src/generation-recovery/server-jobs.js';

test('browser transport retries a lost read by byte offset, not by generating again',async t=>{
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'st-transport-'));
    const nativeFetch=globalThis.fetch;
    let calls=0,lost=false;
    const jobs=new GenerationJobs({readWaitMs:5,fetchImpl:async()=>{
        calls++;
        return new Response(new ReadableStream({async start(controller){
            for(const token of ['data: hello\n\n','data: world\n\n','data: [DONE]\n\n']){await delay(10);controller.enqueue(new TextEncoder().encode(token));}
            controller.close();
        }}),{headers:{'content-type':'text/event-stream'}});
    }});
    globalThis.fetch=async(url,options)=>{
        const parsed=new URL(url,'http://localhost');
        const parts=parsed.pathname.split('/').filter(Boolean);
        try {
            let result;
            if(options.method==='POST' && parts.length===3){
                const body=JSON.parse(options.body);
                result=await jobs.start(root,body.id,body.context,body.payload,{},'http://localhost/generate',body.consumer);
            }else if(parts.at(-1)==='read'){
                result=await jobs.read(root,parts[3],Number(parsed.searchParams.get('offset')),parsed.searchParams.get('consumer'));
                if(result.chunk && !lost){lost=true;throw new TypeError('simulated network loss after response was produced');}
            }else if(parts.at(-1)==='cancel'){
                await jobs.cancel(root,parts[3],JSON.parse(options.body).consumer);result={ok:true};
            }else result=await jobs.list(root);
            return Response.json(result);
        }catch(error){if(error.status)return Response.json({error:error.message},{status:error.status});throw error;}
    };
    t.after(async()=>{globalThis.fetch=nativeFetch;await jobs.close();await fs.rm(root,{recursive:true,force:true});});
    const transport=await import('../../public/scripts/generation-recovery/browser-transport.js');
    const context={avatar:'Test.png',chatId:'test',type:'normal',base:{hash:'test'}};
    const response=await transport.fetchGeneration({stream:true},context,()=>({}),new AbortController().signal);
    assert.equal(await response.text(),'data: hello\n\ndata: world\n\ndata: [DONE]\n\n');
    assert.equal(calls,1);assert.equal(lost,true);assert.equal(response.recoveryResumeJob.state,'complete');
});

test('an upstream HTTP error is released so it cannot permanently block the next generation',async t=>{
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'st-http-error-'));
    const nativeFetch=globalThis.fetch;
    const jobs=new GenerationJobs({readWaitMs:5,fetchImpl:async()=>Response.json({error:{message:'synthetic failure'}},{status:503})});
    globalThis.fetch=async(url,options)=>{
        const u=new URL(url,'http://localhost');const parts=u.pathname.split('/').filter(Boolean);
        let data;
        if(parts.length===3 && options.method==='POST'){
            const input=JSON.parse(options.body);data=await jobs.start(root,input.id,input.context,input.payload,{},'http://localhost/generate',input.consumer);
        }else if(parts.at(-1)==='read') data=await jobs.read(root,parts[3],Number(u.searchParams.get('offset')),u.searchParams.get('consumer'));
        else if(parts.at(-1)==='cancel'){await jobs.cancel(root,parts[3],JSON.parse(options.body).consumer);data={ok:true};}
        else data=jobs.list(root);
        return Response.json(data);
    };
    t.after(async()=>{globalThis.fetch=nativeFetch;await jobs.close();await fs.rm(root,{recursive:true,force:true});});
    const transport=await import('../../public/scripts/generation-recovery/browser-transport.js');
    const response=await transport.fetchGeneration({stream:true},{avatar:'Test.png',chatId:'test',type:'normal',base:{hash:'x'}},()=>({}),new AbortController().signal);
    assert.equal(response.status,503);
    assert.equal(jobs.list(root).length,0);
    assert.equal(transport.isActiveGeneration(response.recoveryResumeJob.id),false);
});
