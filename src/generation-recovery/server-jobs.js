import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fingerprint } from './shared-state.js';

const ACTIVE = new Set(['starting', 'running']);
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const fail = (status, message) => Object.assign(new Error(message), { status });
const safeName = value => typeof value === 'string' && value.length > 0 && value.length < 250 && !/[\\/\0]/.test(value) && value !== '.' && value !== '..';

export class GenerationJobs {
    constructor({ graceMs = 300000, retentionMs = 86400000, leaseMs = 20000, readWaitMs = 10000, maxBytes = 10 * 1024 * 1024, fetchImpl = globalThis.fetch } = {}) {
        Object.assign(this, { graceMs, retentionMs, leaseMs, readWaitMs, maxBytes, fetchImpl });
        this.jobs = new Map();
        this.timer = setInterval(() => this.tick(), Math.max(10, Math.min(1000, graceMs / 4)));
        this.timer.unref();
    }
    key(root, id) {
        if (!ID.test(id)) throw fail(400, 'Invalid generation ID');
        const current = path.join(path.resolve(root), 'generation-recovery', id);
        const legacy = path.join(path.resolve(root), 'safari-generations', id);
        return !fs.existsSync(current) && fs.existsSync(path.join(legacy, 'meta.json')) ? legacy : current;
    }
    persist(job) {
        const { id, context, state, created, finished, httpStatus, contentType, size, error, acknowledged } = job;
        const file = path.join(job.dir, 'meta.json');
        fs.writeFileSync(file + '.tmp', JSON.stringify({ id, context, state, created, finished, httpStatus, contentType, size, error, acknowledged }), { mode: 0o600 });
        fs.renameSync(file + '.tmp', file);
    }
    get(root, id) {
        const dir = this.key(root, id);
        if (this.jobs.has(dir)) return this.jobs.get(dir);
        let meta;
        try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')); } catch { throw fail(404, 'Generation not found'); }
        if (meta.id !== id || !fs.existsSync(path.join(dir, 'body.bin'))) throw fail(404, 'Generation not found');
        const job = { ...meta, dir, root, size: fs.statSync(path.join(dir, 'body.bin')).size, events: new EventEmitter(), seen: Date.now(), receiver: null, lease: 0 };
        if (ACTIVE.has(job.state)) { job.state = 'interrupted'; job.finished = Date.now(); job.error = 'Server restarted during generation'; this.persist(job); }
        this.jobs.set(dir, job);
        return job;
    }
    info(job) {
        return { id: job.id, context: job.context, state: job.state, created: job.created, httpStatus: job.httpStatus, contentType: job.contentType, size: job.size, error: job.error, graceMs: this.graceMs };
    }
    list(root) {
        const ids = new Set();
        for (const directory of ['generation-recovery', 'safari-generations']) {
            try { for (const id of fs.readdirSync(path.join(path.resolve(root), directory))) if (ID.test(id)) ids.add(id); } catch { /* A new installation may not have either cache directory. */ }
        }
        const result = [];
        for (const id of ids) {
            try {
                const job = this.get(root, id);
                if (Date.now() - job.created > this.retentionMs && !ACTIVE.has(job.state)) { fs.rmSync(job.dir, { recursive: true, force: true }); this.jobs.delete(job.dir); continue; }
                if (!job.acknowledged && job.state !== 'cancelled') result.push(this.info(job));
            } catch { /* Ignore incomplete or expired job files. */ }
        }
        return result.sort((a, b) => a.created - b.created);
    }
    async start(root, id, context, payload, forwardHeaders, upstreamUrl, consumer) {
        const dir = this.key(root, id);
        if (this.jobs.has(dir) || fs.existsSync(path.join(dir, 'meta.json'))) {
            const job = this.get(root, id);
            if (job.context.avatar !== context.avatar || job.context.chatId !== context.chatId || job.context.base.hash !== context.base.hash) throw fail(409, 'Generation ID already used');
            return this.info(job);
        }
        const existing = this.list(root);
        if (existing.some(job => ACTIVE.has(job.state) && job.context.avatar === context.avatar && job.context.chatId === context.chatId)) throw fail(409, 'This chat already has a running generation');
        if (existing.length >= 20 || existing.filter(job => ACTIVE.has(job.state)).length >= 3) throw fail(429, 'Too many pending generations');
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        fs.chmodSync(path.dirname(dir), 0o700);
        fs.writeFileSync(path.join(dir, 'body.bin'), '', { mode: 0o600 });
        const job = { id, context, dir, root, state: 'starting', created: Date.now(), finished: null, httpStatus: null, contentType: 'text/event-stream', size: 0, error: null, acknowledged: false, seen: Date.now(), receiver: consumer, lease: Date.now(), events: new EventEmitter(), controller: new AbortController() };
        this.jobs.set(dir, job); this.persist(job);
        job.task = this.run(job, payload, forwardHeaders, upstreamUrl);
        return this.info(job);
    }
    async run(job, payload, headers, url) {
        try {
            const response = await this.fetchImpl(url, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: job.controller.signal });
            if (!ACTIVE.has(job.state)) return;
            job.httpStatus = response.status;
            job.contentType = response.headers.get('content-type') ?? 'application/json';
            job.state = 'running'; this.persist(job); job.events.emit('data');
            if (response.body) for await (const bytes of response.body) {
                if (!ACTIVE.has(job.state)) break;
                if (job.size + bytes.byteLength > this.maxBytes) { job.state = 'failed'; job.error = 'Generation exceeded the response size limit'; job.controller.abort(); break; }
                await fsp.appendFile(path.join(job.dir, 'body.bin'), bytes);
                job.size += bytes.byteLength; job.events.emit('data');
            }
            if (ACTIVE.has(job.state)) job.state = response.ok ? 'complete' : 'failed';
        } catch {
            if (ACTIVE.has(job.state)) { job.state = 'failed'; job.error = 'Upstream generation connection failed'; }
        } finally {
            job.finished = Date.now(); this.persist(job); job.events.emit('data');
        }
    }
    async read(root, id, offset, consumer) {
        if (!Number.isSafeInteger(offset) || offset < 0) throw fail(400, 'Invalid byte offset');
        if (typeof consumer !== 'string' || !consumer || consumer.length > 100) throw fail(400, 'Invalid receiver');
        const job = this.get(root, id);
        if (job.receiver && job.receiver !== consumer && Date.now() - job.lease < this.leaseMs) throw fail(409, 'Another page is receiving this generation');
        if (offset > job.size) throw fail(416, 'Byte offset exceeds the cached response');
        job.receiver = consumer; job.lease = Date.now(); job.seen = Date.now();
        if (offset === job.size && ACTIVE.has(job.state)) await new Promise(resolve => {
            const finish = () => { clearTimeout(timer);job.events.off('data', finish);resolve(); };
            const timer = setTimeout(finish, this.readWaitMs);
            job.events.once('data', finish);
        });
        const count = Math.min(128 * 1024, job.size - offset);
        const buffer = Buffer.alloc(count);
        if (count) {
            const file = await fsp.open(path.join(job.dir, 'body.bin'), 'r');
            try { await file.read(buffer, 0, count, offset); } finally { await file.close(); }
        }
        return { state: job.state, httpStatus: job.httpStatus, contentType: job.contentType, offset, next: offset + count, chunk: buffer.toString('base64'), done: !ACTIVE.has(job.state) && offset + count >= job.size, error: job.error };
    }
    async cancel(root, id, consumer) {
        const job = this.get(root, id);
        if (job.receiver && consumer !== job.receiver) throw fail(409, 'This page no longer owns the generation');
        job.state = 'cancelled'; job.finished = Date.now(); job.controller?.abort();
        this.persist(job); job.events.emit('data');
    }
    async ack(root, id) {
        const job = this.get(root, id); job.acknowledged = true; this.persist(job);
    }
    tick() {
        for (const job of this.jobs.values()) {
            if (ACTIVE.has(job.state) && Date.now() - job.seen > this.graceMs) {
                job.state = 'timedout'; job.finished = Date.now(); job.error = 'Browser disconnected beyond the configured recovery timeout';
                job.controller.abort(); this.persist(job); job.events.emit('data');
            }
            const age = Date.now() - (job.finished ?? job.created);
            if (!ACTIVE.has(job.state) && age > (job.acknowledged ? 300000 : this.retentionMs)) {
                fs.rmSync(job.dir, { recursive: true, force: true }); this.jobs.delete(job.dir);
            }
        }
    }
    async close() {
        clearInterval(this.timer);
        for (const job of this.jobs.values()) if (ACTIVE.has(job.state)) { job.state = 'interrupted';job.controller.abort(); }
        await Promise.allSettled(Array.from(this.jobs.values(), job => job.task));
    }
}

