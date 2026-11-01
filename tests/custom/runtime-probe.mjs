// Run only against the isolated local fixture configured in build-path/runtime-1-2.
// This creates a loopback mock provider and never calls a paid API.
import http from 'node:http';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

const base = 'http://127.0.0.1:18010';
let upstreamRequests = 0;
let abortedRequests = 0;
const provider = http.createServer(async (request, response) => {
    if (request.url !== '/v1/chat/completions') return response.writeHead(404).end();
    let body = '';
    for await (const chunk of request) body += chunk;
    const input = JSON.parse(body);
    upstreamRequests++;
    let finished = false;
    response.on('close', () => { if (!finished) abortedRequests++; });
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const count = input.model === 'slow-fixture' ? 30 : 4;
    for (let i = 0; i < count; i++) {
        await delay(700);
        if (response.destroyed) return;
        response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'RECOVER_OK ' }, finish_reason: null }] })}\n\n`);
    }
    finished = true;
    response.end('data: [DONE]\n\n');
});
await new Promise(resolve => provider.listen(18011, '127.0.0.1', resolve));

const cookies = new Map();
let csrf;
async function call(route, { data, method, headers = {}, form } = {}) {
    const response = await fetch(base + route, {
        redirect: 'manual', method: method ?? (data !== undefined || form ? 'POST' : 'GET'),
        headers: {
            Cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join('; '),
            ...(data !== undefined ? { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf } : {}),
            ...headers,
        },
        body: form ?? (data === undefined ? undefined : JSON.stringify(data)),
    });
    for (const cookie of response.headers.getSetCookie()) {
        const [pair] = cookie.split(';');
        const separator = pair.indexOf('=');
        cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
    }
    return response;
}
async function json(route, data) {
    const response = await call(route, { data });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    return body;
}
async function login() {
    const html = await (await call('/access/login')).text();
    const token = html.match(/name="csrf" value="([^"]+)"/)[1];
    const response = await call('/access/login', {
        headers: { Origin: base }, form: new URLSearchParams({ csrf: token, username: 'fixture-user', password: 'fixture-password', next: '/' }),
    });
    assert.equal(response.status, 303);
    csrf = (await json('/csrf-token')).token;
}
async function presence() {
    const response = await call('/access/session', { method: 'POST', headers: { 'X-Access-Presence': '1' } });
    assert.equal(response.status, 200);
}
const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const messages = [{ extra: {}, is_user: true, mes: 'Synthetic recovery fixture', name: 'You' }];
const identity = { avatar_url: 'Recovery Fixture.png', file_name: 'fixture-' + crypto.randomUUID() };
const header = { user_name: 'fixture', character_name: 'fixture', chat_metadata: { integrity: crypto.randomUUID() } };
const context = {
    avatar: identity.avatar_url, chatId: identity.file_name, type: 'normal', source: 'custom', model: 'fixture',
    started: new Date().toISOString(), base: { length: 1, hash: hash(messages), prefixHash: hash([]), last: messages[0] },
};
const payload = { chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:18011/v1', model: 'fixture', messages: [{ role: 'user', content: 'Synthetic fixture' }], stream: true, n: 1, max_tokens: 40 };
try {
    await login();
    assert.equal((await json('/api/generation-recovery/info')).graceMs, 12000);
    for (let i = 0; i < 4; i++) { await delay(4000); await presence(); }
    console.log('Connected session remained valid beyond its original 12-second age.');
    await json('/api/chats/save', { ...identity, chat: [header, ...messages] });
    const id = crypto.randomUUID();
    const body = { id, context, payload, consumer: 'runtime-fixture' };
    await json('/api/generation-recovery/jobs', body);
    await json('/api/generation-recovery/jobs', body);
    await delay(13000);
    assert.equal((await call('/api/generation-recovery/jobs')).status, 401);
    await login();
    const jobs = await json('/api/generation-recovery/jobs');
    assert.equal(jobs.find(job => job.id === id).state, 'complete');
    const recovered = await json(`/api/generation-recovery/jobs/${id}/read?offset=0&consumer=runtime-fixture`);
    const raw = Buffer.from(recovered.chunk, 'base64').toString();
    assert.match(raw, /RECOVER_OK/);
    assert.match(raw, /\[DONE\]/);
    assert.equal(upstreamRequests, 1);
    assert.equal((await call(`/api/generation-recovery/jobs/${id}/ack`, { data: {} })).status, 409);
    await json('/api/chats/save', { ...identity, chat: [header, ...messages, { name: 'Fixture', mes: 'RECOVER_OK', is_user: false, extra: { generation_recovery_done: id } }] });
    await json(`/api/generation-recovery/jobs/${id}/ack`, {});
    assert.ok((await json('/api/generation-recovery/jobs')).every(job => job.id !== id));
    console.log('Re-login recovered the cached reply; upstream was called exactly once.');
    // A second job has no reads, while login heartbeats continue independently.
    const secondIdentity = { ...identity, file_name: 'timeout-' + crypto.randomUUID() };
    await json('/api/chats/save', { ...secondIdentity, chat: [header, ...messages] });
    const secondId = crypto.randomUUID();
    await json('/api/generation-recovery/jobs', { id: secondId, context: { ...context, chatId: secondIdentity.file_name }, payload: { ...payload, model: 'slow-fixture' }, consumer: 'runtime-fixture' });
    for (let i = 0; i < 5; i++) { await delay(2800); await presence(); }
    const interrupted = await json(`/api/generation-recovery/jobs/${secondId}/read?offset=0&consumer=runtime-fixture`);
    assert.equal(interrupted.state, 'timedout');
    assert.ok(Buffer.from(interrupted.chunk, 'base64').toString().includes('RECOVER_OK'));
    assert.equal(abortedRequests, 1);
    assert.equal((await call('/api/generation-recovery/jobs', { method: 'POST', headers: { 'Content-Type': 'application/json' } })).status, 403);
    console.log(JSON.stringify({ connectedLoginDoesNotExpire: true, disconnectedLoginExpires: true, recoveryAfterRelogin: true, duplicateProviderCalls: false, configuredRecoveryTimeout: true, partialReplyPreserved: true, nativeCsrfEnforced: true, providerCalls: upstreamRequests }));
} finally {
    provider.closeAllConnections();
    await new Promise(resolve => provider.close(resolve));
}
