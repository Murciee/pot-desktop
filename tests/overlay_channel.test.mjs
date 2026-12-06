import test from 'node:test';
import assert from 'node:assert/strict';

import {
    applyPendingStateOverrides,
    computePickerWindowLayout,
    filterEnabledChannels,
    pickNextChannel,
    raceWithAbort,
    resolveChannelDisplayName,
    resolveChannelSwitchAction,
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

test('resolveChannelDisplayName resolves recognize services with instanceName, plugin display, and localized titles', () => {
    const t = (key) => {
        const table = {
            'services.recognize.system.title': '系统 OCR',
            'services.recognize.tesseract.title': 'Tesseract OCR',
            'services.recognize.openai_ocr.title': 'OpenAI 兼容',
        };
        return table[key] ?? key;
    };

    assert.equal(
        resolveChannelDisplayName('openai_ocr@z1r71e93ek', { instanceName: 'wb' }, { t, serviceType: 'recognize' }),
        'wb'
    );
    assert.equal(
        resolveChannelDisplayName(
            'plugin.com.pot-app.openai_recognize@4pv7ablrpqa',
            { instanceName: 'cpa' },
            { t, serviceType: 'recognize', pluginDisplay: 'OpenAI Recognize' }
        ),
        'cpa'
    );
    assert.equal(
        resolveChannelDisplayName(
            'plugin.com.pot-app.qwen-ocr@7plji3rbmqm',
            {},
            { t, serviceType: 'recognize', pluginDisplay: 'Qwen OCR' }
        ),
        'Qwen OCR'
    );
    assert.equal(resolveChannelDisplayName('system', {}, { t, serviceType: 'recognize' }), '系统 OCR');
    assert.equal(resolveChannelDisplayName('tesseract', {}, { t, serviceType: 'recognize' }), 'Tesseract OCR');

    const ocrList = [
        'openai_ocr@z1r71e93ek',
        'baidu_accurate_ocr@4y7lq7oadzn',
        'plugin.com.pot-app.openai_recognize@4pv7ablrpqa',
        'system',
    ];
    assert.equal(pickNextChannel(ocrList, 'openai_ocr@z1r71e93ek'), 'baidu_accurate_ocr@4y7lq7oadzn');
    assert.equal(pickNextChannel(ocrList, 'system'), 'openai_ocr@z1r71e93ek');
});

test('computePickerWindowLayout expands tiny selections and handles top/bottom toolbar placement', () => {
    // Small top-toolbar selection needs both width and height expansion.
    const smallTop = computePickerWindowLayout({
        itemCount: 7,
        windowWidth: 120,
        windowHeight: 72,
        contentTop: 32,
        contentHeight: 40,
        toolbarAtBottom: false,
        toolbarHeight: 32,
        maxMonitorWidth: 1200,
        maxMonitorHeight: 800,
    });
    assert.equal(smallTop.needsResize, true);
    assert.equal(smallTop.openBelowBottomToolbar, false);
    assert.ok(smallTop.targetWidth >= 204);
    assert.ok(smallTop.targetHeight >= 246);
    assert.equal(smallTop.maxMenuHeight, 204);

    // Tall bottom-toolbar selection fits above the toolbar without height expansion.
    const tallBottom = computePickerWindowLayout({
        itemCount: 3,
        windowWidth: 320,
        windowHeight: 280,
        contentTop: 0,
        contentHeight: 248,
        toolbarAtBottom: true,
        toolbarHeight: 32,
        maxMonitorWidth: 1200,
        maxMonitorHeight: 800,
    });
    assert.equal(tallBottom.needsResize, false);
    assert.equal(tallBottom.openBelowBottomToolbar, false);

    // Short bottom-toolbar selection opens below the bottom toolbar and expands downward.
    const shortBottom = computePickerWindowLayout({
        itemCount: 5,
        windowWidth: 260,
        windowHeight: 80,
        contentTop: 0,
        contentHeight: 48,
        toolbarAtBottom: true,
        toolbarHeight: 32,
        maxMonitorWidth: 1200,
        maxMonitorHeight: 800,
    });
    assert.equal(shortBottom.needsResize, true);
    assert.equal(shortBottom.openBelowBottomToolbar, true);
    assert.ok(shortBottom.targetHeight >= 80 + 170);
});

test('raceWithAbort aborts stuck requests immediately and ignores late rejections', async () => {
    const controller = new AbortController();
    let rejectLate;
    const stuckPromise = new Promise((_, reject) => {
        rejectLate = reject;
    });

    const raced = raceWithAbort(stuckPromise, controller.signal, 'OCR request aborted');
    controller.abort();

    await assert.rejects(raced, (err) => err?.name === 'AbortError' && err?.message === 'OCR request aborted');

    // Late failure after abort must not trigger an unhandled rejection.
    rejectLate(new Error('late network timeout'));
    await new Promise((resolve) => setTimeout(resolve, 10));

    // Already-aborted signal must reject immediately without running the factory.
    let called = false;
    await assert.rejects(
        raceWithAbort(() => {
            called = true;
            return Promise.resolve('ok');
        }, controller.signal),
        (err) => err?.name === 'AbortError'
    );
    assert.equal(called, false);

    // Non-aborted promise resolves normally.
    const liveController = new AbortController();
    assert.equal(await raceWithAbort(Promise.resolve('hello'), liveController.signal), 'hello');
});

test('applyPendingStateOverrides preserves in-flight OCR and channel switches over stale state', () => {
    const stale = { ocrService: 'paddleocr_aistudio', service: 'openai@1', model: 'gpt-4o-mini', width: 200 };
    assert.equal(applyPendingStateOverrides(stale, {}), stale);

    const merged = applyPendingStateOverrides(stale, {
        ocrService: { value: 'system', token: 2 },
        translate: { service: 'deepl', model: '', token: 3 },
    });
    assert.deepEqual(merged, {
        ocrService: 'system',
        service: 'deepl',
        model: '',
        width: 200,
    });
    // Original object stays immutable.
    assert.equal(stale.ocrService, 'paddleocr_aistudio');
    assert.equal(stale.service, 'openai@1');
});

test('resolveChannelSwitchAction handles switching during OCR, active translation, partial failure, and empty errors', () => {
    // Switching translate channel while OCR is running defers to OCR completion.
    assert.deepEqual(
        resolveChannelSwitchAction({
            phase: 'recognizing',
            blockCount: 0,
            startedDuringOcr: true,
            nextService: 'deepl',
        }),
        { action: 'defer_to_ocr', forceAll: false }
    );

    // If OCR finished during config save and already started translating with the new channel, do not restart.
    assert.deepEqual(
        resolveChannelSwitchAction({
            phase: 'translating',
            blockCount: 3,
            startedDuringOcr: true,
            activeTranslateService: 'deepl',
            lastTranslatedService: 'deepl',
            nextService: 'deepl',
        }),
        { action: 'none', forceAll: false }
    );

    // If OCR finished during config save and cache hit already finished with the new channel, do not restart.
    assert.deepEqual(
        resolveChannelSwitchAction({
            phase: 'ready',
            blockCount: 3,
            allTranslated: true,
            startedDuringOcr: true,
            activeTranslateService: '',
            lastTranslatedService: 'deepl',
            nextService: 'deepl',
        }),
        { action: 'none', forceAll: false }
    );

    // If OCR finished with the old channel before override applied, re-translate all blocks with the new channel.
    assert.deepEqual(
        resolveChannelSwitchAction({
            phase: 'translating',
            blockCount: 3,
            startedDuringOcr: true,
            activeTranslateService: 'openai@1',
            lastTranslatedService: 'openai@1',
            nextService: 'deepl',
        }),
        { action: 'retranslate', forceAll: true }
    );

    // Interrupting a stuck translation re-translates all blocks with the new channel.
    assert.deepEqual(
        resolveChannelSwitchAction({
            phase: 'translating',
            blockCount: 4,
            wasTranslating: true,
            activeTranslateService: '',
            nextService: 'deepl',
        }),
        { action: 'retranslate', forceAll: true }
    );

    // Switching after a partial failure only retries failed/untranslated blocks.
    assert.deepEqual(
        resolveChannelSwitchAction({
            phase: 'ready',
            blockCount: 4,
            allTranslated: false,
            wasTranslating: false,
            nextService: 'deepl',
        }),
        { action: 'retranslate', forceAll: false }
    );

    // Switching after all blocks succeeded re-translates all blocks.
    assert.deepEqual(
        resolveChannelSwitchAction({
            phase: 'ready',
            blockCount: 4,
            allTranslated: true,
            wasTranslating: false,
            nextService: 'deepl',
        }),
        { action: 'retranslate', forceAll: true }
    );

    // Switching translate channel when there are no blocks (e.g. ocr_failed) does not clear status.
    assert.deepEqual(
        resolveChannelSwitchAction({
            phase: 'ready',
            blockCount: 0,
            nextService: 'deepl',
        }),
        { action: 'none', forceAll: false }
    );
});
