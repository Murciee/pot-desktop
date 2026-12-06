import { BaseDirectory, readTextFile } from '@tauri-apps/api/fs';
import { invoke } from '@tauri-apps/api';

import * as builtinRecognizeServices from '../services/recognize';
import { recognizeWithBoxes } from '../services/recognize/system';
import {
    getServiceName,
    getServiceSouceType,
    ServiceSourceType,
} from './service_instance';
import { invoke_plugin } from './invoke_plugin';
import { createAbortError, raceWithAbort } from './overlay_channel';
import { store } from './store';

async function loadPluginLanguage(pluginName, language) {
    try {
        const info = JSON.parse(
            await readTextFile(`plugins/recognize/${pluginName}/info.json`, {
                dir: BaseDirectory.AppConfig,
            })
        );
        return info?.language?.[language] ?? info?.language?.auto;
    } catch {
        return undefined;
    }
}

/**
 * Run OCR for the overlay.
 *
 * Engines that expose text boxes keep the original layout; engines that only
 * return plain text produce one block covering the whole selection, so any
 * configured recognizer can be used.
 */
export async function recognizeOverlay(serviceInstanceKey, language, options = {}) {
    const signal = options?.signal;
    const abortMessage = 'OCR request aborted';
    if (signal?.aborted) {
        throw createAbortError(abortMessage);
    }

    const key = serviceInstanceKey || 'system';
    const serviceName = getServiceName(key);
    const sourceType = getServiceSouceType(key);

    if (sourceType !== ServiceSourceType.PLUGIN && serviceName === 'system') {
        return {
            boxes: await raceWithAbort(recognizeWithBoxes(language), signal, abortMessage),
        };
    }

    const base64 = await raceWithAbort(invoke('get_overlay_base64'), signal, abortMessage);
    if (!base64) {
        throw new Error('Screenshot image not found');
    }
    const config = (await raceWithAbort(store.get(key), signal, abortMessage)) ?? {};

    let text = '';
    if (sourceType === ServiceSourceType.PLUGIN) {
        const languageCode = await raceWithAbort(
            loadPluginLanguage(serviceName, language),
            signal,
            abortMessage
        );
        const [func, utils] = await raceWithAbort(
            invoke_plugin('recognize', serviceName),
            signal,
            abortMessage
        );
        text = await raceWithAbort(
            func(base64, languageCode, { config, utils, signal }),
            signal,
            abortMessage
        );
    } else {
        const service = builtinRecognizeServices[serviceName];
        if (!service?.recognize) {
            throw new Error(`Recognize service not available: ${serviceName}`);
        }
        text = await raceWithAbort(
            service.recognize(base64, service.Language?.[language], {
                config,
                imageFile: 'pot_overlay_cut.png',
                signal,
            }),
            signal,
            abortMessage
        );
    }

    return { text: String(text ?? '').trim() };
}
