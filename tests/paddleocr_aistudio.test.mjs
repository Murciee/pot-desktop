import test from 'node:test';
import assert from 'node:assert/strict';

import {
    base64ToUint8Array,
    buildAuthHeader,
    buildJobsOptionalPayload,
    buildRequestPayload,
    DEFAULT_JOBS_API_URL,
    detectEndpointKind,
    extractRecognizeText,
    extractRecognizeTextFromJsonl,
    isJobsEndpoint,
    normalizeApiUrl,
    orderOcrLines,
    stripDataUrlPrefix,
} from '../src/services/recognize/paddleocr_aistudio/utils.js';

test('normalizeApiUrl trims spaces, strips trailing slash, and prepends https scheme', () => {
    assert.equal(
        normalizeApiUrl('  https://abc123.aistudio-app.com/ocr/  '),
        'https://abc123.aistudio-app.com/ocr'
    );
    assert.equal(
        normalizeApiUrl('abc123.aistudio-app.com/layout-parsing///'),
        'https://abc123.aistudio-app.com/layout-parsing'
    );
    assert.equal(
        normalizeApiUrl('http://localhost:8080/ocr/'),
        'http://localhost:8080/ocr'
    );
    assert.throws(() => normalizeApiUrl('   '), /API URL is required/);
});

test('buildAuthHeader chooses bearer for v2 jobs API, token for sync APIs, and preserves explicit schemes', () => {
    assert.equal(buildAuthHeader('my-secret-token', 'https://x.aistudio-app.com/ocr'), 'token my-secret-token');
    assert.equal(buildAuthHeader('my-secret-token', DEFAULT_JOBS_API_URL), 'bearer my-secret-token');
    assert.equal(buildAuthHeader('  token my-secret-token  ', DEFAULT_JOBS_API_URL), 'token my-secret-token');
    assert.equal(buildAuthHeader('Bearer my-secret-token', 'https://x.aistudio-app.com/ocr'), 'Bearer my-secret-token');
    assert.throws(() => buildAuthHeader(''), /Access Token is required/);
});

test('stripDataUrlPrefix and base64ToUint8Array decode raw and data-URI base64', () => {
    assert.equal(stripDataUrlPrefix('data:image/png;base64,QUJDRA=='), 'QUJDRA==');
    assert.equal(stripDataUrlPrefix('  QUJDRA==  '), 'QUJDRA==');
    assert.deepEqual(Array.from(base64ToUint8Array('data:image/png;base64,QUJDRA==')), [65, 66, 67, 68]);
});

test('detectEndpointKind identifies jobs-v2, ocr, layout-parsing, and generic pipelines', () => {
    assert.equal(detectEndpointKind(DEFAULT_JOBS_API_URL), 'jobs-v2');
    assert.equal(isJobsEndpoint(DEFAULT_JOBS_API_URL), true);
    assert.equal(detectEndpointKind('https://x.aistudio-app.com/ocr'), 'ocr');
    assert.equal(isJobsEndpoint('https://x.aistudio-app.com/ocr'), false);
    assert.equal(detectEndpointKind('https://x.aistudio-app.com/layout-parsing'), 'layout-parsing');
    assert.equal(detectEndpointKind('https://x.aistudio-app.com/formula-recognition'), 'generic');
});

test('buildJobsOptionalPayload includes useTextlineOrientation only for PP-OCR models', () => {
    assert.deepEqual(
        buildJobsOptionalPayload('PP-OCRv5', {
            useDocOrientationClassify: false,
            useDocUnwarping: true,
            useTextlineOrientation: true,
        }),
        {
            useDocOrientationClassify: false,
            useDocUnwarping: true,
            useTextlineOrientation: true,
        }
    );

    assert.deepEqual(
        buildJobsOptionalPayload('PaddleOCR-VL-1.5', {
            useDocOrientationClassify: true,
            useDocUnwarping: false,
            useTextlineOrientation: true,
        }),
        {
            useDocOrientationClassify: true,
            useDocUnwarping: false,
        }
    );
});

test('buildRequestPayload adapts options per endpoint and supports minimal fallback', () => {
    assert.deepEqual(
        buildRequestPayload('data:image/png;base64,AAA', 'https://x.aistudio-app.com/ocr', {
            useDocOrientationClassify: true,
            useDocUnwarping: false,
            useTextlineOrientation: true,
        }),
        {
            file: 'AAA',
            fileType: 1,
            useDocOrientationClassify: true,
            useDocUnwarping: false,
            useTextlineOrientation: true,
        }
    );

    assert.deepEqual(
        buildRequestPayload('AAA', 'https://x.aistudio-app.com/layout-parsing', {}),
        {
            file: 'AAA',
            fileType: 1,
            useDocOrientationClassify: false,
            useDocUnwarping: false,
            useChartRecognition: false,
        }
    );

    assert.deepEqual(
        buildRequestPayload('AAA', 'https://x.aistudio-app.com/custom-pipeline', {}),
        {
            file: 'AAA',
            fileType: 1,
        }
    );

    assert.deepEqual(
        buildRequestPayload('AAA', 'https://x.aistudio-app.com/ocr', { useDocUnwarping: true }, { minimal: true }),
        {
            file: 'AAA',
            fileType: 1,
        }
    );
});

