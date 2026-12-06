export function getChannelServiceName(instanceKey) {
    return typeof instanceKey === 'string' ? instanceKey.split('@')[0] : '';
}

export function isChannelEnabled(config) {
    if (!config || typeof config !== 'object') {
        return true;
    }
    return config.enable ?? true;
}

/**
 * Resolve a user-facing channel name for an overlay translate or OCR instance key.
 * Priority:
 *   1. Custom `instanceName` configured by the user (e.g. "wb", "grok", "cpa")
 *   2. Plugin display name (when provided for `plugin.*` services)
 *   3. Localized builtin service title via `t('services.<serviceType>.<name>.title')`
 *   4. Raw service name prefix (before `@`)
 */
export function resolveChannelDisplayName(instanceKey, config, options = {}) {
    if (typeof instanceKey !== 'string' || instanceKey.trim() === '') {
        return '';
    }
    const customName = typeof config?.instanceName === 'string' ? config.instanceName.trim() : '';
    if (customName !== '') {
        return customName;
    }
    const serviceName = getChannelServiceName(instanceKey);
    const pluginDisplay = typeof options.pluginDisplay === 'string' ? options.pluginDisplay.trim() : '';
    if (pluginDisplay !== '') {
        return pluginDisplay;
    }
    const serviceType = options.serviceType === 'recognize' ? 'recognize' : 'translate';
    if (typeof options.t === 'function' && serviceName && !serviceName.startsWith('plugin')) {
        const key = `services.${serviceType}.${serviceName}.title`;
        const localized = options.t(key);
        if (typeof localized === 'string' && localized.trim() !== '' && localized !== key) {
            return localized.trim();
        }
    }
    return serviceName || instanceKey;
}

export function filterEnabledChannels(serviceList, configByKey = {}) {
    if (!Array.isArray(serviceList)) {
        return [];
    }
    const seen = new Set();
    const enabled = [];
    for (const rawKey of serviceList) {
        if (typeof rawKey !== 'string' || rawKey.trim() === '' || seen.has(rawKey)) {
            continue;
        }
        seen.add(rawKey);
        if (isChannelEnabled(configByKey[rawKey])) {
            enabled.push(rawKey);
        }
    }
    return enabled;
}

export function pickNextChannel(enabledList, currentService) {
    if (!Array.isArray(enabledList) || enabledList.length === 0) {
        return null;
    }
    const index = enabledList.indexOf(currentService);
    for (let step = 1; step <= enabledList.length; step += 1) {
        const candidate = enabledList[(Math.max(index, -1) + step) % enabledList.length];
        if (candidate && candidate !== currentService) {
            return candidate;
        }
    }
    return null;
}

/**
 * Compute temporary window dimensions and dropdown placement so the overlay
 * service selector remains visible even on very small selections.
 */
export function computePickerWindowLayout({
    itemCount,
    windowWidth,
    windowHeight,
    contentTop = 0,
    contentHeight = 0,
    toolbarAtBottom = false,
    toolbarHeight = 32,
    maxMonitorWidth = Infinity,
    maxMonitorHeight = Infinity,
}) {
    const count = Math.max(1, Number(itemCount) || 1);
    const minMenuWidth = 196;
    const menuHeight = Math.min(204, count * 28 + 30);
    const curW = Math.max(1, Number(windowWidth) || 1);
    const curH = Math.max(1, Number(windowHeight) || 1);

    const desiredW = Math.max(curW, minMenuWidth + 8);
    const targetWidth = Number.isFinite(maxMonitorWidth)
        ? Math.max(curW, Math.min(desiredW, maxMonitorWidth))
        : desiredW;

    let openBelowBottomToolbar = false;
    let desiredH = curH;
    if (!toolbarAtBottom) {
        desiredH = Math.max(curH, toolbarHeight + menuHeight + 10);
    } else if (contentHeight >= menuHeight + 8) {
        openBelowBottomToolbar = false;
        desiredH = curH;
    } else {
        openBelowBottomToolbar = true;
        desiredH = Math.max(curH, contentTop + contentHeight + toolbarHeight + menuHeight + 10);
    }

    const targetHeight = Number.isFinite(maxMonitorHeight)
        ? Math.max(curH, Math.min(desiredH, maxMonitorHeight))
        : desiredH;

    const availableMenuHeight = !toolbarAtBottom
        ? Math.max(60, targetHeight - toolbarHeight - 10)
        : openBelowBottomToolbar
          ? Math.max(60, targetHeight - (contentTop + contentHeight + toolbarHeight) - 10)
          : Math.max(60, contentHeight - 8);

    return {
        needsResize: targetWidth > curW + 1 || targetHeight > curH + 1,
        targetWidth: Math.ceil(targetWidth),
        targetHeight: Math.ceil(targetHeight),
        openBelowBottomToolbar,
        maxMenuHeight: Math.min(menuHeight, Math.floor(availableMenuHeight)),
    };
}

export function createAbortError(message = 'Request aborted') {
    const error = new Error(message);
    error.name = 'AbortError';
    return error;
}

export async function raceWithAbort(promiseOrFn, signal, message = 'Request aborted') {
    if (signal?.aborted) {
        throw createAbortError(message);
    }
    const taskPromise = Promise.resolve().then(() =>
        typeof promiseOrFn === 'function' ? promiseOrFn() : promiseOrFn
    );
    if (!signal) {
        return taskPromise;
    }
    let onAbort;
    const abortPromise = new Promise((_, reject) => {
        onAbort = () => reject(createAbortError(message));
        if (signal.aborted) {
            onAbort();
        } else {
            signal.addEventListener('abort', onAbort, { once: true });
        }
    });
    // Avoid unhandled rejections if an aborted background request later fails.
    taskPromise.catch(() => {});
    try {
        return await Promise.race([taskPromise, abortPromise]);
    } finally {
        if (onAbort) {
            signal.removeEventListener('abort', onAbort);
        }
    }
}

export function applyPendingStateOverrides(state, overrides) {
    if (!state || typeof state !== 'object' || !overrides || typeof overrides !== 'object') {
        return state;
    }
    let next = state;
    if (overrides.ocrService && typeof overrides.ocrService.value === 'string') {
        next = { ...next, ocrService: overrides.ocrService.value };
    }
    if (overrides.translate && typeof overrides.translate.service === 'string') {
        next = {
            ...next,
            service: overrides.translate.service,
            model: overrides.translate.model ?? '',
        };
    }
    return next;
}

export function resolveChannelSwitchAction({
    phase,
    blockCount = 0,
    allTranslated = false,
    startedDuringOcr = false,
    wasTranslating = false,
    activeTranslateService = '',
    lastTranslatedService = '',
    nextService = '',
}) {
    const hasBlocks = Number(blockCount) > 0;
    if (phase === 'recognizing' && !hasBlocks) {
        return { action: 'defer_to_ocr', forceAll: false };
    }
    if (!hasBlocks) {
        return { action: 'none', forceAll: false };
    }
    if (
        nextService &&
        ((phase === 'translating' && activeTranslateService === nextService) ||
            (startedDuringOcr && lastTranslatedService === nextService))
    ) {
        return { action: 'none', forceAll: false };
    }
    return {
        action: 'retranslate',
        forceAll: Boolean(allTranslated || wasTranslating || startedDuringOcr),
    };
}
