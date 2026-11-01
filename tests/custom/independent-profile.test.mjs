import test from 'node:test';
import assert from 'node:assert/strict';
import { independentSnapshot, migrateConnectionDefaults, profileCommands } from '../../public/scripts/extensions/connection-manager/independent-profile.js';

test('new API profiles snapshot current connection values with their own identity and exclusions', () => {
    const old = { id: 'old', name: 'Original', mode: 'cc', api: 'custom', 'api-url': 'https://first.invalid/v1', model: 'first-model', 'secret-id': 'stored-key-id', preset: 'Old prompt', context: 'Old context', exclude: [] };
    const before = structuredClone(old);
    const created = independentSnapshot(old, 'new', 'Independent');
    assert.equal(created.id, 'new');
    assert.equal(created['api-url'], old['api-url']);
    assert.equal(created['secret-id'], old['secret-id']);
    assert.equal(created.preset, undefined);
    assert.equal(created.context, undefined);
    assert.ok(created.exclude.includes('preset'));
    created['api-url'] = 'https://second.invalid/v1';
    created.model = 'second-model';
    created.exclude.push('model');
    assert.deepEqual(old, before);
});

test('existing settings are unbound once; later user opt-in is retained', () => {
    const settings = { bind_preset_to_connection: true, custom_url: 'https://keep.invalid', custom_model: 'keep-model' };
    migrateConnectionDefaults(settings);
    assert.equal(settings.bind_preset_to_connection, false);
    assert.equal(settings.custom_url, 'https://keep.invalid');
    assert.equal(settings.custom_model, 'keep-model');
    settings.bind_preset_to_connection = true;
    migrateConnectionDefaults(settings);
    assert.equal(settings.bind_preset_to_connection, true);
});

test('switching a connection omits preset changes unless explicitly enabled', () => {
    const commands = ['api', 'preset', 'api', 'api-url', 'model', 'secret-id'];
    assert.deepEqual(profileCommands(commands, false), ['api', 'api', 'api-url', 'model', 'secret-id']);
    assert.deepEqual(profileCommands(commands, true), commands);
    assert.equal(commands[1], 'preset');
});
