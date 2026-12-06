import { appWindow } from '@tauri-apps/api/window';
import { emit } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api';
import { writeText } from '@tauri-apps/api/clipboard';
import { info, error as logError } from 'tauri-plugin-log-api';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
    applyPendingStateOverrides,
    pickNextChannel,
    raceWithAbort,
    resolveChannelDisplayName,
    resolveChannelSwitchAction,
} from '../../utils/overlay_channel';
import {
    formatBatchPrompt,
    isBatchFriendlyService,
    mergeLineBoxes,
    normalizeBlocks,
    parseBatchTranslation,
    shouldSkipTranslation,
} from '../../utils/overlay_layout';
import { recognizeOverlay } from '../../utils/overlay_ocr';
import { getServiceName } from '../../utils/service_instance';
import { setConfigValue, setConfigValues } from '../../utils/store';
import {
    seedTranslateCache,
    translateWithService,
} from '../../utils/translate_text';

const TRANSLATION_TIMEOUT_MS = 30_000;
const BATCH_MAX_BLOCKS = 8;
const BATCH_MAX_CHARS = 1500;
const COPY_NOTICE_MS = 1500;

export function cleanErrorMessage(value, maxLength = 400) {
    let text = String(value ?? '');
    if (/<html|<title/i.test(text)) {
        const title = text.match(/<title[^>]*>(.*?)<\/title>/i)?.[1];
        text = title || text.replace(/<[^>]+>/g, ' ');
    }
    return text
        .replace(/<[^>]+>/g, ' ')
        .replace(/[^\S\r\n]+/g, ' ')
        .replace(/\s*\r?\n\s*/g, '\n')
        .trim()
        .slice(0, maxLength);
}

function buildDiagnostic(tr, service, result) {
    return [
        `${tr('overlay.channel')}: ${service || '-'}`,
        result.lastError ? `${tr('overlay.error_detail')}: ${result.lastError}` : '',
        ...result.errors.slice(0, 8).map((item) => `- ${String(item.text || '').slice(0, 80)}: ${item.message}`),
        tr('overlay.troubleshooting'),
    ]
        .filter(Boolean)
        .join('\n');
}

function chunkTargetsForBatch(targets) {
    const chunks = [];
    let current = [];
    let chars = 0;

    for (const block of targets) {
        const len = String(block.text ?? '').length;
        if (current.length > 0 && (current.length >= BATCH_MAX_BLOCKS || chars + len > BATCH_MAX_CHARS)) {
            chunks.push(current);
            current = [];
            chars = 0;
        }
        current.push(block);
        chars += len;
    }
    if (current.length > 0) {
        chunks.push(current);
    }
    return chunks;
}

