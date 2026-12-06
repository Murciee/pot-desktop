import { appWindow, currentMonitor, LogicalSize } from '@tauri-apps/api/window';
import { listen } from '@tauri-apps/api/event';
import { BaseDirectory, readTextFile } from '@tauri-apps/api/fs';
import { invoke } from '@tauri-apps/api';
import { useTranslation } from 'react-i18next';
import { useTheme } from 'next-themes';
import { error as logError } from 'tauri-plugin-log-api';
import { MdPushPin } from 'react-icons/md';
import React, { useCallback, useEffect, useRef, useState } from 'react';

import { setConfigValue, store } from '../../utils/store';
import {
    computePickerWindowLayout,
    filterEnabledChannels,
    resolveChannelDisplayName,
} from '../../utils/overlay_channel';
import { computeOverlayContentRect, computeOverlayViewportFromState } from '../../utils/overlay_layout';
import { getServiceName, whetherPluginService } from '../../utils/service_instance';
import { useConfig } from '../../hooks';
import { OverlayBlock } from './OverlayBlock';
import { OverlayServicePicker } from './OverlayServicePicker';
import { OverlayStatusBar } from './OverlayStatusBar';
import { OverlayToolbar } from './OverlayToolbar';
import { useOverlaySession } from './useOverlaySession';

const TOOLBAR_HEIGHT = 32;
const DEFAULT_FONT_STACK =
    '"Microsoft YaHei UI","Microsoft YaHei","PingFang SC","Noto Sans CJK SC","Segoe UI",system-ui,sans-serif';

