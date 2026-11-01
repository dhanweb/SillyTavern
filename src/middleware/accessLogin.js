import crypto from 'node:crypto';

const COOKIE = 'st_access';
const CSRF_COOKIE = 'st_access_csrf';
const LOGIN = '/access/login';
const equal = (a, b) => typeof a === 'string' && typeof b === 'string'
    && crypto.timingSafeEqual(crypto.createHash('sha256').update(a).digest(), crypto.createHash('sha256').update(b).digest());
const escapeHtml = value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' })[character]);

export function localRedirect(value) {
    return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') && !/[\\\x00-\x20]/.test(value) ? value : '/';
}

/** Opaque sessions are kept on the server so logout and expiry cannot be replayed. */
export function createAccessGate({ authenticate, credentialVersion, html, idleMs = 300000, now = Date.now }) {
    if (!Number.isFinite(idleMs) || idleMs < 1000 || idleMs > 86400000) {
        throw new Error('accessLogin.disconnectedTimeoutSeconds must be between 1 and 86400 seconds');
    }
    const sessions = new Map();
    const csrfKey = crypto.randomBytes(32);
    const sign = value => crypto.createHmac('sha256', csrfKey).update(value).digest('hex');
    const cookieOptions = request => ({
        path: '/', httpOnly: true, sameSite: 'lax',
        secure: request.secure || request.get('x-forwarded-proto') === 'https',
    });
    const cookies = request => Object.fromEntries((request.headers.cookie ?? '').split(';').map(item => {
        const separator = item.indexOf('=');
        return [item.slice(0, separator).trim(), item.slice(separator + 1)];
    }));
    const sameOrigin = request => {
        if (request.get('sec-fetch-site') === 'cross-site') return false;
        if (!request.get('origin')) return true;
        // Privacy/referrer policies can hide Origin even for native same-origin forms.
        // Sec-Fetch-Site is browser-controlled; cross-site opaque origins remain rejected.
        if (request.get('origin') === 'null') return request.get('sec-fetch-site') === 'same-origin';
        try { return new URL(request.get('origin')).host === request.get('host'); } catch { return false; }
    };
    const removeExpired = () => {
        for (const [id, session] of sessions) if (now() - session.seen >= idleMs) sessions.delete(id);
    };
    const sendLogin = (request, response, status = 200, message = '') => {
        const nonce = crypto.randomBytes(32).toString('hex');
        const token = `${nonce}.${sign(nonce)}`;
        response.cookie(CSRF_COOKIE, token, { ...cookieOptions(request), maxAge: 600000 });
        return response.status(status).type('html').send(html
            .replaceAll('{{CSRF_TOKEN}}', token)
            .replaceAll('{{NEXT}}', escapeHtml(localRedirect(request.query.next ?? request.body?.next)))
            .replaceAll('{{ERROR}}', escapeHtml(message)));
    };
    const validCsrf = request => {
        const token = request.body?.csrf;
        if (!sameOrigin(request) || !equal(token, cookies(request)[CSRF_COOKIE])) return false;
        const [nonce, signature] = token.split('.');
        return /^[a-f0-9]{64}$/.test(nonce) && equal(signature, sign(nonce));
    };

    return async function accessGate(request, response, next) {
        try {
            removeExpired();
            const id = cookies(request)[COOKIE];
            if (request.path === LOGIN) {
                response.set('Cache-Control', 'no-store');
                response.set('Content-Security-Policy', 'default-src \'none\'; style-src \'unsafe-inline\'; form-action \'self\'; base-uri \'none\'; frame-ancestors \'none\'');
                if (request.method === 'GET') return sendLogin(request, response);
                if (request.method !== 'POST') return response.sendStatus(405);
                if (!validCsrf(request)) return sendLogin(request, response, 403, '登录页面已过期，请重新提交。');
                const { username, password } = request.body ?? {};
                if (typeof username !== 'string' || typeof password !== 'string' || username.length > 256 || password.length > 4096) {
                    return sendLogin(request, response, 400, '请输入有效的用户名和密码。');
                }
                if (!await authenticate(username, password, request)) return sendLogin(request, response, 401, '用户名或密码不正确。');
                const version = await credentialVersion(username);
                if (!version) return sendLogin(request, response, 401, '用户名或密码不正确。');
                if (sessions.size >= 1000) return response.status(429).send('登录会话过多，请稍后重试。');
                sessions.delete(id);
                const newId = crypto.randomBytes(32).toString('hex');
                sessions.set(newId, { username, version, seen: now() });
                response.cookie(COOKIE, newId, { ...cookieOptions(request), maxAge: idleMs });
                response.clearCookie(CSRF_COOKIE, cookieOptions(request));
                return response.redirect(303, localRedirect(request.body.next));
            }

            const session = sessions.get(id);
            if (session && equal(session.version, await credentialVersion(session.username))) {
                if (request.path === '/access/session' || request.path === '/access/logout') {
                    response.set('Cache-Control', 'no-store');
                    if (request.method !== 'POST' || !sameOrigin(request) || request.get('x-access-presence') !== '1') return response.sendStatus(403);
                    if (request.path === '/access/logout') {
                        sessions.delete(id);
                        response.clearCookie(COOKIE, cookieOptions(request));
                        return response.sendStatus(204);
                    }
                    session.seen = now();
                    response.cookie(COOKIE, id, { ...cookieOptions(request), maxAge: idleMs });
                    return response.json({ enabled: true, disconnectedTimeoutSeconds: idleMs / 1000, heartbeatSeconds: Math.max(0.25, Math.min(30, idleMs / 4000)) });
                }
                session.seen = now();
                response.cookie(COOKIE, id, { ...cookieOptions(request), maxAge: idleMs });
                return next();
            }
            sessions.delete(id);
            response.set('Cache-Control', 'no-store');
            response.clearCookie(COOKIE, cookieOptions(request));
            if (request.method === 'GET' && !request.path.startsWith('/api/') && request.get('accept')?.includes('text/html')) {
                return response.redirect(303, `${LOGIN}?next=${encodeURIComponent(localRedirect(request.originalUrl))}`);
            }
            // No WWW-Authenticate header: browsers must never show the native auth dialog.
            return response.status(401).json({ error: 'Login required', loginUrl: LOGIN });
        } catch (error) {
            if (typeof error?.msBeforeNext === 'number') {
                response.set('Retry-After', String(Math.ceil(error.msBeforeNext / 1000)));
                return response.status(429).type('html').send('尝试次数过多，请稍后再登录。');
            }
            console.error('Access login unavailable:', error?.name ?? 'Unknown error');
            return response.sendStatus(500);
        }
    };
}
