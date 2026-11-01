/**
 * When applied, this middleware will ensure the request contains the required header for basic authentication and only
 * allow access to the endpoint after successful authentication.
 */
import { Buffer } from 'node:buffer';
import path from 'node:path';
import crypto from 'node:crypto';
import storage from 'node-persist';
import { RateLimiterMemory, RateLimiterRes } from 'rate-limiter-flexible';
import { getAllUserHandles, toKey, getPasswordHash } from '../users.js';
import { getConfigValue, safeReadFileSync } from '../util.js';
import { getIpAddress, retryAfter } from '../express-common.js';

const PER_USER_BASIC_AUTH = !!getConfigValue('perUserBasicAuth', false, 'boolean');
const ENABLE_ACCOUNTS = !!getConfigValue('enableUserAccounts', false, 'boolean');
const PREFER_REAL_IP_HEADER = !!getConfigValue('rateLimiting.preferRealIpHeader', false, 'boolean');
const BASIC_AUTH_ATTEMPTS = getConfigValue('rateLimiting.basicAuthMaxAttempts', 5, 'number');

const basicAuthLimiter = new RateLimiterMemory({
    points: BASIC_AUTH_ATTEMPTS > 0 ? BASIC_AUTH_ATTEMPTS : Number.MAX_SAFE_INTEGER,
    duration: 60,
});

/** Shared by the legacy HTTP header and the HTML login form. */
export async function verifyBasicCredentials(username, password, request) {
    const ip = getIpAddress(request, PREFER_REAL_IP_HEADER);
    const rateLimit = await basicAuthLimiter.get(ip);
    if (rateLimit !== null && rateLimit.consumedPoints > basicAuthLimiter.points) throw rateLimit;
    const usePerUserAuth = PER_USER_BASIC_AUTH && ENABLE_ACCOUNTS;
    let valid = false;
    if (usePerUserAuth) {
        if ((await getAllUserHandles()).includes(username)) {
            const user = await storage.getItem(toKey(username));
            valid = !!(user?.enabled && user.password && user.password === getPasswordHash(password, user.salt));
        }
    } else {
        const digest = value => crypto.createHash('sha256').update(String(value ?? '')).digest();
        const expectedUsername = getConfigValue('basicAuthUser.username');
        const expectedPassword = getConfigValue('basicAuthUser.password');
        valid = typeof expectedUsername === 'string' && expectedUsername.length > 0
            && typeof expectedPassword === 'string' && expectedPassword.length > 0
            && crypto.timingSafeEqual(digest(username), digest(expectedUsername))
            && crypto.timingSafeEqual(digest(password), digest(expectedPassword));
    }
    if (valid) await basicAuthLimiter.delete(ip);
    else await basicAuthLimiter.consume(ip);
    return valid;
}

/** Invalidate existing form sessions when credentials change or an account is disabled. */
export async function basicCredentialVersion(username) {
    let credential;
    if (PER_USER_BASIC_AUTH && ENABLE_ACCOUNTS) {
        const user = await storage.getItem(toKey(username));
        if (!user?.enabled || !user.password) return null;
        credential = [username, user.password, user.salt];
    } else {
        if (username !== getConfigValue('basicAuthUser.username')) return null;
        credential = [username, getConfigValue('basicAuthUser.password')];
    }
    return crypto.createHash('sha256').update(JSON.stringify(credential)).digest('hex');
}

const basicAuthMiddleware = async function (request, response, callback) {
    const unauthorizedResponse = (res) => {
        const unauthorizedWebpage = safeReadFileSync(path.join(globalThis.DATA_ROOT, '_errors', 'unauthorized.html')) ?? '';
        res.set('WWW-Authenticate', 'Basic realm="SillyTavern", charset="UTF-8"');
        return res.status(401).send(unauthorizedWebpage);
    };

    try {
        const authHeader = request.headers.authorization;

        if (!authHeader) {
            return unauthorizedResponse(response);
        }

        const [scheme, credentials] = authHeader.split(' ');

        if (scheme !== 'Basic' || !credentials) {
            return unauthorizedResponse(response);
        }

        const [username, ...passwordParts] = Buffer.from(credentials, 'base64')
            .toString('utf8')
            .split(':');
        const password = passwordParts.join(':');

        if (await verifyBasicCredentials(username, password, request)) {
            return callback();
        }
        return unauthorizedResponse(response);
    } catch (error) {
        if (error instanceof RateLimiterRes) {
            console.error('Basic auth failed: Rate limited from', getIpAddress(request, PREFER_REAL_IP_HEADER), request.method, request.originalUrl);
            return retryAfter(response, error).sendStatus(429);
        }
        console.error('Basic auth error:', error);
        return response.sendStatus(500);
    }
};

export default basicAuthMiddleware;
