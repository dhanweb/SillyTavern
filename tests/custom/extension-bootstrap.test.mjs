import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extensionBootstrap } from '../../src/extension-bootstrap.js';

test('bootstrap skips symlinks and oversized HTML, bounds total content, and never batches user files', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-bootstrap-'));
    t.after(() => {
        assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
        assert.ok(path.basename(root).startsWith('st-bootstrap-'));
        fs.rmSync(root, { recursive: true, force: true });
    });
    const builtin = path.join(root, 'builtin');
    const local = path.join(root, 'local');
    fs.mkdirSync(path.join(builtin, 'example', 'html'), { recursive: true });
    fs.mkdirSync(path.join(local, 'user'), { recursive: true });
    fs.writeFileSync(path.join(builtin, 'example', 'manifest.json'), '{"js":"index.js"}');
    fs.writeFileSync(path.join(builtin, 'example', 'html', 'settings.html'), '<div>public</div>');
    fs.writeFileSync(path.join(builtin, 'example', 'too-large.html'), 'x'.repeat(128 * 1024 + 1));
    fs.writeFileSync(path.join(local, 'user', 'manifest.json'), '{"js":"index.js"}');
    fs.writeFileSync(path.join(local, 'user', 'private.html'), 'private');
    fs.symlinkSync(path.join(local, 'user'), path.join(builtin, 'example', 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    const roots = { system: builtin, local, global: local };
    const result = extensionBootstrap([{ type: 'system', name: 'example' }, { type: 'local', name: 'third-party/user' }], roots);
    assert.equal(result.manifests['third-party/user'].js, 'index.js');
    assert.deepEqual(Object.keys(result.templates), ['/scripts/extensions/example/html/settings.html']);
    assert.equal(result.templates['/scripts/extensions/example/html/settings.html'], '<div>public</div>');
    for (let i = 0; i < 8; i++) fs.writeFileSync(path.join(builtin, 'example', `${i}.html`), 'x'.repeat(100 * 1024));
    const bounded = extensionBootstrap([{ type: 'system', name: 'example' }], roots);
    assert.ok(Object.values(bounded.templates).reduce((total, text) => total + Buffer.byteLength(text), 0) <= 512 * 1024);
});
