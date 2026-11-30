import { DropdownTrigger } from '@nextui-org/react';
import { DropdownMenu } from '@nextui-org/react';
import { DropdownItem } from '@nextui-org/react';
import { useTranslation } from 'react-i18next';
import { CardBody } from '@nextui-org/react';
import { Dropdown } from '@nextui-org/react';
import { Button } from '@nextui-org/react';
import { Input } from '@nextui-org/react';
import { Card } from '@nextui-org/react';
import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BaseDirectory, readTextFile } from '@tauri-apps/api/fs';
import { fetch as httpFetch } from '@tauri-apps/api/http';

import { languageList } from '../../../../utils/language';
import { getServiceName, getServiceSouceType, ServiceSourceType } from '../../../../utils/service_instance';
import { useConfig } from '../../../../hooks/useConfig';
import { store } from '../../../../utils/store';
import { osType } from '../../../../utils/env';
import { modelsUrlFrom } from '../../../../services/translate/openai/utils';

const NON_CHAT_MODEL = /(embed|whisper|tts|dall-?e|moderation|rerank)/i;

export default function OverlayConfig() {
    const [translateServiceInstanceList] = useConfig('translate_service_list', []);
    const [recognizeServiceInstanceList] = useConfig('recognize_service_list', ['system', 'tesseract']);
    const [overlayService, setOverlayService] = useConfig('overlay_service_instance', '');
    const [overlayOcrService, setOverlayOcrService] = useConfig('overlay_ocr_service', '');
    const [overlayModel, setOverlayModel] = useConfig('overlay_model', '');
    const [overlayTargetLanguage, setOverlayTargetLanguage] = useConfig('overlay_target_language', '');
    const [overlayOpacity, setOverlayOpacity] = useConfig('overlay_opacity', 0.85);
    const [overlayFontScale, setOverlayFontScale] = useConfig('overlay_font_scale', 1);
    const [overlayConcurrency, setOverlayConcurrency] = useConfig('overlay_max_concurrency', 3);
    const [overlayTheme, setOverlayTheme] = useConfig('overlay_theme', 'auto');
    const [overlayRefreshHotkey] = useConfig('hotkey_overlay_refresh', '');
    const [instanceNames, setInstanceNames] = useState({});
    const [overlayServiceConfig, setOverlayServiceConfig] = useState(null);
    const [overlayModelList, setOverlayModelList] = useState([]);
    const [fetchingOverlayModels, setFetchingOverlayModels] = useState(false);
    const [overlayModelError, setOverlayModelError] = useState('');
    const { t } = useTranslation();
    const navigate = useNavigate();

    const overlayOcrOptions = recognizeServiceInstanceList?.length ? recognizeServiceInstanceList : ['system'];
    const effectiveOverlayOcrService = overlayOcrService || overlayOcrOptions[0] || 'system';
    const effectiveOverlayService = overlayService || (translateServiceInstanceList ?? [])[0] || '';
    const overlayServiceName = effectiveOverlayService.split('@')[0];
    const overlayModelVisible =
        overlayServiceConfig !== null &&
        overlayServiceConfig.service !== 'azure' &&
        (overlayServiceName === 'openai' || overlayServiceConfig.service === 'openai');

    useEffect(() => {
        let disposed = false;
        (async () => {
            const names = {};
            for (const instanceKey of translateServiceInstanceList ?? []) {
                const instanceConfig = (await store.get(instanceKey)) ?? {};
                names[instanceKey] = instanceConfig.instanceName || instanceKey.split('@')[0];
            }
            for (const instanceKey of recognizeServiceInstanceList ?? []) {
                const instanceConfig = (await store.get(instanceKey)) ?? {};
                const serviceName = getServiceName(instanceKey);
                let serviceDisplay = serviceName;
                if (getServiceSouceType(instanceKey) === ServiceSourceType.PLUGIN) {
                    try {
                        const info = JSON.parse(
                            await readTextFile(`plugins/recognize/${serviceName}/info.json`, {
                                dir: BaseDirectory.AppConfig,
                            })
                        );
                        serviceDisplay = info.display || serviceName;
                    } catch {
                        // Keep the plugin id as a stable fallback if its metadata is unavailable.
                    }
                } else {
                    serviceDisplay = t(`services.recognize.${serviceName}.title`);
                    if (serviceDisplay === `services.recognize.${serviceName}.title`) {
                        serviceDisplay = serviceName;
                    }
                }
                names[instanceKey] = instanceConfig.instanceName || serviceDisplay;
            }
            if (!disposed) {
                setInstanceNames(names);
            }
        })();
        return () => {
            disposed = true;
        };
    }, [translateServiceInstanceList, recognizeServiceInstanceList, t]);

    useEffect(() => {
        let disposed = false;
        (async () => {
            const config = effectiveOverlayService ? (await store.get(effectiveOverlayService)) ?? {} : {};
            if (!disposed) {
                setOverlayServiceConfig(config);
                setOverlayModelList(Array.isArray(config.modelList) ? config.modelList : []);
                setOverlayModelError('');
            }
        })();
        return () => {
            disposed = true;
        };
    }, [effectiveOverlayService, translateServiceInstanceList]);

    const fetchOverlayModels = async () => {
        const config = overlayServiceConfig ?? {};
        if (!config.requestPath || !config.apiKey) {
            setOverlayModelError(t('config.translate.overlay_model_need_config'));
            return;
        }
        setFetchingOverlayModels(true);
        setOverlayModelError('');
        try {
            const res = await httpFetch(modelsUrlFrom(config.requestPath), {
                method: 'GET',
                headers: {
                    Authorization: `Bearer ${config.apiKey}`,
                },
                timeout: 15,
            });
            if (!res.ok) {
                throw new Error(`HTTP ${res.status}`);
            }
            const data = res.data ?? {};
            const rawList = Array.isArray(data.data) ? data.data : Array.isArray(data.models) ? data.models : [];
            const list = rawList
                .map((item) => (typeof item === 'string' ? item : item?.id ?? item?.name))
                .filter((item) => typeof item === 'string' && item !== '');
            if (list.length === 0) {
                throw new Error(t('config.translate.overlay_model_empty'));
            }
            setOverlayModelList(list);
        } catch (e) {
            setOverlayModelError(e?.toString?.() ?? String(e));
        } finally {
            setFetchingOverlayModels(false);
        }
    };

    if (osType !== 'Windows_NT') {
        return (
            <Card>
                <CardBody>
                    <p className='text-sm text-default-500'>{t('config.translate.overlay_only_windows')}</p>
                </CardBody>
            </Card>
        );
    }

    return (
        <>
            <Card className='mb-[10px]'>
                <CardBody>
                    <div className='config-item'>
                        <h3 className='my-auto mx-0'>{t('config.translate.overlay_service')}</h3>
                        {overlayService !== null && (
                            <Dropdown>
                                <DropdownTrigger>
                                    <Button
                                        variant='bordered'
                                        className='max-w-[50%]'
                                    >
                                        {overlayService === ''
                                            ? t('config.translate.overlay_service_follow')
                                            : instanceNames[overlayService] || overlayService}
                                    </Button>
                                </DropdownTrigger>
                                <DropdownMenu
                                    aria-label='overlay service'
                                    className='max-h-[50vh] overflow-y-auto'
                                    onAction={(key) => {
                                        setOverlayService(key === 'follow' ? '' : key);
                                        setOverlayModel('');
                                        setOverlayModelList([]);
                                        setOverlayModelError('');
                                    }}
                                >
                                    <DropdownItem key='follow'>
                                        {t('config.translate.overlay_service_follow')}
                                    </DropdownItem>
                                    {(translateServiceInstanceList ?? []).map((instanceKey) => (
                                        <DropdownItem key={instanceKey}>
                                            {instanceNames[instanceKey] || instanceKey}
                                        </DropdownItem>
                                    ))}
                                </DropdownMenu>
                            </Dropdown>
                        )}
                    </div>
                    <div className='config-item items-start'>
                        <h3 className='my-auto mx-0'>{t('config.translate.overlay_ocr_service')}</h3>
                        {overlayOcrService !== null && (
                            <div className='w-[320px] max-w-full'>
                                <Dropdown className='w-full'>
                                    <DropdownTrigger>
                                        <Button
                                            variant='bordered'
                                            className='w-full'
                                        >
                                            {instanceNames[effectiveOverlayOcrService] || effectiveOverlayOcrService}
                                        </Button>
                                    </DropdownTrigger>
                                    <DropdownMenu
                                        aria-label='overlay OCR service'
                                        className='max-h-[50vh] overflow-y-auto'
                                        onAction={(key) => setOverlayOcrService(String(key))}
                                    >
                                        {overlayOcrOptions.map((instanceKey) => (
                                            <DropdownItem key={instanceKey}>
                                                {instanceNames[instanceKey] || getServiceName(instanceKey)}
                                            </DropdownItem>
                                        ))}
                                    </DropdownMenu>
                                </Dropdown>
                                <p className='mt-1 text-[11px] text-default-500'>
                                    {t('config.translate.overlay_ocr_service_hint')}
                                </p>
                            </div>
                        )}
                    </div>
                    {overlayModelVisible && (
                        <div className='config-item'>
                            <h3 className='my-auto mx-0'>{t('config.translate.overlay_model')}</h3>
                            {overlayModel !== null && (
                                <div className='w-[320px] max-w-full'>
                                    <Input
                                        value={overlayModel}
                                        variant='bordered'
                                        placeholder={
                                            overlayServiceConfig?.model || t('config.translate.overlay_model_follow')
                                        }
                                        classNames={{
                                            base: 'w-full',
                                            mainWrapper: 'w-full',
                                        }}
                                        onValueChange={(value) => setOverlayModel(value)}
                                    />
                                    <p className='mt-1 text-[11px] text-default-500'>
                                        {t('config.translate.overlay_model_current')}:{' '}
                                        {overlayModel ||
                                            overlayServiceConfig?.model ||
                                            t('config.translate.overlay_model_follow')}
                                    </p>
                                    <div className='flex gap-2 mt-2'>
                                        <Dropdown className='flex-1'>
                                            <DropdownTrigger>
                                                <Button
                                                    variant='bordered'
                                                    className='w-full'
                                                    isDisabled={overlayModelList.length === 0}
                                                >
                                                    {t('config.translate.overlay_model_select')}
                                                </Button>
                                            </DropdownTrigger>
                                            <DropdownMenu
                                                aria-label='overlay model'
                                                className='max-h-[40vh] overflow-y-auto'
                                                onAction={(key) => setOverlayModel(key === 'follow' ? '' : key)}
                                            >
                                                <DropdownItem key='follow'>
                                                    {t('config.translate.overlay_model_follow')}
                                                </DropdownItem>
                                                {overlayModelList.map((model) => (
                                                    <DropdownItem
                                                        key={model}
                                                        isDisabled={NON_CHAT_MODEL.test(model)}
                                                    >
                                                        {model}
                                                        {NON_CHAT_MODEL.test(model) && (
                                                            <span className='ml-2 text-default-400'>
                                                                {t('services.translate.openai.non_chat_model')}
                                                            </span>
                                                        )}
                                                    </DropdownItem>
                                                ))}
                                            </DropdownMenu>
                                        </Dropdown>
                                        <Button
                                            className='flex-1'
                                            variant='bordered'
                                            isLoading={fetchingOverlayModels}
                                            onPress={fetchOverlayModels}
                                        >
                                            {t('config.translate.overlay_model_fetch')}
                                        </Button>
                                    </div>
                                    <p className='text-[11px] text-default-500'>
                                        {t('config.translate.overlay_model_hint')}
                                    </p>
                                    {overlayModelError !== '' && (
                                        <p className='text-[11px] text-red-500'>{overlayModelError}</p>
                                    )}
                                </div>
                            )}
                        </div>
                    )}
                    <div className='config-item'>
                        <h3 className='my-auto mx-0'>{t('config.translate.overlay_target_language')}</h3>
                        {overlayTargetLanguage !== null && (
                            <div className='w-[320px] max-w-full'>
                                <Dropdown className='w-full'>
                                    <DropdownTrigger>
                                        <Button
                                            variant='bordered'
                                            className='w-full'
                                        >
                                            {overlayTargetLanguage === ''
                                                ? t('config.translate.overlay_target_follow')
                                                : t(`languages.${overlayTargetLanguage}`)}
                                        </Button>
                                    </DropdownTrigger>
                                    <DropdownMenu
                                        aria-label='overlay target language'
                                        className='max-h-[50vh] overflow-y-auto'
                                        onAction={(key) => {
                                            setOverlayTargetLanguage(key === 'follow' ? '' : key);
                                        }}
                                    >
                                        <DropdownItem key='follow'>
                                            {t('config.translate.overlay_target_follow')}
                                        </DropdownItem>
                                        {languageList.map((item) => (
                                            <DropdownItem key={item}>{t(`languages.${item}`)}</DropdownItem>
                                        ))}
                                    </DropdownMenu>
                                </Dropdown>
                            </div>
                        )}
                    </div>
                </CardBody>
            </Card>
            <Card>
                <CardBody>
                    <div className='config-item'>
                        <h3 className='my-auto mx-0'>{t('config.translate.overlay_opacity')}</h3>
                        {overlayOpacity !== null && (
                            <Input
                                type='number'
                                variant='bordered'
                                min={0.3}
                                max={1}
                                step={0.05}
                                value={String(overlayOpacity)}
                                className='w-[120px] max-w-full'
                                onValueChange={(v) => {
                                    const value = parseFloat(v);
                                    if (Number.isNaN(value)) {
                                        setOverlayOpacity(0.85);
                                    } else {
                                        setOverlayOpacity(Math.min(1, Math.max(0.3, value)));
                                    }
                                }}
                            />
                        )}
                    </div>
                    <div className='config-item'>
                        <h3 className='my-auto mx-0'>{t('config.translate.overlay_theme')}</h3>
                        {overlayTheme !== null && (
                            <Dropdown>
                                <DropdownTrigger>
                                    <Button variant='bordered'>
                                        {t(
                                            `config.translate.overlay_theme_${
                                                ['auto', 'light', 'dark'].includes(overlayTheme) ? overlayTheme : 'auto'
                                            }`
                                        )}
                                    </Button>
                                </DropdownTrigger>
                                <DropdownMenu
                                    aria-label='overlay theme'
                                    onAction={(key) => setOverlayTheme(String(key))}
                                >
                                    <DropdownItem key='auto'>{t('config.translate.overlay_theme_auto')}</DropdownItem>
                                    <DropdownItem key='light'>{t('config.translate.overlay_theme_light')}</DropdownItem>
                                    <DropdownItem key='dark'>{t('config.translate.overlay_theme_dark')}</DropdownItem>
                                </DropdownMenu>
                            </Dropdown>
                        )}
                    </div>
                    <div className='config-item'>
                        <h3 className='my-auto mx-0'>{t('config.translate.overlay_font_scale')}</h3>
                        {overlayFontScale !== null && (
                            <Input
                                type='number'
                                variant='bordered'
                                min={0.5}
                                max={2}
                                step={0.1}
                                value={String(overlayFontScale)}
                                className='w-[120px] max-w-full'
                                onValueChange={(v) => {
                                    const value = parseFloat(v);
                                    if (Number.isNaN(value)) {
                                        setOverlayFontScale(1);
                                    } else {
                                        setOverlayFontScale(Math.min(2, Math.max(0.5, value)));
                                    }
                                }}
                            />
                        )}
                    </div>
                    <div className='config-item'>
                        <h3 className='my-auto mx-0'>{t('config.translate.overlay_concurrency')}</h3>
                        {overlayConcurrency !== null && (
                            <Input
                                type='number'
                                variant='bordered'
                                min={1}
                                max={10}
                                step={1}
                                value={String(overlayConcurrency)}
                                className='w-[120px] max-w-full'
                                onValueChange={(v) => {
                                    const value = parseInt(v);
                                    if (Number.isNaN(value)) {
                                        setOverlayConcurrency(3);
                                    } else {
                                        setOverlayConcurrency(Math.min(10, Math.max(1, value)));
                                    }
                                }}
                            />
                        )}
                    </div>
                    <div className='config-item'>
                        <h3 className='my-auto mx-0'>{t('config.translate.overlay_refresh_hotkey')}</h3>
                        <div className='flex w-[320px] max-w-full flex-wrap items-center gap-2'>
                            <Input
                                isReadOnly
                                variant='bordered'
                                className='w-full min-w-0'
                                value={overlayRefreshHotkey || ''}
                                placeholder={t('config.translate.overlay_hotkey_hint')}
                            />
                            <Button
                                variant='bordered'
                                className='shrink-0 whitespace-nowrap'
                                onPress={() => navigate('/hotkey')}
                            >
                                {t('config.translate.overlay_go_hotkey')}
                            </Button>
                        </div>
                    </div>
                    <p className='text-[11px] text-default-500'>{t('config.translate.overlay_only_windows')}</p>
                </CardBody>
            </Card>
        </>
    );
}