/** Mounted after native authentication and CSRF middleware. */
export function createGenerationRouter(express, options = {}) {
    const router = express.Router();
    const jobs = new GenerationJobs(options);
    router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); if (!req.user?.directories?.root) return res.sendStatus(403); next(); });
    const wrap = fn => (req, res) => Promise.resolve(fn(req, res)).catch(error => res.status(error.status ?? 500).json({ error: error.status ? error.message : 'Generation storage unavailable' }));
    router.get('/info', (req, res) => res.json({ version: 1, enabled: options.enabled !== false, graceMs: jobs.graceMs, retentionMs: jobs.retentionMs, streamingChatCompletion: true }));
    async function chatFile(req, context) {
        if (!safeName(context?.avatar) || !safeName(context?.chatId)) throw fail(400, 'Invalid chat identity');
        const root = fs.realpathSync(req.user.directories.chats);
        const file = path.join(root, context.avatar.replace('.png', ''), context.chatId + '.jsonl');
        let real;
        try { real = fs.realpathSync(file); } catch { throw fail(409, 'Chat must be saved before generation'); }
        if (!real.startsWith(root + path.sep)) throw fail(400, 'Invalid chat path');
        return fs.readFileSync(real, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).slice(1);
    }
    router.get('/jobs', wrap(async (req, res) => res.json(await jobs.list(req.user.directories.root))));
    router.post('/jobs', wrap(async (req, res) => {
        if (options.enabled === false) throw fail(409, 'Generation recovery is disabled');
        const { id, context, payload, consumer } = req.body ?? {};
        if (!['normal', 'regenerate', 'swipe', 'continue'].includes(context?.type) || !context?.base || payload?.stream !== true || (payload.n ?? 1) !== 1 || payload.tools?.length) throw fail(400, 'This generation is not eligible for reconnect recovery');
        if (typeof consumer !== 'string' || !consumer || consumer.length > 100) throw fail(400, 'Invalid receiver');
        jobs.key(req.user.directories.root, id);
        let existing;
        try { existing = jobs.get(req.user.directories.root, id); } catch (error) { if (error.status !== 404) throw error; }
        if (!existing && await fingerprint(await chatFile(req, context)) !== context.base.hash) throw fail(409, 'Saved chat differs from the generation baseline');
        const headers = {};
        for (const key of ['authorization', 'cookie', 'x-csrf-token', 'host']) if (req.headers[key]) headers[key] = req.headers[key];
        const port = req.socket.localPort;
        const info = await jobs.start(req.user.directories.root, id, context, payload, headers, `http://127.0.0.1:${port}/api/backends/chat-completions/generate`, consumer);
        res.json(info);
    }));
    router.get('/jobs/:id/read', wrap(async (req, res) => res.json(await jobs.read(req.user.directories.root, req.params.id, Number(req.query.offset), String(req.query.consumer ?? '')))));
    router.post('/jobs/:id/cancel', wrap(async (req, res) => { await jobs.cancel(req.user.directories.root, req.params.id, req.body?.consumer);res.json({ ok: true }); }));
    router.post('/jobs/:id/ack', wrap(async (req, res) => {
        const job = jobs.get(req.user.directories.root, req.params.id);
        if (!(await chatFile(req, job.context)).some(message => (message.extra?.generation_recovery_done ?? message.extra?.safari_resume_done) === job.id)) throw fail(409, 'Recovered reply has not yet been saved');
        await jobs.ack(req.user.directories.root, job.id);res.json({ ok: true });
    }));
    return router;
}