test('extractRecognizeText parses PP-OCRv5 ocrResults payload', () => {
    const response = {
        errorCode: 0,
        errorMsg: 'Success',
        result: {
            ocrResults: [
                {
                    prunedResult: {
                        rec_texts: ['Hello', '世界', '  '],
                        rec_scores: [0.99, 0.98, 0.1],
                    },
                },
            ],
        },
    };
    assert.equal(extractRecognizeText(response), 'Hello\n世界');
});

test('extractRecognizeText parses PaddleOCR-VL / PP-StructureV3 layoutParsingResults payload', () => {
    const markdownResponse = {
        errorCode: 0,
        result: {
            layoutParsingResults: [
                {
                    markdown: {
                        text: '# Title\n\nParagraph text',
                    },
                    prunedResult: {
                        parsing_res_list: [{ block_content: 'fallback' }],
                    },
                },
            ],
        },
    };
    assert.equal(extractRecognizeText(markdownResponse), '# Title\n\nParagraph text');

    const blockFallbackResponse = {
        errorCode: 0,
        result: {
            layoutParsingResults: [
                {
                    markdown: { text: '' },
                    prunedResult: {
                        parsing_res_list: [
                            { block_content: 'Line 1' },
                            { block_content: 'Line 2' },
                        ],
                    },
                },
            ],
        },
    };
    assert.equal(extractRecognizeText(blockFallbackResponse), 'Line 1\nLine 2');
});

test('extractRecognizeTextFromJsonl parses single-line and multi-line JSONL job outputs', () => {
    const singleLine = JSON.stringify({
        errorCode: 0,
        result: { ocrResults: [{ prunedResult: { rec_texts: ['mod'] } }] },
    });
    assert.equal(extractRecognizeTextFromJsonl(singleLine), 'mod');

    const multiLine = [
        JSON.stringify({ errorCode: 0, result: { ocrResults: [{ prunedResult: { rec_texts: ['Page 1'] } }] } }),
        JSON.stringify({ errorCode: 0, result: { ocrResults: [{ prunedResult: { rec_texts: ['Page 2'] } }] } }),
    ].join('\n');
    assert.equal(extractRecognizeTextFromJsonl(multiLine), 'Page 1\n\nPage 2');
});

test('extractRecognizeText reorders vertical Japanese columns right-to-left using rec_boxes', () => {
    const response = {
        errorCode: 0,
        errorMsg: 'Success',
        result: {
            ocrResults: [
                {
                    prunedResult: {
                        rec_texts: ['会長', 'することになた', '梅と相互愛撫', 'なんやかんやあて'],
                        rec_boxes: [
                            [93, 56, 142, 136],
                            [135, 56, 181, 316],
                            [177, 57, 221, 268],
                            [218, 56, 264, 347],
                        ],
                    },
                },
            ],
        },
    };
    assert.equal(
        extractRecognizeText(response),
        'なんやかんやあて\n梅と相互愛撫\nすることになた\n会長'
    );
});

test('orderOcrLines keeps split vertical columns top-to-bottom and separates upper/lower bands', () => {
    const texts = ['左列下', '左列上', '右列', '下面左', '下面右'];
    const boxes = [
        [40, 150, 80, 260],
        [42, 20, 82, 130],
        [120, 20, 160, 220],
        [50, 340, 90, 480],
        [130, 340, 170, 480],
    ];
    assert.deepEqual(orderOcrLines(texts, boxes), ['右列', '左列上', '左列下', '下面右', '下面左']);

    const horizTexts = ['第一行', '第二行'];
    const horizBoxes = [
        [10, 10, 220, 40],
        [10, 60, 220, 90],
    ];
    assert.deepEqual(orderOcrLines(horizTexts, horizBoxes), ['第一行', '第二行']);

    const polyTexts = ['左文', '右文'];
    const polys = [
        [
            [20, 10],
            [60, 10],
            [60, 120],
            [20, 120],
        ],
        [
            [100, 10],
            [140, 10],
            [140, 120],
            [100, 120],
        ],
    ];
    assert.deepEqual(orderOcrLines(polyTexts, null, polys), ['右文', '左文']);
});

