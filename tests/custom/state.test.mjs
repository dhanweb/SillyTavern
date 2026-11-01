import test from 'node:test';
import assert from 'node:assert/strict';
import { snapshot, restoreBaseline } from '../../public/scripts/generation-recovery/shared-state.js';

const chat = () => [{ name: 'Guide', mes: 'Hello', is_user: false, extra: {} }, { name: 'You', mes: 'Test', is_user: true, extra: {} }];
test('legacy recovery message markers remain recoverable after the feature rename', async () => {
    const original = chat();
    const base = await snapshot(original);
    const partial = [...chat(), { mes: 'partial', extra: { safari_resume_job: 'legacy-job' } }];
    assert.equal(await restoreBaseline(partial, { base, type: 'normal' }, 'legacy-job'), 'restored');
    partial.push({ mes: 'complete', extra: { safari_resume_done: 'legacy-job' } });
    assert.equal(await restoreBaseline(partial, { base, type: 'normal' }, 'legacy-job'), 'saved');
});
test('fresh reload accepts an identical chat and restores only this job placeholder', async () => {
    const base = await snapshot(chat());
    const saved = [...chat(), { mes: 'half', extra: { generation_recovery_job: 'job' } }];
    assert.equal(await restoreBaseline(saved, { base, type: 'normal' }, 'job'), 'restored');
    assert.deepEqual(saved, chat());
    assert.equal(await restoreBaseline(saved, { base, type: 'normal' }, 'job'), 'unchanged');
});
test('editing an old turn, or receiving another reply, never overwrites chat', async () => {
    const base = await snapshot(chat());
    const edited = chat(); edited[0].mes = 'Edited';
    const before = structuredClone(edited);
    assert.equal(await restoreBaseline(edited, { base, type: 'normal' }, 'job'), 'conflict');
    assert.deepEqual(edited, before);
    const newer = [...chat(), { mes: 'New answer', extra: {} }];
    assert.equal(await restoreBaseline(newer, { base, type: 'normal' }, 'job'), 'conflict');
});
test('swipe and continuation recovery preserve the original last message and swipes', async () => {
    for (const type of ['swipe', 'continue']) {
        const original = chat(); original[1] = { name: 'Guide', mes: 'Old', is_user: false, swipe_id: 0, swipes: ['Old'], extra: { keep: 1 } };
        const base = await snapshot(original);
        const saved = structuredClone(original);
        saved[1].mes = 'Partial'; saved[1].extra.generation_recovery_job = 'job';
        assert.equal(await restoreBaseline(saved, { base, type }, 'job'), 'restored');
        assert.deepEqual(saved, original);
        saved[1].extra.generation_recovery_done = 'job';
        assert.equal(await restoreBaseline(saved, { base, type }, 'job'), 'saved');
    }
});
