import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setConfigFilePath } from '../../src/util.js';

test('native shared credentials reject missing/empty settings and invalidate versions on password changes', async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'st-credentials-'));
    const config = path.join(root, 'config.yaml');
    await fs.writeFile(config, '{}');
    setConfigFilePath(config);
    const userKey = 'SILLYTAVERN_BASICAUTHUSER_USERNAME';
    const passwordKey = 'SILLYTAVERN_BASICAUTHUSER_PASSWORD';
    t.after(async () => { delete process.env[userKey]; delete process.env[passwordKey]; await fs.rm(root, { recursive: true, force: true }); });
    const { verifyBasicCredentials, basicCredentialVersion } = await import('../../src/middleware/basicAuth.js');
    const request = { socket: { remoteAddress: '127.0.0.1' }, headers: {} };
    assert.equal(await verifyBasicCredentials('', '', request), false);
    process.env[userKey] = 'fixture-user';
    process.env[passwordKey] = 'fixture-password';
    assert.equal(await verifyBasicCredentials('fixture-user', 'fixture-password', request), true);
    const original = await basicCredentialVersion('fixture-user');
    process.env[passwordKey] = 'changed-fixture-password';
    assert.notEqual(await basicCredentialVersion('fixture-user'), original);
    assert.equal(await verifyBasicCredentials('fixture-user', 'fixture-password', request), false);
    process.env[passwordKey] = '';
    assert.equal(await verifyBasicCredentials('fixture-user', '', request), false);
});