test('orderOcrLines transposes tightly-packed vertical Japanese grids mis-grouped horizontally by PP-OCRv5', () => {
    const texts = ['バ戻帰トせ', 'レっつキ', 'ちてたは先', 'やきばさ生', 'いたかっ：', 'まらりき', 'です°'];
    const boxes = [
        [8, 5, 208, 51],
        [8, 44, 169, 90],
        [8, 82, 209, 131],
        [13, 124, 208, 167],
        [8, 162, 203, 205],
        [10, 204, 167, 244],
        [83, 240, 133, 342],
    ];
    assert.deepEqual(orderOcrLines(texts, boxes), [
        'せ先生：',
        'トキはさっき',
        '帰つたばかりです°',
        '戻ってきたら',
        'バレちやいま',
    ]);

    // Also works when intermediate rows were missed and the vertical tail sits lower down
    const gappedTexts = ['バ戻帰トせ', 'レっっキ', 'ちてたは先', 'やきばさ生', 'です。'];
    const gappedBoxes = [
        [8, 5, 208, 51],
        [8, 44, 169, 90],
        [8, 82, 209, 131],
        [13, 124, 208, 167],
        [83, 240, 133, 342],
    ];
    assert.deepEqual(orderOcrLines(gappedTexts, gappedBoxes), [
        'せ先生',
        'トキはさ',
        '帰ったばです。',
        '戻ってき',
        'バレちや',
    ]);

    // Also works without any vertical tail box
    const noTailTexts = ['バ戻帰トせ', 'レっつキ', 'ちてたは先', 'やきばさ生', 'いたかっ…', 'まらりき'];
    const noTailBoxes = boxes.slice(0, 6);
    assert.deepEqual(orderOcrLines(noTailTexts, noTailBoxes), [
        'せ先生…',
        'トキはさっき',
        '帰つたばかり',
        '戻ってきたら',
        'バレちやいま',
    ]);

    // Also merges a side-adjacent vertical column alongside the horizontal grid
    const sideTexts = ['戻帰トせ', 'っつキ', 'てたは先', 'きばさ生', 'バレちゃいます'];
    const sideBoxes = [
        [48, 5, 208, 51],
        [48, 44, 169, 90],
        [48, 82, 209, 131],
        [52, 124, 208, 167],
        [8, 5, 46, 240],
    ];
    assert.deepEqual(orderOcrLines(sideTexts, sideBoxes), [
        'せ先生',
        'トキはさ',
        '帰つたば',
        '戻ってき',
        'バレちゃいます',
    ]);
});

test('orderOcrLines does not transpose genuine tight horizontal Japanese or Chinese paragraphs', () => {
    const horizJaTexts = ['先生、今す', 'ぐトキが帰', 'ってきたば', 'かりなので', 'バレます。'];
    const horizJaBoxes = [
        [10, 10, 210, 50],
        [10, 52, 210, 92],
        [10, 94, 210, 134],
        [10, 136, 210, 176],
        [10, 178, 210, 218],
    ];
    assert.deepEqual(orderOcrLines(horizJaTexts, horizJaBoxes), horizJaTexts);

    const horizZhTexts = ['今天天气真', '好我们一起', '去公园散步', '吧非常开心'];
    const horizZhBoxes = [
        [10, 10, 210, 50],
        [10, 52, 210, 92],
        [10, 94, 210, 134],
        [10, 136, 210, 176],
    ];
    assert.deepEqual(orderOcrLines(horizZhTexts, horizZhBoxes), horizZhTexts);
});

test('extractRecognizeText prefers single-newline vertical_text blocks from PaddleOCR-VL-1.5', () => {
    const vlVerticalResponse = {
        errorCode: 0,
        result: {
            layoutParsingResults: [
                {
                    markdown: {
                        text: 'せ、先生…\n\nトキはさっき\n\n帰ったばかりです。',
                    },
                    prunedResult: {
                        parsing_res_list: [
                            {
                                block_label: 'vertical_text',
                                block_content: 'せ、先生…\nトキはさっき\n帰ったばかりです。',
                            },
                        ],
                    },
                },
            ],
        },
    };
    assert.equal(
        extractRecognizeText(vlVerticalResponse),
        'せ、先生…\nトキはさっき\n帰ったばかりです。'
    );
});

test('extractRecognizeText handles empty valid results and surfaces API errors', () => {
    assert.equal(
        extractRecognizeText({
            errorCode: 0,
            result: { ocrResults: [{ prunedResult: { rec_texts: [] } }] },
        }),
        ''
    );

    assert.throws(
        () =>
            extractRecognizeText({
                errorCode: 401,
                errorMsg: 'Invalid token',
            }),
        /PaddleOCR API Error \(401\): Invalid token/
    );

    assert.throws(() => extractRecognizeText({ unexpected: true }), /unexpected/);
});
