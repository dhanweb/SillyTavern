import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import express from 'express';
import { createAccessGate, localRedirect } from '../../src/middleware/accessLogin.js';

const template = await fs.readFile(new URL('../../public/access-login.html', import.meta.url), 'utf8');

async function fixture(t) {
    let time = 0;
    let version = 'version-one';
    let attempts = 0;
    const app = express();
    app.use(express.urlencoded({ extended: false }));
    app.use(createAccessGate({
        html: template, idleMs: 1000, now: () => time,
        authenticate: async (username, password) => { attempts++; return username === 'fixture-user' && password === 'fixture-password'; },
        credentialVersion: async () => version,
    }));
    app.get('/', (_, res) => res.send('PRIVATE CHAT'));
    app.get('/api/private', (_, res) => res.json({ private: true }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
    const url = `http://127.0.0.1:${server.address().port}`;
    const call = (route, options = {}) => fetch(url + route, { redirect: 'manual', ...options });
    async function form() {
        const response = await call('/access/login?next=%2F');
        const html = await response.text();
        return { csrf: html.match(/name="csrf" value="([^"]+)"/)[1], cookie: response.headers.getSetCookie()[0].split(';')[0] };
    }
    async function login(options = {}) {
        const f = await form();
        const response = await call('/access/login', {
            method: 'POST', headers: { Cookie: f.cookie, Origin: url, ...options.headers },
            body: new URLSearchParams({ csrf: f.csrf, username: 'fixture-user', password: 'fixture-password', next: '/', ...options.body }),
        });
        const cookie = response.headers.getSetCookie().find(value => value.startsWith('st_access='))?.split(';')[0];
        return { response, cookie, f };
    }
    return { call, form, login, time: value => { time = value; }, version: value => { version = value; }, attempts: () => attempts };
}

test('private pages redirect to a semantic HTML form; APIs return 401 without a native browser challenge', async t => {
    const f = await fixture(t);
    const page = await f.call('/', { headers: { Accept: 'text/html' } });
    assert.equal(page.status, 303);
    assert.match(page.headers.get('location'), /^\/access\/login/);
    const api = await f.call('/api/private', { headers: { Accept: 'application/json' } });
    assert.equal(api.status, 401);
    assert.equal(api.headers.get('www-authenticate'), null);
    const html = await (await f.call('/access/login')).text();
    assert.match(html, /<form action="\/access\/login" method="post"/);
    assert.match(html, /name="username"[^>]*autocomplete="username"/);
    assert.match(html, /name="password"[^>]*autocomplete="current-password"/);
    assert.doesNotMatch(html, /fixture-password|PRIVATE CHAT/);
});

test('connected sessions remain valid beyond login age, then expire only after contact stops', async t => {
    const f = await fixture(t);
    const { response, cookie } = await f.login();
    assert.equal(response.status, 303);
    const header = response.headers.getSetCookie().find(value => value.startsWith('st_access='));
    assert.match(header, /HttpOnly/);
    assert.match(header, /SameSite=Lax/);
    assert.doesNotMatch(cookie, /fixture-user|fixture-password/);
    for (const time of [800, 1600, 2400, 3200, 4000, 4800]) {
        f.time(time);
        const heartbeat = await f.call('/access/session', { method: 'POST', headers: { Cookie: cookie, 'X-Access-Presence': '1' } });
        assert.equal(heartbeat.status, 200);
        assert.equal((await heartbeat.json()).disconnectedTimeoutSeconds, 1);
    }
    f.time(5700);
    assert.equal((await f.call('/api/private', { headers: { Cookie: cookie } })).status, 200);
    f.time(6700);
    assert.equal((await f.call('/api/private', { headers: { Cookie: cookie } })).status, 401);
    // Replaying the expired cookie never revives a server-side session.
    assert.equal((await f.call('/api/private', { headers: { Cookie: cookie } })).status, 401);
});

test('wrong credentials and forged/cross-origin login submissions are rejected', async t => {
    const f = await fixture(t);
    assert.equal((await f.login({ body: { password: 'WRONG' } })).response.status, 401);
    const before = f.attempts();
    assert.equal((await f.login({ body: { csrf: 'forged' } })).response.status, 403);
    assert.equal((await f.login({ headers: { Origin: 'https://other.example' } })).response.status, 403);
    assert.equal(f.attempts(), before);
});

test('logout and changed credentials invalidate even replayed cookies', async t => {
    const f = await fixture(t);
    const { cookie } = await f.login();
    assert.equal((await f.call('/access/logout', { method: 'POST', headers: { Cookie: cookie } })).status, 403);
    assert.equal((await f.call('/access/logout', { method: 'POST', headers: { Cookie: cookie, 'X-Access-Presence': '1' } })).status, 204);
    assert.equal((await f.call('/api/private', { headers: { Cookie: cookie } })).status, 401);
    const second = await f.login();
    f.version('version-two');
    assert.equal((await f.call('/api/private', { headers: { Cookie: second.cookie } })).status, 401);
});

test('privacy-suppressed Origin is accepted only with browser-proven same-origin context and a valid CSRF token', async t => {
    const f = await fixture(t);
    assert.equal((await f.login({ headers: { Origin: 'null', 'Sec-Fetch-Site': 'same-origin' } })).response.status, 303);
    assert.equal((await f.login({ headers: { Origin: 'null', 'Sec-Fetch-Site': 'cross-site' } })).response.status, 403);
    assert.equal((await f.login({ headers: { Origin: 'null' } })).response.status, 403);
});

test('secure reverse proxy cookies and local-only post-login redirects', async t => {
    const f = await fixture(t);
    const { response } = await f.login({ headers: { 'X-Forwarded-Proto': 'https' }, body: { next: '//evil.example' } });
    assert.match(response.headers.getSetCookie().find(value => value.startsWith('st_access=')), /Secure/);
    assert.equal(response.headers.get('location'), '/');
    for (const value of ['//evil.example', '/\\evil.example', '/\nevil.example', 'https://evil.example']) assert.equal(localRedirect(value), '/');
    assert.equal(localRedirect('/?chat=test#message'), '/?chat=test#message');
});
