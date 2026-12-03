import { INSTANCE_NAME_CONFIG_KEY } from '../../../utils/service_instance';
import { Button, Dropdown, DropdownItem, DropdownMenu, DropdownTrigger, Input, Switch } from '@nextui-org/react';
import { MdVisibility, MdVisibilityOff } from 'react-icons/md';
import { open } from '@tauri-apps/api/shell';
import React, { useState } from 'react';
import toast, { Toaster } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';

import { useToastStyle } from '../../../hooks';
import { useConfig } from '../../../hooks/useConfig';
import { Language, recognize } from './index';
import { DEFAULT_JOBS_API_URL, DEFAULT_JOBS_MODEL, isJobsEndpoint } from './utils';

const TEST_IMAGE =
    'iVBORw0KGgoAAAANSUhEUgAAADsAAAAeCAYAAACSRGY2AAAAAXNSR0IArs4c6QAAArNJREFUWEftl19IU1Ecxz+O5uQiNTCJkNj0ZWhkSOyh7CEy0CWZQQoTWYgvk17KFAdr9GBBYGb/qD0oUpgSCZViGkTRQ/hwEVOYIIhlMF8kUjbGZGPFdGtrGvcWzTa79/Gec+79fb7fc36/38nQ6/Xf+E+eDAV2mzqdns6WtDNRqYP5UQ71D8i2RoGVLdW/mqg4K6287G3sqHtEdYEP8clrdpZXYdCCxzWE/dkHjp5poXa/AMEVZodvU+ea2/Dn0n2NnK8wYsgVQAWEAng+TfHiZTddy75NI83LtdBRfSS2xruIONKNNftccs9sFPbLkpqcXUCmei1At2uO3YU6CKnR7AhDLDJ204bdH4u/tKSdjkodmvCrEKz6A2iE9fWEVhAftmF1JwBnmxm0msjPinzHH2A1U42GFcSJZYzGJCaodVhYnRqgZngUCmw8rStC419gzOnA7iuio8HG8b3wccTC2clIkFkWhppPkKcK4H7bTev7cWbDQ5kHcZxqorpQAO8M929dp+eHPgJtNXepNajh6wx9j+9E3BeoONBCc7mOnCx18rJxFDYGYmbwson85Sm67nXSB9SXO7loFPCIDzj2anwtdOPhTpxlueB+h7W3BzF+w6pM9F8wYxACTPc30jAfHTTR22ymeMP78HicEMkqPX8Ku5kAMV6Ba/VOKvQJu4GIkCzx5sYlWuOOxE8CphcsbBQxjBOFXeD5VQftiekr2aUnOc4qsNvV2W12ZuVlYx9irxWrO82zMXLqbFz5WseVqLNlOnKyU7DOhkP/qx2Uysf05BLFJVvQQf1uUxHdmIY9Fq5UxfW5wQCezxK9sbYKx+mTGPMi/fRW9cbSd4rUnyH71pP6KNIRKrDSGqXnDMXZ9PRNOmrF2USNtFotXq+XYDAoLV8Kz5DlrAKbwg7+KrTvuhRWXxXeDuUAAAAASUVORK5CYII=';

const MODEL_PRESETS = ['PP-OCRv5', 'PaddleOCR-VL-1.5', 'PaddleOCR-VL', 'PP-StructureV3'];

