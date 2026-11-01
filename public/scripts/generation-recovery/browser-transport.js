const BASE = '/api/generation-recovery';
const receiver = crypto.randomUUID();
const active = new Map();
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const abortError = () => new DOMException('Generation stopped', 'AbortError');

async function request(url, getHeaders, { method = 'GET', body, signal } = {}) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25000);
    const stop = () => controller.abort();
    signal?.addEventListener('abort', stop, { once: true });
    try {
        const response = await fetch(BASE + url, { method, headers: getHeaders(), cache: 'no-store', body: body === undefined ? undefined : JSON.stringify(body), signal: controller.signal });
        const data = await response.json();
        if (!response.ok) throw Object.assign(new Error(data.error ?? 'Generation recovery request failed'), { status: response.status });
        return data;
    } finally { clearTimeout(timeout);signal?.removeEventListener('abort', stop); }
}
export async function getRecoveryConfig(getHeaders) { return request('/info', getHeaders); }
export async function pendingGenerations(getHeaders) { return request('/jobs', getHeaders); }
export function isActiveGeneration(id) { return active.has(id); }
export async function discardGeneration(job, getHeaders) {
    if (!job) return;
    active.delete(job.id);
    try { await request(`/jobs/${job.id}/cancel`, getHeaders, { method: 'POST', body: { consumer: receiver } }); } catch { /* A different receiving page retains its lease. */ }
}
export async function acknowledgeGeneration(job, getHeaders) {
    if (!job) return;
    try { await request(`/jobs/${job.id}/ack`, getHeaders, { method: 'POST', body: {} }); active.delete(job.id); } catch { /* A failed chat save keeps the server-side copy available for recovery. */ }
}
export async function fetchGeneration(payload, context, getHeaders, signal) {
    const job = { id: crypto.randomUUID(), context, state: 'starting' };
    active.set(job.id, job);
    let lastContact = Date.now();
    for (;;) {
        if (signal?.aborted) { active.delete(job.id);throw abortError(); }
        try {
            const info = await request('/jobs', getHeaders, { method: 'POST', body: { id: job.id, context, payload, consumer: receiver }, signal });
            Object.assign(job, info);break;
        } catch (error) {
            if (signal?.aborted) {
                request(`/jobs/${job.id}/cancel`, getHeaders, { method: 'POST', body: { consumer: receiver } }).catch(() => {});
                active.delete(job.id);throw abortError();
            }
            if (error.status || Date.now() - lastContact > (context.graceMs ?? 300000) + 30000) { active.delete(job.id);throw error; }
            await wait(1500);
        }
    }
    return reopenGeneration(job, getHeaders, signal);
}
export async function reopenGeneration(job, getHeaders, signal) {
    active.set(job.id, job);
    let offset = 0, packet = null, ended = false, lastContact = Date.now();
    const cancel = () => {
        ended = true;active.delete(job.id);
        request(`/jobs/${job.id}/cancel`, getHeaders, { method: 'POST', body: { consumer: receiver } }).catch(() => {});
    };
    signal?.addEventListener('abort', cancel, { once: true });
    async function read() {
        for (;;) {
            if (signal?.aborted) throw abortError();
            try {
                const result = await request(`/jobs/${job.id}/read?offset=${offset}&consumer=${encodeURIComponent(receiver)}`, getHeaders, { signal });
                lastContact = Date.now();job.state = result.state;return result;
            } catch (error) {
                if (signal?.aborted) throw abortError();
                if (error.status || Date.now() - lastContact > (job.graceMs ?? job.context.graceMs ?? 300000) + 30000) throw error;
                await wait(1500);
            }
        }
    }
    try {
        do { packet = await read(); } while (!packet.httpStatus && !packet.done);
    } catch (error) { active.delete(job.id);signal?.removeEventListener('abort', cancel);throw error; }
    if (!packet.httpStatus) {
        active.delete(job.id);signal?.removeEventListener('abort', cancel);
        await discardGeneration(job, getHeaders);
        throw new Error(packet.error ?? 'Generation ended before receiving a reply');
    }
    const stream = new ReadableStream({
        async pull(controller) {
            try {
                for (;;) {
                    if (signal?.aborted) throw abortError();
                    if (ended) { controller.close();return; }
                    const result = packet ?? await read();packet = null;offset = result.next;
                    if (result.chunk) {
                        const bytes = Uint8Array.from(atob(result.chunk), char => char.charCodeAt(0));
                        controller.enqueue(bytes);
                    }
                    if (result.done) { ended = true;signal?.removeEventListener('abort', cancel);controller.close();return; }
                    if (result.chunk) return;
                }
            } catch (error) { ended = true;signal?.removeEventListener('abort', cancel);active.delete(job.id);controller.error(error); }
        },
        cancel() { ended = true;signal?.removeEventListener('abort', cancel);active.delete(job.id); },
    });
    const response = new Response(stream, { status: packet.httpStatus, headers: { 'content-type': packet.contentType ?? 'text/event-stream' } });
    response.recoveryResumeJob = job;
    if (!response.ok) await discardGeneration(job, getHeaders);
    return response;
}
