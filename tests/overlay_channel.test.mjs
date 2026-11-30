import test from 'node:test';
import assert from 'node:assert/strict';

import {
    filterEnabledChannels,
    pickNextChannel,
    resolveChannelDisplayName,
} from '../src/utils/overlay_channel.js';

test('resolveChannelDisplayName prefers custom instanceName over raw service prefix', () => {
    const t = (key) => {
        const table = {
            'services.translate.openai.title': 'OpenAI',
            'services.translate.deepl.title': 'DeepL',
        };
        return table[key] ?? key;
    };

    assert.equal(
        resolveChannelDisplayName('openai@qnlsxr3l6rn', { instanceName: 'wb' }, { t }),
        'wb'
    );
    assert.equal(
        resolveChannelDisplayName('openai@dwj2ly2pmig', { instanceName: 'grok' }, { t }),
        'grok'
    );
    assert.equal(resolveChannelDisplayName('deepl', {}, { t }), 'DeepL');
    assert.equal(
        resolveChannelDisplayName('plugin.com.example.custom@1', {}, { t, pluginDisplay: 'Custom Plugin' }),
        'Custom Plugin'
    );
    assert.equal(resolveChannelDisplayName('unknown_svc@xyz', {}, { t }), 'unknown_svc');
});

test('filterEnabledChannels keeps enabled or default-on entries and excludes disabled ones', () => {
    const list = [
        'openai@qnlsxr3l6rn',
        'openai@dwj2ly2pmig',
        'openai@wbm74gz2d7',
        'geminipro@5ew0m27klph',
        'deepl',
        'openai@dwj2ly2pmig',
    ];
    const configByKey = {
        'openai@qnlsxr3l6rn': { instanceName: 'wb' }, // enable omitted -> true
        'openai@dwj2ly2pmig': { instanceName: 'grok', enable: true },
        'openai@wbm74gz2d7': { instanceName: '火山', enable: false },
        'geminipro@5ew0m27klph': { instanceName: 'Gemini', enable: false },
        deepl: { enable: false },
    };

    assert.deepEqual(filterEnabledChannels(list, configByKey), [
        'openai@qnlsxr3l6rn',
        'openai@dwj2ly2pmig',
    ]);
});

test('pickNextChannel cycles across enabled channels and handles disabled/single current channel', () => {
    const enabled = ['openai@qnlsxr3l6rn', 'openai@dwj2ly2pmig'];
    assert.equal(pickNextChannel(enabled, 'openai@qnlsxr3l6rn'), 'openai@dwj2ly2pmig');
    assert.equal(pickNextChannel(enabled, 'openai@dwj2ly2pmig'), 'openai@qnlsxr3l6rn');
    assert.equal(pickNextChannel(enabled, 'openai@removed'), 'openai@qnlsxr3l6rn');

    assert.equal(pickNextChannel(['openai@qnlsxr3l6rn'], 'openai@qnlsxr3l6rn'), null);
    assert.equal(pickNextChannel(['openai@dwj2ly2pmig'], 'openai@qnlsxr3l6rn'), 'openai@dwj2ly2pmig');
    assert.equal(pickNextChannel([], 'openai@qnlsxr3l6rn'), null);
});
