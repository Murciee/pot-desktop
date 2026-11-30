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
 * Resolve a user-facing channel name for an overlay translate instance key.
 * Priority:
 *   1. Custom `instanceName` configured by the user (e.g. "wb", "grok")
 *   2. Plugin display name (when provided for `plugin.*` services)
 *   3. Localized builtin service title via `t('services.translate.<name>.title')`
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
    if (typeof options.t === 'function' && serviceName && !serviceName.startsWith('plugin')) {
        const key = `services.translate.${serviceName}.title`;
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
