import test from 'node:test';
import assert from 'node:assert/strict';
import { getStartupQuickReplyPresets, withStartupQuickReplyPresets } from '../../public/scripts/startup-data.js';

test('startup quick replies reuse an isolated snapshot, including an empty preset list', async () => {
    const presets = [{ version: 1, quickReplySlots: [{ mes: 'keep' }] }];
    assert.equal(getStartupQuickReplyPresets(), undefined);
    await withStartupQuickReplyPresets(presets, async () => {
        const copy = getStartupQuickReplyPresets();
        copy[0].version = 2;
        copy[0].quickReplySlots[0].mes = 'migrated';
        assert.equal(getStartupQuickReplyPresets()[0].version, 1);
        assert.equal(presets[0].quickReplySlots[0].mes, 'keep');
        await withStartupQuickReplyPresets([], async () => assert.deepEqual(getStartupQuickReplyPresets(), []));
        assert.equal(getStartupQuickReplyPresets().length, 1);
    });
    assert.equal(getStartupQuickReplyPresets(), undefined);
});

test('startup snapshots are released after errors and never reused by later activation', async () => {
    await assert.rejects(withStartupQuickReplyPresets([], async () => { throw new Error('activation failed'); }), /activation failed/);
    assert.equal(getStartupQuickReplyPresets(), undefined);
    await withStartupQuickReplyPresets([{ version: 2 }], async () => assert.equal(getStartupQuickReplyPresets()[0].version, 2));
    assert.equal(getStartupQuickReplyPresets(), undefined);
});