export function useOverlaySession({
    t,
    translateServiceList,
    recognizeServiceList,
    enabledChannels,
    channelNames,
    ocrServices,
    ocrServiceNames,
    loadChannelSnapshot,
    overlayConcurrency,
    setLocked,
}) {
    const [state, setState] = useState(null);
    const [blocks, setBlocks] = useState([]);
    const [phase, setPhase] = useState('idle');
    const [refreshing, setRefreshing] = useState(false);
    const [status, setStatus] = useState(null);
    const [copyNotice, setCopyNotice] = useState('');

    const disposedRef = useRef(false);
    const runIdRef = useRef(0);
    const abortControllerRef = useRef(null);
    const busyRef = useRef(false);
    const capturingRef = useRef(false);
    const phaseRef = useRef('idle');
    const activeTranslateServiceRef = useRef('');
    const lastTranslatedServiceRef = useRef('');
    const ocrSwitchTokenRef = useRef(0);
    const channelSwitchTokenRef = useRef(0);
    const pendingStateOverridesRef = useRef({});
    const tRef = useRef(t);
    const concurrencyRef = useRef(overlayConcurrency);
    const channelNamesRef = useRef(channelNames || {});
    const ocrServiceNamesRef = useRef(ocrServiceNames || {});
    const blocksRef = useRef([]);
    const stateRef = useRef(null);
    const statusRef = useRef(null);
    const copyNoticeTimerRef = useRef(null);

    tRef.current = t;
    concurrencyRef.current = overlayConcurrency;
    channelNamesRef.current = channelNames || {};
    ocrServiceNamesRef.current = ocrServiceNames || {};
    blocksRef.current = blocks;
    stateRef.current = state;
    statusRef.current = status;

    const updatePhase = useCallback((nextPhase) => {
        phaseRef.current = nextPhase;
        setPhase(nextPhase);
    }, []);

    const abortActiveRun = useCallback(() => {
        runIdRef.current += 1;
        abortControllerRef.current?.abort();
        abortControllerRef.current = null;
        busyRef.current = false;
        activeTranslateServiceRef.current = '';
    }, []);

    useEffect(() => {
        return () => {
            disposedRef.current = true;
            runIdRef.current += 1;
            abortControllerRef.current?.abort();
            if (copyNoticeTimerRef.current) {
                clearTimeout(copyNoticeTimerRef.current);
            }
        };
    }, []);

    const showNotice = useCallback((text) => {
        if (!text) {
            return;
        }
        setCopyNotice(text);
        if (copyNoticeTimerRef.current) {
            clearTimeout(copyNoticeTimerRef.current);
        }
        copyNoticeTimerRef.current = setTimeout(() => {
            if (!disposedRef.current) {
                setCopyNotice('');
            }
        }, COPY_NOTICE_MS);
    }, []);

    const safeShow = useCallback(async () => {
        try {
            await appWindow.show();
        } catch (e) {
            logError(`[overlay] show failed: ${e?.toString?.() ?? String(e)}`);
        }
        invoke('set_overlay_busy', { busy: false }).catch((e) => {
            logError(`[overlay] clear busy failed: ${e?.toString?.() ?? String(e)}`);
        });
    }, []);

    const loadLatestOverlayState = useCallback(async () => {
        try {
            const latest = await invoke('refresh_overlay_state');
            const merged = applyPendingStateOverrides(latest, pendingStateOverridesRef.current);
            if (!disposedRef.current) {
                setState(merged);
            }
            stateRef.current = merged;
            return merged;
        } catch (e) {
            logError(`[overlay] refresh state failed: ${e?.toString?.() ?? String(e)}`);
            return stateRef.current;
        }
    }, []);

    const applyTranslationStatus = useCallback(
        (result, total, service) => {
            if (result.failed === 0) {
                setStatus(null);
                return;
            }
            const tr = tRef.current;
            const totalCount = Math.max(total || 0, result.failed);
            const allFailed = totalCount > 0 && result.failed >= totalCount;
            const message = allFailed
                ? tr('overlay.all_failed')
                : tr('overlay.partial_failed', {
                      failed: result.failed,
                      total: totalCount,
                  });
            const channelLabel =
                (service && channelNamesRef.current?.[service]) ||
                resolveChannelDisplayName(service, null, { t: tr }) ||
                service;
            setStatus({
                kind: allFailed ? 'all_failed' : 'partial_failed',
                message,
                detail: buildDiagnostic(tr, channelLabel, result),
            });
            if (allFailed) {
                setLocked(false);
            }
        },
        [setLocked]
    );

    const translateSingleBlock = useCallback(async (block, service, model, targetLang, signal, skipCache) => {
        const tr = tRef.current;
        const value = await translateWithService(service, block.text, 'auto', targetLang, 'auto', model, {
            timeoutMs: TRANSLATION_TIMEOUT_MS,
            timeoutMessage: tr('overlay.request_timeout', {
                seconds: TRANSLATION_TIMEOUT_MS / 1000,
            }),
            signal,
            skipCache,
        });
        if (typeof value !== 'string') {
            throw new Error('Translation service returned a non-text result');
        }
        const translated = value.trim();
        if (translated === '') {
            throw new Error('Translation service returned empty text');
        }
        return translated;
    }, []);

    const translateBlocks = useCallback(
        async (targets, service, model, targetLang, totalBlocks, runId, signal, options = {}) => {
            const tr = tRef.current;
            const skipCache = Boolean(options.skipCache);
            const isStale = () => disposedRef.current || runIdRef.current !== runId || signal.aborted;

            const skippedUpdates = new Map();
            const needTranslate = [];
            for (const block of targets) {
                if (shouldSkipTranslation(block.text, targetLang)) {
                    skippedUpdates.set(block.id, block.text);
                } else {
                    needTranslate.push(block);
                }
            }

            if (targets.length > 0) {
                const targetIds = new Set(targets.map((b) => b.id));
                setBlocks((prev) =>
                    prev.map((item) => {
                        if (!targetIds.has(item.id)) {
                            return item;
                        }
                        if (skippedUpdates.has(item.id)) {
                            return {
                                ...item,
                                translated: skippedUpdates.get(item.id),
                                error: false,
                                errorMessage: undefined,
                            };
                        }
                        return { ...item, translated: '', error: false, errorMessage: undefined };
                    })
                );
            }

            if (needTranslate.length === 0) {
                return { failed: 0, total: totalBlocks, lastError: '', errors: [] };
            }

            let failed = 0;
            let lastError = '';
            const errors = [];
            const concurrency = Math.max(1, Math.min(10, Number(concurrencyRef.current) || 3));
            const serviceName = getServiceName(service);

            const translateIndividually = async (list) => {
                const pending = [...list];
                const workerCount = Math.min(concurrency, pending.length);
                const worker = async () => {
                    while (pending.length > 0) {
                        if (isStale()) {
                            return;
                        }
                        const block = pending.shift();
                        try {
                            const translated = await translateSingleBlock(
                                block,
                                service,
                                model,
                                targetLang,
                                signal,
                                skipCache
                            );
                            if (isStale()) {
                                return;
                            }
                            setBlocks((prev) =>
                                prev.map((item) =>
                                    item.id === block.id
                                        ? { ...item, translated, error: false, errorMessage: undefined }
                                        : item
                                )
                            );
                        } catch (e) {
                            if (isStale() || e?.name === 'AbortError') {
                                return;
                            }
                            failed += 1;
                            const rawError = e?.toString?.() ?? String(e);
                            const errorMessage = /\b429\b/.test(rawError)
                                ? tr('overlay.rate_limited')
                                : cleanErrorMessage(rawError) || tr('overlay.block_failed');
                            lastError = errorMessage;
                            errors.push({ text: block.text, message: errorMessage });
                            logError(`[overlay] translate failed: ${rawError}`);
                            setBlocks((prev) =>
                                prev.map((item) =>
                                    item.id === block.id ? { ...item, error: true, errorMessage } : item
                                )
                            );
                        }
                    }
                };
                await Promise.all(Array.from({ length: workerCount }, worker));
            };

            const canBatch = !skipCache && needTranslate.length >= 2 && isBatchFriendlyService(serviceName);
            if (!canBatch) {
                await translateIndividually(needTranslate);
                return { failed, total: totalBlocks, lastError, errors };
            }

            const chunks = chunkTargetsForBatch(needTranslate);
            const fallbackBlocks = [];
            const chunkQueue = [...chunks];
            const chunkWorkers = Math.min(concurrency, chunkQueue.length);

            const runChunkWorker = async () => {
                while (chunkQueue.length > 0) {
                    if (isStale()) {
                        return;
                    }
                    const chunk = chunkQueue.shift();
                    if (chunk.length === 1) {
                        fallbackBlocks.push(chunk[0]);
                        continue;
                    }
                    try {
                        const prompt = formatBatchPrompt(chunk.map((b) => b.text));
                        const raw = await translateWithService(service, prompt, 'auto', targetLang, 'auto', model, {
                            timeoutMs: TRANSLATION_TIMEOUT_MS,
                            timeoutMessage: tr('overlay.request_timeout', {
                                seconds: TRANSLATION_TIMEOUT_MS / 1000,
                            }),
                            signal,
                            skipCache: true,
                        });
                        if (isStale()) {
                            return;
                        }
                        const parsed = parseBatchTranslation(raw, chunk.length);
                        if (!parsed) {
                            fallbackBlocks.push(...chunk);
                            continue;
                        }
                        const updates = new Map();
                        for (let i = 0; i < chunk.length; i += 1) {
                            updates.set(chunk[i].id, parsed[i]);
                            void seedTranslateCache(service, chunk[i].text, 'auto', targetLang, model, parsed[i]);
                        }
                        setBlocks((prev) =>
                            prev.map((item) =>
                                updates.has(item.id)
                                    ? {
                                          ...item,
                                          translated: updates.get(item.id),
                                          error: false,
                                          errorMessage: undefined,
                                      }
                                    : item
                            )
                        );
                    } catch (e) {
                        if (isStale() || e?.name === 'AbortError') {
                            return;
                        }
                        logError(`[overlay] batch translate fallback: ${e?.toString?.() ?? String(e)}`);
                        fallbackBlocks.push(...chunk);
                    }
                }
            };

            await Promise.all(Array.from({ length: chunkWorkers }, runChunkWorker));
            if (!isStale() && fallbackBlocks.length > 0) {
                await translateIndividually(fallbackBlocks);
            }
            return { failed, total: totalBlocks, lastError, errors };
        },
        [translateSingleBlock]
    );

    const runOverlay = useCallback(
        async (overlayState, options = {}) => {
            if (busyRef.current && !options.interrupt) {
                return;
            }
            busyRef.current = true;
            runIdRef.current += 1;
            const runId = runIdRef.current;
            abortControllerRef.current?.abort();
            const controller = new AbortController();
            abortControllerRef.current = controller;
            activeTranslateServiceRef.current = '';
            lastTranslatedServiceRef.current = '';
            const isStale = () => disposedRef.current || runIdRef.current !== runId || controller.signal.aborted;

            const tr = tRef.current;
            setStatus(null);
            setBlocks([]);
            blocksRef.current = [];
            updatePhase('recognizing');

            try {
                const padLeft = overlayState.paddingLeft ?? Math.round(8 * (overlayState.dpr || 1));
                const padTop = overlayState.paddingTop ?? Math.round(8 * (overlayState.dpr || 1));
                const ocrServiceName = getServiceName(overlayState.ocrService || 'system');
                const analysisPromise =
                    ocrServiceName !== 'system'
                        ? invoke('analyze_overlay_image', {
                              paddingLeft: padLeft,
                              paddingTop: padTop,
                              width: overlayState.width,
                              height: overlayState.height,
                          }).catch((e) => {
                              logError(`[overlay] analyze image failed: ${e?.toString?.() ?? String(e)}`);
                              return null;
                          })
                        : null;

                let boxes;
                let plainText = '';
                let hasBoxes = false;
                try {
                    const recognized = await recognizeOverlay(overlayState.ocrService, overlayState.ocrLang, {
                        signal: controller.signal,
                    });
                    if (isStale()) {
                        return;
                    }
                    hasBoxes = Array.isArray(recognized.boxes);
                    if (hasBoxes) {
                        boxes = recognized.boxes;
                    } else {
                        plainText = String(recognized.text ?? '').trim();
                    }
                } catch (e) {
                    if (isStale() || e?.name === 'AbortError') {
                        return;
                    }
                    const rawDetail = cleanErrorMessage(e?.toString?.() ?? String(e), 1200);
                    const ocrKey = overlayState.ocrService || 'system';
                    const ocrLabel =
                        ocrServiceNamesRef.current?.[ocrKey] ||
                        resolveChannelDisplayName(ocrKey, null, { t: tr, serviceType: 'recognize' }) ||
                        ocrKey;
                    const detail = `${tr('overlay.ocr_service')}: ${ocrLabel}\n${rawDetail}`;
                    logError(`[overlay] OCR failed (${ocrLabel}): ${rawDetail}`);
                    updatePhase('ready');
                    await safeShow();
                    if (isStale()) {
                        return;
                    }
                    setStatus({
                        kind: 'ocr_failed',
                        message: tr('overlay.ocr_failed') ?? '',
                        detail,
                    });
                    setLocked(false);
                    return;
                }

                if (!hasBoxes && !plainText) {
                    if (isStale()) {
                        return;
                    }
                    updatePhase('ready');
                    await safeShow();
                    if (isStale()) {
                        return;
                    }
                    setStatus({ kind: 'no_text', message: tr('overlay.no_text') });
                    setLocked(false);
                    return;
                }

                let trimmed;
                if (!hasBoxes) {
                    let analysis = null;
                    if (analysisPromise) {
                        try {
                            analysis = await raceWithAbort(analysisPromise, controller.signal, 'OCR request aborted');
                        } catch (e) {
                            if (isStale() || e?.name === 'AbortError') {
                                return;
                            }
                            logError(`[overlay] analyze image failed: ${e?.toString?.() ?? String(e)}`);
                        }
                    } else {
                        try {
                            analysis = await raceWithAbort(
                                invoke('analyze_overlay_image', {
                                    paddingLeft: padLeft,
                                    paddingTop: padTop,
                                    width: overlayState.width,
                                    height: overlayState.height,
                                }),
                                controller.signal,
                                'OCR request aborted'
                            );
                        } catch (e) {
                            if (isStale() || e?.name === 'AbortError') {
                                return;
                            }
                            logError(`[overlay] analyze image failed: ${e?.toString?.() ?? String(e)}`);
                        }
                    }
                    if (isStale()) {
                        return;
                    }
                    info(
                        analysis
                            ? `[overlay] OCR returned plain text, image analysis detected ${
                                  analysis.vertical ? 'vertical' : 'horizontal'
                              } ${analysis.lineCount} lines`
                            : '[overlay] OCR returned plain text, using a single block for the selection'
                    );
                    // A plain-text engine cannot place the individual lines, so the
                    // translation must cover the whole selected region (otherwise the
                    // overlay ends up visibly smaller than the box the user drew).
                    // The image analysis is only used to match font size, direction
                    // and colours.
                    trimmed = [
                        {
                            x: 0,
                            y: 0,
                            w: overlayState.width,
                            h: overlayState.height,
                            text: plainText,
                            vertical: Boolean(analysis?.vertical),
                            lineSize: analysis?.lineSize ?? null,
                            lineCount: analysis?.lineCount || 1,
                            bgColor: analysis?.bgColor ?? null,
                            fgColor: analysis?.fgColor ?? null,
                            fontWeight: analysis?.fontWeight || 400,
                        },
                    ];
                } else {
                    info(`[overlay] OCR returned ${boxes.length} line boxes`);
                    const merged = mergeLineBoxes(boxes);
                    info(`[overlay] merged into ${merged.length} text blocks`);
                    if (merged.length === 0) {
                        if (isStale()) {
                            return;
                        }
                        updatePhase('ready');
                        await safeShow();
                        if (isStale()) {
                            return;
                        }
                        setStatus({ kind: 'no_text', message: tr('overlay.no_text') });
                        setLocked(false);
                        return;
                    }
                    trimmed = merged.map((block) => ({
                        ...block,
                        x: block.x - padLeft,
                        y: block.y - padTop,
                    }));
                }

                const normalized = normalizeBlocks(
                    trimmed,
                    overlayState.width,
                    overlayState.height,
                    overlayState.dpr
                ).map((block) => ({ ...block, translated: '', error: false }));

                if (isStale()) {
                    return;
                }
                setBlocks(normalized);
                blocksRef.current = normalized;
                updatePhase('translating');
                await safeShow();
                if (isStale()) {
                    return;
                }

                // Re-read the latest translate channel in case the user switched
                // translation services while OCR was running.
                const latestState = stateRef.current || overlayState;
                const translateService = latestState.service;
                const translateModel = latestState.model;
                const translateTargetLang = latestState.targetLang || overlayState.targetLang;

                if (!translateService) {
                    setBlocks(
                        normalized.map((block) => ({
                            ...block,
                            error: true,
                            errorMessage: tr('overlay.no_service'),
                        }))
                    );
                    setStatus({ kind: 'no_service', message: tr('overlay.no_service') });
                    setLocked(false);
                    updatePhase('ready');
                    return;
                }

                activeTranslateServiceRef.current = translateService;
                lastTranslatedServiceRef.current = translateService;
                const result = await translateBlocks(
                    normalized,
                    translateService,
                    translateModel,
                    translateTargetLang,
                    normalized.length,
                    runId,
                    controller.signal
                );
                if (isStale()) {
                    return;
                }
                applyTranslationStatus(result, normalized.length, translateService);
                updatePhase('ready');
            } catch (e) {
                if (isStale() || e?.name === 'AbortError') {
                    return;
                }
                logError(`[overlay] run failed: ${e?.toString?.() ?? String(e)}`);
                const detail = cleanErrorMessage(e?.toString?.() ?? String(e), 1200);
                setStatus({ kind: 'fatal', message: detail, detail });
                updatePhase('ready');
                await safeShow();
            } finally {
                if (runIdRef.current === runId) {
                    busyRef.current = false;
                    activeTranslateServiceRef.current = '';
                }
            }
        },
        [applyTranslationStatus, safeShow, setLocked, translateBlocks, updatePhase]
    );

    const retryFailed = useCallback(
        async (serviceOverride, options = {}) => {
            if (busyRef.current && !options.interrupt) {
                return;
            }
            const forceAll = Boolean(options.forceAll);
            busyRef.current = true;
            runIdRef.current += 1;
            const runId = runIdRef.current;
            abortControllerRef.current?.abort();
            const controller = new AbortController();
            abortControllerRef.current = controller;
            activeTranslateServiceRef.current = '';
            const isStale = () => disposedRef.current || runIdRef.current !== runId || controller.signal.aborted;

            try {
                const tr = tRef.current;
                const latest = await loadLatestOverlayState();
                const baseState = latest || stateRef.current;
                if (!baseState || isStale()) {
                    return;
                }
                const currentState = serviceOverride
                    ? { ...baseState, service: serviceOverride, model: '' }
                    : baseState;
                if (serviceOverride) {
                    setState(currentState);
                    stateRef.current = currentState;
                }
                const targets = forceAll
                    ? blocksRef.current
                    : blocksRef.current.filter((block) => block.error || !block.translated);
                if (targets.length === 0) {
                    setStatus(null);
                    updatePhase('ready');
                    return;
                }
                const service = serviceOverride || currentState.service;
                if (!service) {
                    setStatus({ kind: 'no_service', message: tr('overlay.no_service') });
                    setLocked(false);
                    updatePhase('ready');
                    return;
                }
                const model = serviceOverride ? '' : currentState.model;
                setStatus(null);
                activeTranslateServiceRef.current = service;
                lastTranslatedServiceRef.current = service;
                updatePhase('translating');
                const result = await translateBlocks(
                    targets,
                    service,
                    model,
                    currentState.targetLang,
                    blocksRef.current.length,
                    runId,
                    controller.signal,
                    { skipCache: true }
                );
                if (isStale()) {
                    return;
                }
                applyTranslationStatus(result, blocksRef.current.length, service);
                updatePhase('ready');
            } catch (e) {
                if (isStale() || e?.name === 'AbortError') {
                    return;
                }
                logError(`[overlay] retry failed: ${e?.toString?.() ?? String(e)}`);
                const detail = cleanErrorMessage(e?.toString?.() ?? String(e), 1200);
                setStatus({ kind: 'fatal', message: detail, detail });
                updatePhase('ready');
                await safeShow();
            } finally {
                if (runIdRef.current === runId) {
                    busyRef.current = false;
                    activeTranslateServiceRef.current = '';
                }
            }
        },
        [applyTranslationStatus, loadLatestOverlayState, safeShow, setLocked, translateBlocks, updatePhase]
    );

    const retryBlock = useCallback(
        async (blockId) => {
            if (busyRef.current) {
                return;
            }
            const target = blocksRef.current.find((b) => b.id === blockId);
            const currentState = stateRef.current;
            if (!target || !currentState?.service) {
                return;
            }
            const tr = tRef.current;
            const runId = runIdRef.current;
            let controller = abortControllerRef.current;
            if (!controller || controller.signal.aborted) {
                controller = new AbortController();
                abortControllerRef.current = controller;
            }
            const signal = controller.signal;

            setBlocks((prev) =>
                prev.map((item) =>
                    item.id === blockId ? { ...item, translated: '', error: false, errorMessage: undefined } : item
                )
            );
            activeTranslateServiceRef.current = currentState.service;
            updatePhase('translating');

            try {
                const translated = await translateSingleBlock(
                    target,
                    currentState.service,
                    currentState.model,
                    currentState.targetLang,
                    signal,
                    true
                );
                if (disposedRef.current || runIdRef.current !== runId) {
                    return;
                }
                const nextBlocks = blocksRef.current.map((item) =>
                    item.id === blockId ? { ...item, translated, error: false, errorMessage: undefined } : item
                );
                setBlocks(nextBlocks);
                const remainingFailed = nextBlocks.filter((b) => b.error).length;
                if (remainingFailed === 0) {
                    setStatus(null);
                } else {
                    applyTranslationStatus(
                        { failed: remainingFailed, total: nextBlocks.length, lastError: '', errors: [] },
                        nextBlocks.length,
                        currentState.service
                    );
                }
            } catch (e) {
                if (disposedRef.current || runIdRef.current !== runId || e?.name === 'AbortError') {
                    return;
                }
                const rawError = e?.toString?.() ?? String(e);
                const errorMessage = /\b429\b/.test(rawError)
                    ? tr('overlay.rate_limited')
                    : cleanErrorMessage(rawError) || tr('overlay.block_failed');
                setBlocks((prev) =>
                    prev.map((item) => (item.id === blockId ? { ...item, error: true, errorMessage } : item))
                );
            } finally {
                if (!disposedRef.current && runIdRef.current === runId) {
                    activeTranslateServiceRef.current = '';
                    updatePhase('ready');
                }
            }
        },
        [applyTranslationStatus, translateSingleBlock, updatePhase]
    );

    const retryOcr = useCallback(async () => {
        if (!stateRef.current || busyRef.current) {
            return;
        }
        const latest = await loadLatestOverlayState();
        if (!latest || disposedRef.current) {
            return;
        }
        await runOverlay(latest);
    }, [loadLatestOverlayState, runOverlay]);

    const retryAfterConfig = useCallback(async () => {
        const latest = await loadLatestOverlayState();
        if (!latest || disposedRef.current) {
            return;
        }
        if (!latest.service) {
            setStatus({ kind: 'no_service', message: tRef.current('overlay.no_service') });
            setLocked(false);
            return;
        }
        await retryFailed();
    }, [loadLatestOverlayState, retryFailed, setLocked]);

    const switchChannel = useCallback(async (targetKey) => {
        if (capturingRef.current) {
            return;
        }
        const tr = tRef.current;
        const switchToken = (channelSwitchTokenRef.current += 1);
        const isSuperseded = () => disposedRef.current || channelSwitchTokenRef.current !== switchToken;

        const latest = await loadLatestOverlayState();
        if (isSuperseded()) {
            return;
        }
        const currentState = latest || stateRef.current;
        const allList = Array.isArray(translateServiceList) ? translateServiceList.filter(Boolean) : [];
        // Only switched-on channels take part in the overlay channel cycle; the
        // enable flags and display names are re-read on demand so changes in
        // settings while this overlay stays open are honoured immediately.
        let list = Array.isArray(enabledChannels) ? enabledChannels.filter(Boolean) : allList;
        let names = channelNamesRef.current || {};
        if (typeof loadChannelSnapshot === 'function') {
            try {
                const snapshot = await loadChannelSnapshot();
                if (isSuperseded()) {
                    return;
                }
                if (Array.isArray(snapshot?.channels)) {
                    list = snapshot.channels;
                }
                if (snapshot?.names && typeof snapshot.names === 'object') {
                    names = snapshot.names;
                }
            } catch (e) {
                logError(`[overlay] refresh channel list failed: ${e?.toString?.() ?? String(e)}`);
            }
        }
        if (!currentState || list.length === 0) {
            setStatus({ kind: 'no_service', message: tr('overlay.no_service') });
            setLocked(false);
            return;
        }
        const current = currentState.service;
        const explicitTarget = typeof targetKey === 'string' && targetKey.trim() !== '' ? targetKey : null;
        if (explicitTarget && explicitTarget === current) {
            return;
        }
        const next = explicitTarget || pickNextChannel(list, current);
        if (!next) {
            showNotice(tr('overlay.no_other_channel'));
            return;
        }

        const startedDuringOcr = phaseRef.current === 'recognizing' && blocksRef.current.length === 0;
        const wasTranslating = phaseRef.current === 'translating';
        if (wasTranslating) {
            abortActiveRun();
            setStatus(null);
        }

        pendingStateOverridesRef.current = {
            ...pendingStateOverridesRef.current,
            translate: { service: next, model: '', token: switchToken },
        };
        const nextState = { ...(stateRef.current || currentState), service: next, model: '' };
        setState(nextState);
        stateRef.current = nextState;
        const nextLabel = names[next] || resolveChannelDisplayName(next, null, { t: tr });
        showNotice(tr('overlay.switching_channel', { channel: nextLabel }));

        try {
            await setConfigValues({
                overlay_service_instance: next,
                overlay_model: '',
            });
            void emit('overlay_service_instance_changed', next);
            void emit('overlay_model_changed', '');
        } catch (e) {
            logError(`[overlay] save channel failed: ${e?.toString?.() ?? String(e)}`);
        } finally {
            if (pendingStateOverridesRef.current.translate?.token === switchToken) {
                delete pendingStateOverridesRef.current.translate;
            }
        }
        if (isSuperseded()) {
            return;
        }

        const allTranslated =
            blocksRef.current.length > 0 && blocksRef.current.every((b) => !b.error && b.translated);
        const decision = resolveChannelSwitchAction({
            phase: phaseRef.current,
            blockCount: blocksRef.current.length,
            allTranslated,
            startedDuringOcr,
            wasTranslating,
            activeTranslateService: activeTranslateServiceRef.current,
            lastTranslatedService: lastTranslatedServiceRef.current,
            nextService: next,
        });
        if (decision.action === 'retranslate') {
            await retryFailed(next, { forceAll: decision.forceAll, interrupt: true });
        }
    }, [
        abortActiveRun,
        enabledChannels,
        loadChannelSnapshot,
        loadLatestOverlayState,
        retryFailed,
        setLocked,
        showNotice,
        translateServiceList,
    ]);

    const switchOcrService = useCallback(async (targetKey) => {
        if (capturingRef.current) {
            return;
        }
        const tr = tRef.current;
        const switchToken = (ocrSwitchTokenRef.current += 1);
        const isSuperseded = () => disposedRef.current || ocrSwitchTokenRef.current !== switchToken;

        const latest = await loadLatestOverlayState();
        if (isSuperseded()) {
            return;
        }
        const currentState = latest || stateRef.current;
        const fallbackList = Array.isArray(recognizeServiceList) ? recognizeServiceList.filter(Boolean) : [];
        let list = Array.isArray(ocrServices) ? ocrServices.filter(Boolean) : fallbackList;
        let names = ocrServiceNamesRef.current || {};
        if (typeof loadChannelSnapshot === 'function') {
            try {
                const snapshot = await loadChannelSnapshot();
                if (isSuperseded()) {
                    return;
                }
                if (Array.isArray(snapshot?.ocrServices)) {
                    list = snapshot.ocrServices;
                }
                if (snapshot?.ocrNames && typeof snapshot.ocrNames === 'object') {
                    names = snapshot.ocrNames;
                }
            } catch (e) {
                logError(`[overlay] refresh OCR service list failed: ${e?.toString?.() ?? String(e)}`);
            }
        }
        if (!currentState || list.length === 0) {
            showNotice(tr('overlay.no_other_ocr_service'));
            return;
        }
        const current = currentState.ocrService || 'system';
        const explicitTarget = typeof targetKey === 'string' && targetKey.trim() !== '' ? targetKey : null;
        if (explicitTarget && explicitTarget === current) {
            return;
        }
        const next = explicitTarget || pickNextChannel(list, current);
        if (!next) {
            showNotice(tr('overlay.no_other_ocr_service'));
            return;
        }

        // Cancel any stuck or in-flight OCR / translation immediately before saving.
        abortActiveRun();
        pendingStateOverridesRef.current = {
            ...pendingStateOverridesRef.current,
            ocrService: { value: next, token: switchToken },
        };
        const nextState = { ...(stateRef.current || currentState), ocrService: next };
        setState(nextState);
        stateRef.current = nextState;
        setStatus(null);
        setBlocks([]);
        blocksRef.current = [];
        lastTranslatedServiceRef.current = '';
        updatePhase('recognizing');
        const nextLabel =
            names[next] || resolveChannelDisplayName(next, null, { t: tr, serviceType: 'recognize' });
        showNotice(tr('overlay.switching_ocr_service', { service: nextLabel }));

        try {
            await setConfigValue('overlay_ocr_service', next);
            void emit('overlay_ocr_service_changed', next);
        } catch (e) {
            logError(`[overlay] save OCR service failed: ${e?.toString?.() ?? String(e)}`);
        } finally {
            if (pendingStateOverridesRef.current.ocrService?.token === switchToken) {
                delete pendingStateOverridesRef.current.ocrService;
            }
        }
        if (isSuperseded()) {
            return;
        }
        await runOverlay(stateRef.current || nextState, { interrupt: true });
    }, [
        abortActiveRun,
        loadChannelSnapshot,
        loadLatestOverlayState,
        ocrServices,
        recognizeServiceList,
        runOverlay,
        showNotice,
        updatePhase,
    ]);

    const refresh = useCallback(async () => {
        if (capturingRef.current) {
            return;
        }
        capturingRef.current = true;
        abortActiveRun();
        setRefreshing(true);
        setStatus(null);
        try {
            await invoke('set_overlay_busy', { busy: true });
        } catch (e) {
            logError(`[overlay] set busy failed: ${e?.toString?.() ?? String(e)}`);
        }
        try {
            let syncedState = null;
            try {
                syncedState = await invoke('sync_overlay_geometry');
            } catch (e) {
                logError(`[overlay] sync geometry failed: ${e?.toString?.() ?? String(e)}`);
            }
            const latest = await loadLatestOverlayState();
            const overlayState = latest || syncedState || stateRef.current;
            if (!overlayState || disposedRef.current) {
                return;
            }
            await appWindow.hide();
            await new Promise((resolve) => setTimeout(resolve, 110));
            const cropInfo = await invoke('capture_overlay_region', {
                monitorX: overlayState.monitorX,
                monitorY: overlayState.monitorY,
                left: overlayState.left,
                top: overlayState.top,
                width: overlayState.width,
                height: overlayState.height,
                scaleFactor: overlayState.dpr || 1,
            });
            const refreshedState = {
                ...overlayState,
                paddingLeft: cropInfo.paddingLeft,
                paddingTop: cropInfo.paddingTop,
            };
            if (disposedRef.current) {
                return;
            }
            setState(refreshedState);
            stateRef.current = refreshedState;
            setBlocks([]);
            blocksRef.current = [];
            lastTranslatedServiceRef.current = '';
            updatePhase('recognizing');
            await safeShow();
            capturingRef.current = false;
            await runOverlay(refreshedState, { interrupt: true });
        } catch (e) {
            if (!disposedRef.current) {
                const detail = cleanErrorMessage(e?.toString?.() ?? String(e), 1200);
                setStatus({
                    kind: 'refresh_failed',
                    message: (tRef.current('overlay.refresh_failed') ?? '') + cleanErrorMessage(detail),
                    detail,
                });
                updatePhase('ready');
                await safeShow();
            }
        } finally {
            capturingRef.current = false;
            if (!disposedRef.current) {
                setRefreshing(false);
            }
            invoke('set_overlay_busy', { busy: false }).catch((e) => {
                logError(`[overlay] clear busy failed: ${e?.toString?.() ?? String(e)}`);
            });
        }
    }, [abortActiveRun, loadLatestOverlayState, runOverlay, safeShow, updatePhase]);

    const copyText = useCallback(
        async (kind) => {
            const list = blocksRef.current;
            let text = '';
            if (kind === 'original') {
                text = list
                    .map((block) => (block.text || '').trim())
                    .filter(Boolean)
                    .join('\n');
            } else if (kind === 'all') {
                text = list
                    .map((block) => {
                        const original = (block.text || '').trim();
                        const translated = (block.translated || '').trim();
                        if (original && translated) {
                            return `${original}\n${translated}`;
                        }
                        return original || translated;
                    })
                    .filter(Boolean)
                    .join('\n\n');
            } else {
                text = list
                    .map((block) => (block.translated || '').trim())
                    .filter(Boolean)
                    .join('\n');
            }
            if (!text) {
                showNotice(tRef.current('overlay.copy_empty'));
                return;
            }
            try {
                await writeText(text);
                showNotice(tRef.current('overlay.copied'));
            } catch (e) {
                logError(`[overlay] copy failed: ${e?.toString?.() ?? String(e)}`);
                showNotice(tRef.current('overlay.copy_failed'));
            }
        },
        [showNotice]
    );

    const copyError = useCallback(async () => {
        const currentStatus = statusRef.current;
        const detail = currentStatus?.detail || currentStatus?.message || '';
        if (!detail) {
            return;
        }
        try {
            await writeText(detail);
            showNotice(tRef.current('overlay.copied'));
        } catch (e) {
            logError(`[overlay] copy error failed: ${e?.toString?.() ?? String(e)}`);
            showNotice(tRef.current('overlay.copy_failed'));
        }
    }, [showNotice]);

    const init = useCallback(async () => {
        try {
            const overlayState = await invoke('get_overlay_state');
            if (disposedRef.current) {
                return;
            }
            setState(overlayState);
            stateRef.current = overlayState;
            updatePhase('recognizing');
            await safeShow();
            await runOverlay(overlayState);
        } catch (e) {
            if (!disposedRef.current) {
                await safeShow();
                const detail = cleanErrorMessage(e?.toString?.() ?? String(e), 1200);
                setStatus({
                    kind: 'fatal',
                    message: detail,
                    detail,
                });
                setLocked(false);
            }
        }
    }, [runOverlay, safeShow, setLocked, updatePhase]);

    return {
        state,
        blocks,
        phase,
        refreshing,
        status,
        setStatus,
        copyNotice,
        showNotice,
        loadLatestOverlayState,
        init,
        refresh,
        retryOcr,
        retryFailed,
        retryBlock,
        retryAfterConfig,
        switchChannel,
        switchOcrService,
        copyText,
        copyError,
    };
}