export default function Overlay() {
    const { t } = useTranslation();
    const { resolvedTheme } = useTheme();
    const [overlayOpacity] = useConfig('overlay_opacity', 0.85);
    const [overlayFontScale] = useConfig('overlay_font_scale', 1);
    const [overlayConcurrency] = useConfig('overlay_max_concurrency', 3);
    const [overlayTheme] = useConfig('overlay_theme', 'auto');
    const [translateServiceList] = useConfig('translate_service_list', []);
    const [recognizeServiceList] = useConfig('recognize_service_list', ['system', 'tesseract']);
    const [appFontSize] = useConfig('app_font_size', 16);
    const [appFont] = useConfig('app_font', 'default');
    const [appFallbackFont] = useConfig('app_fallback_font', 'default');

    const [locked, setLocked] = useState(true);
    const [pinned, setPinned] = useState(false);
    const [toolbarExpanded, setToolbarExpanded] = useState(false);
    const [activePicker, setActivePicker] = useState(null);
    const [pickerWindowExpanded, setPickerWindowExpanded] = useState(false);
    const [pickerLayout, setPickerLayout] = useState({
        openBelowBottomToolbar: false,
        maxMenuHeight: 200,
    });
    const [enabledChannels, setEnabledChannels] = useState(null);
    const [channelNames, setChannelNames] = useState({});
    const [ocrServices, setOcrServices] = useState(null);
    const [ocrServiceNames, setOcrServiceNames] = useState({});
    const [fontScale, setFontScale] = useState(1);
    const [displayMode, setDisplayMode] = useState('translation');
    const [viewport, setViewport] = useState({ width: window.innerWidth, height: window.innerHeight });

    const mountedRef = useRef(true);
    const activePickerRef = useRef(null);
    const closePickerRef = useRef(null);
    const pickerSavedSizeRef = useRef(null);
    const pluginDisplayCacheRef = useRef(new Map());
    const fontScaleRef = useRef(fontScale);
    const localFontEditedRef = useRef(false);
    const fontSaveTimerRef = useRef(null);
    fontScaleRef.current = fontScale;
    activePickerRef.current = activePicker;

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    const loadChannelSnapshot = useCallback(async () => {
        const readPluginDisplay = async (serviceType, pluginName) => {
            const cacheKey = `${serviceType}:${pluginName}`;
            if (pluginDisplayCacheRef.current.has(cacheKey)) {
                return pluginDisplayCacheRef.current.get(cacheKey);
            }
            let display = '';
            try {
                const info = JSON.parse(
                    await readTextFile(`plugins/${serviceType}/${pluginName}/info.json`, {
                        dir: BaseDirectory.AppConfig,
                    })
                );
                display = typeof info?.display === 'string' ? info.display : '';
            } catch {
                display = '';
            }
            pluginDisplayCacheRef.current.set(cacheKey, display);
            return display;
        };

        let rawTranslateList = translateServiceList;
        try {
            const storedList = await store.get('translate_service_list');
            if (Array.isArray(storedList)) {
                rawTranslateList = storedList;
            }
        } catch (e) {
            logError(`[overlay] read translate service list failed: ${e?.toString?.() ?? String(e)}`);
        }
        const list = Array.isArray(rawTranslateList) ? rawTranslateList.filter(Boolean) : [];
        const configByKey = {};
        const names = {};
        for (const instanceKey of list) {
            let config = {};
            try {
                config = (await store.get(instanceKey)) ?? {};
            } catch (e) {
                logError(`[overlay] read service config failed: ${e?.toString?.() ?? String(e)}`);
            }
            configByKey[instanceKey] = config;
            const customName = typeof config?.instanceName === 'string' ? config.instanceName.trim() : '';
            const pluginDisplay =
                !customName && whetherPluginService(instanceKey)
                    ? await readPluginDisplay('translate', getServiceName(instanceKey))
                    : '';
            names[instanceKey] = resolveChannelDisplayName(instanceKey, config, {
                t,
                pluginDisplay,
                serviceType: 'translate',
            });
        }
        const channels = filterEnabledChannels(list, configByKey);

        let rawRecognizeList = recognizeServiceList;
        try {
            const storedRecognizeList = await store.get('recognize_service_list');
            if (Array.isArray(storedRecognizeList)) {
                rawRecognizeList = storedRecognizeList;
            }
        } catch (e) {
            logError(`[overlay] read recognize service list failed: ${e?.toString?.() ?? String(e)}`);
        }
        const ocrList = Array.isArray(rawRecognizeList) && rawRecognizeList.length > 0
            ? rawRecognizeList.filter(Boolean)
            : ['system'];
        const ocrConfigByKey = {};
        const ocrNames = {};
        for (const instanceKey of ocrList) {
            let config = {};
            try {
                config = (await store.get(instanceKey)) ?? {};
            } catch (e) {
                logError(`[overlay] read OCR config failed: ${e?.toString?.() ?? String(e)}`);
            }
            ocrConfigByKey[instanceKey] = config;
            const customName = typeof config?.instanceName === 'string' ? config.instanceName.trim() : '';
            const pluginDisplay =
                !customName && whetherPluginService(instanceKey)
                    ? await readPluginDisplay('recognize', getServiceName(instanceKey))
                    : '';
            ocrNames[instanceKey] = resolveChannelDisplayName(instanceKey, config, {
                t,
                pluginDisplay,
                serviceType: 'recognize',
            });
        }
        const enabledOcrServices = filterEnabledChannels(ocrList, ocrConfigByKey);

        if (mountedRef.current) {
            setEnabledChannels(channels);
            setChannelNames(names);
            setOcrServices(enabledOcrServices);
            setOcrServiceNames(ocrNames);
        }
        return { channels, names, ocrServices: enabledOcrServices, ocrNames };
    }, [recognizeServiceList, t, translateServiceList]);

    useEffect(() => {
        void loadChannelSnapshot();
    }, [loadChannelSnapshot]);

    useEffect(() => {
        if (!locked) {
            void loadChannelSnapshot();
        }
    }, [locked, loadChannelSnapshot]);

    const session = useOverlaySession({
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
    });

    const {
        state,
        blocks,
        phase,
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
    } = session;

    const refreshRef = useRef(refresh);
    const copyTextRef = useRef(copyText);
    const showNoticeRef = useRef(showNotice);
    refreshRef.current = refresh;
    copyTextRef.current = copyText;
    showNoticeRef.current = showNotice;

    useEffect(() => {
        if (!localFontEditedRef.current && overlayFontScale !== null) {
            const value = Number(overlayFontScale);
            if (Number.isFinite(value) && value > 0) {
                setFontScale(value);
            }
        }
    }, [overlayFontScale]);

    const flushFontScaleSave = useCallback(() => {
        if (fontSaveTimerRef.current) {
            clearTimeout(fontSaveTimerRef.current);
            fontSaveTimerRef.current = null;
            const value = fontScaleRef.current;
            setConfigValue('overlay_font_scale', value).catch((e) =>
                logError(`[overlay] save font scale failed: ${e?.toString?.() ?? String(e)}`)
            );
        }
    }, []);

    useEffect(() => {
        return () => flushFontScaleSave();
    }, [flushFontScaleSave]);

    useEffect(() => {
        document.documentElement.style.borderRadius = '0';
        const onResize = () => {
            setViewport({ width: window.innerWidth, height: window.innerHeight });
        };
        window.addEventListener('resize', onResize);
        return () => window.removeEventListener('resize', onResize);
    }, []);

    useEffect(() => {
        setViewport({ width: window.innerWidth, height: window.innerHeight });
    }, [state]);

    useEffect(() => {
        let cancelled = false;
        const syncLockAndToolbar = async () => {
            try {
                await appWindow.setIgnoreCursorEvents(locked);
            } catch {
                // Keep syncing the toolbar state even if cursor ignore fails.
            }
            if (cancelled) {
                return;
            }
            try {
                // The toolbar is rendered inside the existing window; this call
                // only persists drag/resize geometry when the overlay is locked.
                await invoke('set_overlay_toolbar', { visible: !locked });
            } catch (e) {
                logError(`[overlay] toolbar sync failed: ${e?.toString?.() ?? String(e)}`);
            }
            if (!cancelled) {
                await loadLatestOverlayState();
            }
            if (!cancelled && !locked) {
                appWindow.setFocus().catch(() => {});
            }
        };
        void syncLockAndToolbar();
        return () => {
            cancelled = true;
        };
    }, [locked, loadLatestOverlayState]);

    useEffect(() => {
        if (!locked || !state) {
            return;
        }
        invoke('set_overlay_toolbar', { visible: false }).catch((e) => {
            logError(`[overlay] locked geometry sync failed: ${e?.toString?.() ?? String(e)}`);
        });
    }, [locked, state?.width, state?.height, state?.toolbarPlacement, phase, blocks.length, status?.kind]);

    useEffect(() => {
        const onKeyDownCapture = (event) => {
            if (event.key === 'Escape' && activePickerRef.current) {
                event.preventDefault();
                event.stopPropagation();
                void closePickerRef.current?.();
            }
        };
        const onKeyDown = (event) => {
            if (event.key === 'Escape') {
                if (activePickerRef.current) {
                    return;
                }
                event.preventDefault();
                flushFontScaleSave();
                appWindow.close();
                return;
            }
            if (!locked && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c') {
                const selected = window.getSelection?.()?.toString?.() ?? '';
                if (!selected) {
                    event.preventDefault();
                    copyTextRef.current('translation');
                }
            }
        };
        window.addEventListener('keydown', onKeyDownCapture, true);
        window.addEventListener('keydown', onKeyDown);
        return () => {
            window.removeEventListener('keydown', onKeyDownCapture, true);
            window.removeEventListener('keydown', onKeyDown);
        };
    }, [locked]);

    useEffect(() => {
        let unlistenToggle = null;
        let unlistenRefresh = null;

        void init();

        listen('overlay_toggle_edit', () => {
            setLocked((value) => !value);
        }).then((f) => {
            unlistenToggle = f;
        });
        listen('overlay_refresh', () => {
            refreshRef.current?.();
        }).then((f) => {
            unlistenRefresh = f;
        });

        return () => {
            unlistenToggle?.();
            unlistenRefresh?.();
        };
    }, [init]);

    const adjustFont = useCallback((delta) => {
        const next = Math.min(2, Math.max(0.5, Number((fontScaleRef.current + delta).toFixed(2))));
        localFontEditedRef.current = true;
        fontScaleRef.current = next;
        setFontScale(next);
        showNoticeRef.current?.(`${Math.round(next * 100)}%`);
        if (fontSaveTimerRef.current) {
            clearTimeout(fontSaveTimerRef.current);
        }
        fontSaveTimerRef.current = setTimeout(() => {
            fontSaveTimerRef.current = null;
            setConfigValue('overlay_font_scale', next).catch((e) =>
                logError(`[overlay] save font scale failed: ${e?.toString?.() ?? String(e)}`)
            );
        }, 250);
    }, []);

    const togglePin = useCallback(() => {
        setPinned((prev) => {
            const next = !prev;
            invoke('set_overlay_pinned', { pinned: next }).catch((e) => {
                setPinned((value) => (value === next ? !next : value));
                logError(`[overlay] set pin failed: ${e?.toString?.() ?? String(e)}`);
            });
            return next;
        });
    }, []);

    const openSettings = useCallback(async () => {
        if (!pinned) {
            setPinned(true);
            try {
                await invoke('set_overlay_pinned', { pinned: true });
            } catch (e) {
                setPinned(false);
                logError(`[overlay] set pin failed: ${e?.toString?.() ?? String(e)}`);
            }
        }
        try {
            await invoke('open_config_window');
        } catch (e) {
            logError(`[overlay] open settings failed: ${e?.toString?.() ?? String(e)}`);
        }
    }, [pinned]);

    const reselect = useCallback(() => {
        invoke('restart_overlay_translate').catch((e) => {
            logError(`[overlay] restart selection failed: ${e?.toString?.() ?? String(e)}`);
        });
    }, []);

    const opacity = Math.min(1, Math.max(0.3, Number(overlayOpacity) || 0.85));
    const primaryFont = appFont === 'default' || !appFont ? DEFAULT_FONT_STACK : `"${appFont}"`;
    const fallbackFont =
        appFallbackFont === 'default' || !appFallbackFont ? DEFAULT_FONT_STACK : `"${appFallbackFont}"`;
    const fontFamily = `${primaryFont},${fallbackFont}`;

    const {
        toolbarAtBottom,
        toolbarVisible,
        contentLeft,
        contentTop,
        contentWidth,
        contentHeight,
    } = computeOverlayContentRect({
        locked,
        viewport:
            locked || toolbarExpanded || pickerWindowExpanded
                ? computeOverlayViewportFromState(state, viewport, TOOLBAR_HEIGHT)
                : viewport,
        placement: state?.toolbarPlacement || 'inside',
        toolbarHeight: TOOLBAR_HEIGHT,
    });

    const closePicker = useCallback(async () => {
        activePickerRef.current = null;
        setActivePicker(null);
        setPickerLayout({ openBelowBottomToolbar: false, maxMenuHeight: 200 });
        const saved = pickerSavedSizeRef.current;
        pickerSavedSizeRef.current = null;
        if (saved) {
            try {
                await appWindow.setSize(new LogicalSize(saved.width, saved.height));
            } catch {
                // Keep going if native resize is unavailable.
            }
            if (mountedRef.current) {
                setPickerWindowExpanded(false);
            }
        }
    }, []);

    closePickerRef.current = closePicker;

    useEffect(() => {
        if (locked && (activePickerRef.current || pickerSavedSizeRef.current)) {
            void closePicker();
        }
    }, [locked, closePicker]);

    const openPicker = useCallback(
        async (kind) => {
            if (activePickerRef.current === kind) {
                await closePicker();
                return;
            }
            const snapshot = await loadChannelSnapshot();
            const keys = kind === 'ocr' ? snapshot?.ocrServices || [] : snapshot?.channels || [];
            if (keys.length === 0) {
                showNoticeRef.current?.(
                    t(kind === 'ocr' ? 'overlay.no_other_ocr_service' : 'overlay.no_other_channel')
                );
                return;
            }

            let maxMonitorWidth = Infinity;
            let maxMonitorHeight = Infinity;
            try {
                const monitor = await currentMonitor();
                const position = await appWindow.outerPosition();
                const scaleFactor = monitor?.scaleFactor || (await appWindow.scaleFactor()) || 1;
                if (monitor) {
                    maxMonitorWidth = Math.max(
                        window.innerWidth,
                        (monitor.position.x + monitor.size.width - position.x) / scaleFactor
                    );
                    maxMonitorHeight = Math.max(
                        window.innerHeight,
                        (monitor.position.y + monitor.size.height - position.y) / scaleFactor
                    );
                }
            } catch {
                // Fall back to unbounded desired dimensions if monitor query fails.
            }

            const baseWidth = pickerSavedSizeRef.current?.width ?? window.innerWidth;
            const baseHeight = pickerSavedSizeRef.current?.height ?? window.innerHeight;
            const layout = computePickerWindowLayout({
                itemCount: keys.length,
                windowWidth: baseWidth,
                windowHeight: baseHeight,
                contentTop,
                contentHeight,
                toolbarAtBottom,
                toolbarHeight: TOOLBAR_HEIGHT,
                maxMonitorWidth,
                maxMonitorHeight,
            });

            if (layout.needsResize) {
                if (!pickerSavedSizeRef.current) {
                    pickerSavedSizeRef.current = { width: baseWidth, height: baseHeight };
                }
                setPickerWindowExpanded(true);
                try {
                    await appWindow.setSize(new LogicalSize(layout.targetWidth, layout.targetHeight));
                } catch {
                    // Picker remains scrollable inside the current window if resize fails.
                }
            } else if (pickerSavedSizeRef.current) {
                const saved = pickerSavedSizeRef.current;
                pickerSavedSizeRef.current = null;
                try {
                    await appWindow.setSize(new LogicalSize(saved.width, saved.height));
                } catch {
                    // Ignore resize failure.
                }
                if (mountedRef.current) {
                    setPickerWindowExpanded(false);
                }
            }

            if (mountedRef.current) {
                setPickerLayout({
                    openBelowBottomToolbar: layout.openBelowBottomToolbar,
                    maxMenuHeight: layout.maxMenuHeight,
                });
                activePickerRef.current = kind;
                setActivePicker(kind);
            }
        },
        [closePicker, contentHeight, contentTop, loadChannelSnapshot, t, toolbarAtBottom]
    );

    const handleSelectPickerItem = useCallback(
        async (key) => {
            const kind = activePickerRef.current;
            await closePicker();
            if (!key) {
                return;
            }
            if (kind === 'ocr') {
                await switchOcrService(key);
            } else if (kind === 'translate') {
                await switchChannel(key);
            }
        },
        [closePicker, switchChannel, switchOcrService]
    );

    const pickerItems =
        activePicker === 'ocr'
            ? (ocrServices || []).map((key) => ({
                  key,
                  label:
                      ocrServiceNames[key] ||
                      resolveChannelDisplayName(key, null, { t, serviceType: 'recognize' }),
              }))
            : activePicker === 'translate'
              ? (enabledChannels || []).map((key) => ({
                    key,
                    label:
                        channelNames[key] ||
                        resolveChannelDisplayName(key, null, { t, serviceType: 'translate' }),
                }))
              : [];
    const pickerActiveKey =
        activePicker === 'ocr' ? state?.ocrService || 'system' : activePicker === 'translate' ? state?.service : '';
    const pinnedBottomToolbarTop =
        toolbarAtBottom && pickerWindowExpanded && pickerLayout.openBelowBottomToolbar
            ? contentTop + contentHeight
            : undefined;
    const statusBottom = toolbarAtBottom ? TOOLBAR_HEIGHT : 0;
    // Keep the loading chip out of small selections: at high DPI even a
    // 168×60 physical-pixel selection is only 84×30 CSS px and cannot
    // comfortably contain the recognition/translation label.
    const compactSelection = contentHeight < 48 || contentWidth < 144;
    const compactToolbar = contentWidth < 214 || contentHeight < TOOLBAR_HEIGHT;

    const enabledChannelList = Array.isArray(enabledChannels) ? enabledChannels.filter(Boolean) : [];
    const hasMultipleChannels =
        enabledChannelList.length > 1 ||
        (enabledChannelList.length === 1 && Boolean(state?.service) && enabledChannelList[0] !== state.service);
    const currentChannelName = state?.service
        ? channelNames[state.service] || resolveChannelDisplayName(state.service, null, { t })
        : '';
    const enabledOcrServiceList = Array.isArray(ocrServices) ? ocrServices.filter(Boolean) : [];
    const hasMultipleOcrServices =
        enabledOcrServiceList.length > 1 ||
        (enabledOcrServiceList.length === 1 &&
            Boolean(state?.ocrService) &&
            enabledOcrServiceList[0] !== state.ocrService);
    const currentOcrServiceName = state?.ocrService
        ? ocrServiceNames[state.ocrService] ||
          resolveChannelDisplayName(state.ocrService, null, { t, serviceType: 'recognize' })
        : '';
    const effectiveThemeMode = overlayTheme || 'auto';

    const readyBlockCount = blocks.filter((b) => Boolean(b.translated) || Boolean(b.error)).length;
    const isRecognizing = phase === 'recognizing' && !status;
    const isTranslating = phase === 'translating' && displayMode === 'translation' && !status;
    const showLoadingOverlay = isRecognizing || isTranslating;
    const hasVisibleBlocks = displayMode === 'original' ? blocks.length > 0 : readyBlockCount > 0;
    const loadingLabel = isRecognizing
        ? t('overlay.recognizing')
        : blocks.length > 1 && readyBlockCount > 0
          ? `${t('overlay.translating')} (${readyBlockCount}/${blocks.length})`
          : t('overlay.translating');
    const visibleBlocks =
        displayMode === 'original' ? blocks : blocks.filter((b) => Boolean(b.translated) || Boolean(b.error));

    return (
        <div
            style={{
                position: 'fixed',
                inset: 0,
                width: '100vw',
                height: '100vh',
                overflow: 'hidden',
                fontFamily,
                pointerEvents: locked ? 'none' : 'auto',
            }}
        >
            {toolbarVisible && (
                <OverlayToolbar
                    t={t}
                    toolbarAtBottom={toolbarAtBottom}
                    toolbarTop={pinnedBottomToolbarTop}
                    compactToolbar={compactToolbar}
                    selectionWidth={
                        Number(state?.width) > 0
                            ? Number(state.width) / (Number(state.dpr) > 0 ? Number(state.dpr) : 1)
                            : contentWidth
                    }
                    onExpandedChange={setToolbarExpanded}
                    onBeforeCollapse={closePicker}
                    displayMode={displayMode}
                    pinned={pinned}
                    activePicker={activePicker}
                    hasMultipleOcrServices={hasMultipleOcrServices}
                    currentOcrServiceName={currentOcrServiceName}
                    onSwitchOcrService={() => void openPicker('ocr')}
                    hasMultipleChannels={hasMultipleChannels}
                    currentChannelName={currentChannelName}
                    onSwitchChannel={() => void openPicker('translate')}
                    onAdjustFont={adjustFont}
                    onToggleDisplayMode={() =>
                        setDisplayMode((mode) => (mode === 'original' ? 'translation' : 'original'))
                    }
                    onTogglePin={togglePin}
                    onLock={() => {
                        void closePicker();
                        setToolbarExpanded(false);
                        flushFontScaleSave();
                        setLocked(true);
                    }}
                />
            )}
            {toolbarVisible && activePicker && (
                <OverlayServicePicker
                    title={
                        activePicker === 'ocr'
                            ? t('overlay.ocr_service')
                            : t('overlay.channel')
                    }
                    items={pickerItems}
                    activeKey={pickerActiveKey}
                    toolbarAtBottom={toolbarAtBottom}
                    toolbarTop={contentTop + contentHeight}
                    openBelowBottomToolbar={pickerLayout.openBelowBottomToolbar}
                    maxHeight={pickerLayout.maxMenuHeight}
                    onSelect={(key) => void handleSelectPickerItem(key)}
                    onClose={() => void closePicker()}
                />
            )}
            {pinned && locked && (
                <div
                    style={{
                        position: 'absolute',
                        top: contentTop + 4,
                        right: 6,
                        zIndex: 9,
                        pointerEvents: 'none',
                        background: 'rgba(24,24,27,0.75)',
                        borderRadius: 4,
                        padding: 2,
                        color: '#fff',
                        display: 'flex',
                    }}
                >
                    <MdPushPin size={12} />
                </div>
            )}
            {visibleBlocks.map((block) => (
                <OverlayBlock
                    key={block.id}
                    block={block}
                    displayMode={displayMode}
                    contentLeft={contentLeft}
                    contentTop={contentTop}
                    contentWidth={contentWidth}
                    contentHeight={contentHeight}
                    baseFontSize={appFontSize}
                    fontScale={fontScale}
                    opacity={opacity}
                    overlayTheme={effectiveThemeMode}
                    resolvedTheme={resolvedTheme}
                    targetLang={state?.targetLang}
                    ocrLang={state?.ocrLang}
                    locked={locked}
                    t={t}
                    onRetryBlock={retryBlock}
                />
            ))}
            {showLoadingOverlay && (
                <div
                    style={{
                        position: 'absolute',
                        left: `${contentLeft}px`,
                        top: `${contentTop}px`,
                        width: `${contentWidth}px`,
                        height: `${contentHeight}px`,
                        boxSizing: 'border-box',
                        overflow: 'hidden',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        border: hasVisibleBlocks ? 'none' : '1px dashed rgba(56,189,248,0.85)',
                        background: hasVisibleBlocks ? 'transparent' : 'rgba(24,24,27,0.22)',
                        pointerEvents: 'none',
                        zIndex: 8,
                    }}
                >
                    {compactSelection ? (
                        <span
                            aria-label={loadingLabel}
                            title={loadingLabel}
                            style={{
                                width: 6,
                                height: 6,
                                flex: '0 0 6px',
                                borderRadius: '50%',
                                background: 'rgba(56,189,248,0.95)',
                                boxShadow: '0 0 6px rgba(56,189,248,0.65)',
                            }}
                        />
                    ) : (
                        <span
                            style={{
                                minWidth: 0,
                                maxWidth: 'calc(100% - 8px)',
                                boxSizing: 'border-box',
                                background: 'rgba(24,24,27,0.9)',
                                color: '#fff',
                                borderRadius: 6,
                                padding: '4px 10px',
                                fontSize: 12,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                                boxShadow: '0 2px 8px rgba(0,0,0,0.28)',
                            }}
                        >
                            {loadingLabel}
                        </span>
                    )}
                </div>
            )}
            <OverlayStatusBar
                t={t}
                status={status}
                hasBlocks={blocks.length > 0}
                locked={locked}
                statusBottom={statusBottom}
                hotkeyLabel={state?.overlayHotkey || ''}
                hasMultipleOcrServices={hasMultipleOcrServices}
                onRetryOcr={retryOcr}
                onSwitchOcrService={() => void openPicker('ocr')}
                onReselect={reselect}
                onOpenSettings={openSettings}
                onRetryAfterConfig={retryAfterConfig}
                onRetryFailed={() => retryFailed()}
                onSwitchChannel={() => void openPicker('translate')}
                onCopyError={copyError}
                onDismiss={() => setStatus(null)}
                onRefresh={() => refreshRef.current?.()}
            />
            {copyNotice && (
                <div
                    style={{
                        position: 'absolute',
                        left: '50%',
                        bottom: statusBottom + (status && blocks.length > 0 ? 44 : 8),
                        transform: 'translateX(-50%)',
                        background: 'rgba(24,24,27,0.92)',
                        color: '#fff',
                        borderRadius: 6,
                        padding: '4px 10px',
                        fontSize: 12,
                        pointerEvents: 'none',
                        zIndex: 13,
                        whiteSpace: 'nowrap',
                    }}
                >
                    {copyNotice}
                </div>
            )}
        </div>
    );
}