export function Config(props) {
    const { instanceKey, updateServiceList, onClose } = props;
    const { t } = useTranslation();
    const [config, setConfig] = useConfig(
        instanceKey,
        {
            [INSTANCE_NAME_CONFIG_KEY]: t('services.recognize.paddleocr_aistudio.title'),
            apiUrl: DEFAULT_JOBS_API_URL,
            model: DEFAULT_JOBS_MODEL,
            token: '',
            useDocOrientationClassify: false,
            useDocUnwarping: false,
            useTextlineOrientation: false,
        },
        { sync: false }
    );
    const [isLoading, setIsLoading] = useState(false);
    const [showToken, setShowToken] = useState(false);

    const toastStyle = useToastStyle();

    const updateConfig = (patch) => {
        setConfig({ ...config, ...patch });
    };

    const showModelField = config ? isJobsEndpoint(config.apiUrl) : false;

    return (
        config !== null && (
            <form
                onSubmit={(e) => {
                    e.preventDefault();
                    setIsLoading(true);
                    recognize(TEST_IMAGE, Language.auto, { config }).then(
                        () => {
                            setIsLoading(false);
                            setConfig(config, true);
                            updateServiceList(instanceKey);
                            onClose();
                        },
                        (e) => {
                            setIsLoading(false);
                            toast.error(t('config.service.test_failed') + e.toString(), { style: toastStyle });
                        }
                    );
                }}
            >
                <Toaster />
                <div className='config-item'>
                    <h3 className='my-auto'>{t('services.instance_name')}</h3>
                    <Input
                        variant='bordered'
                        classNames={{ base: 'w-full', mainWrapper: 'w-full' }}
                        value={config[INSTANCE_NAME_CONFIG_KEY]}
                        onValueChange={(value) => updateConfig({ [INSTANCE_NAME_CONFIG_KEY]: value })}
                    />
                </div>
                <div className='config-item'>
                    <h3 className='my-auto'>{t('services.recognize.paddleocr_aistudio.api_url')}</h3>
                    <Input
                        variant='bordered'
                        classNames={{ base: 'w-full', mainWrapper: 'w-full' }}
                        placeholder={t('services.recognize.paddleocr_aistudio.api_url_placeholder')}
                        value={config.apiUrl}
                        onValueChange={(value) => updateConfig({ apiUrl: value })}
                    />
                </div>
                {showModelField && (
                    <div className='config-item'>
                        <h3 className='my-auto'>{t('services.recognize.paddleocr_aistudio.model')}</h3>
                        <div className='w-full flex gap-2'>
                            <Input
                                variant='bordered'
                                classNames={{ base: 'w-full', mainWrapper: 'w-full' }}
                                placeholder={DEFAULT_JOBS_MODEL}
                                value={config.model ?? DEFAULT_JOBS_MODEL}
                                onValueChange={(value) => updateConfig({ model: value })}
                            />
                            <Dropdown>
                                <DropdownTrigger>
                                    <Button variant='bordered'>{t('services.recognize.paddleocr_aistudio.model_select')}</Button>
                                </DropdownTrigger>
                                <DropdownMenu
                                    aria-label='paddleocr model presets'
                                    onAction={(key) => updateConfig({ model: String(key) })}
                                >
                                    {MODEL_PRESETS.map((preset) => (
                                        <DropdownItem key={preset}>{preset}</DropdownItem>
                                    ))}
                                </DropdownMenu>
                            </Dropdown>
                        </div>
                    </div>
                )}
                <div className='config-item'>
                    <h3 className='my-auto'>{t('services.recognize.paddleocr_aistudio.token')}</h3>
                    <Input
                        variant='bordered'
                        classNames={{ base: 'w-full', mainWrapper: 'w-full' }}
                        type={showToken ? 'text' : 'password'}
                        value={config.token}
                        onValueChange={(value) => updateConfig({ token: value })}
                        endContent={
                            <Button
                                isIconOnly
                                size='sm'
                                type='button'
                                variant='light'
                                aria-label={
                                    showToken
                                        ? t('services.translate.openai.hide_key')
                                        : t('services.translate.openai.show_key')
                                }
                                title={
                                    showToken
                                        ? t('services.translate.openai.hide_key')
                                        : t('services.translate.openai.show_key')
                                }
                                onPress={() => setShowToken((value) => !value)}
                            >
                                {showToken ? <MdVisibilityOff size={18} /> : <MdVisibility size={18} />}
                            </Button>
                        }
                    />
                </div>
                <div className='config-item'>
                    <h3 className='my-auto'>{t('services.recognize.paddleocr_aistudio.use_doc_orientation_classify')}</h3>
                    <Switch
                        isSelected={config.useDocOrientationClassify ?? false}
                        onValueChange={(value) => updateConfig({ useDocOrientationClassify: value })}
                    />
                </div>
                <div className='config-item'>
                    <h3 className='my-auto'>{t('services.recognize.paddleocr_aistudio.use_doc_unwarping')}</h3>
                    <Switch
                        isSelected={config.useDocUnwarping ?? false}
                        onValueChange={(value) => updateConfig({ useDocUnwarping: value })}
                    />
                </div>
                <div className='config-item'>
                    <h3 className='my-auto'>{t('services.recognize.paddleocr_aistudio.use_textline_orientation')}</h3>
                    <Switch
                        isSelected={config.useTextlineOrientation ?? false}
                        onValueChange={(value) => updateConfig({ useTextlineOrientation: value })}
                    />
                </div>
                <div className='config-item'>
                    <h3 className='my-auto'>{t('services.help')}</h3>
                    <Button
                        onPress={() => {
                            open('https://ai.baidu.com/ai-doc/AISTUDIO/slmkadt9z');
                        }}
                    >
                        {t('services.help')}
                    </Button>
                </div>
                <Button
                    type='submit'
                    isLoading={isLoading}
                    color='primary'
                    fullWidth
                >
                    {t('common.save')}
                </Button>
            </form>
        )
    );
}
