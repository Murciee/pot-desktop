const DATA_URL_PREFIX = /^data:[^;]+;base64,/i;
const EXPLICIT_AUTH_SCHEME = /^(token|bearer)\s+/i;
const CJK_OR_KANA = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/;

export const DEFAULT_JOBS_API_URL = 'https://paddleocr.aistudio-app.com/api/v2/ocr/jobs';
export const DEFAULT_JOBS_MODEL = 'PP-OCRv5';

export function stripDataUrlPrefix(base64) {
    return String(base64 ?? '')
        .trim()
        .replace(DATA_URL_PREFIX, '');
}

export function base64ToUint8Array(base64) {
    const clean = stripDataUrlPrefix(base64);
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

export function normalizeApiUrl(input) {
    let raw = String(input ?? '').trim();
    if (!raw) {
        throw new Error('API URL is required');
    }
    if (!/^https?:\/\//i.test(raw)) {
        raw = `https://${raw}`;
    }
    return raw.replace(/\/+$/, '');
}

export function detectEndpointKind(apiUrl) {
    let pathname = '';
    try {
        pathname = new URL(apiUrl).pathname.replace(/\/+$/, '').toLowerCase();
    } catch {
        pathname = String(apiUrl ?? '')
            .replace(/\/+$/, '')
            .toLowerCase();
    }

    if (pathname.endsWith('/ocr/jobs') || pathname.includes('/api/v2/ocr/jobs')) {
        return 'jobs-v2';
    }
    if (pathname.endsWith('/layout-parsing')) {
        return 'layout-parsing';
    }
    if (pathname.endsWith('/ocr')) {
        return 'ocr';
    }
    return 'generic';
}

export function isJobsEndpoint(apiUrl) {
    return detectEndpointKind(apiUrl) === 'jobs-v2';
}

export function buildAuthHeader(token, apiUrl = '') {
    const raw = String(token ?? '').trim();
    if (!raw) {
        throw new Error('Access Token is required');
    }
    if (EXPLICIT_AUTH_SCHEME.test(raw)) {
        return raw;
    }
    const scheme = isJobsEndpoint(apiUrl) ? 'bearer' : 'token';
    return `${scheme} ${raw}`;
}

export function buildJobsOptionalPayload(model, options = {}) {
    const payload = {
        useDocOrientationClassify: Boolean(options.useDocOrientationClassify),
        useDocUnwarping: Boolean(options.useDocUnwarping),
    };

    const normalizedModel = String(model ?? DEFAULT_JOBS_MODEL).trim().toLowerCase();
    if (normalizedModel.includes('pp-ocr')) {
        payload.useTextlineOrientation = Boolean(options.useTextlineOrientation);
    }
    return payload;
}

export function buildRequestPayload(base64, apiUrl, options = {}, { minimal = false } = {}) {
    const payload = {
        file: stripDataUrlPrefix(base64),
        fileType: 1,
    };

    if (minimal) {
        return payload;
    }

    const kind = detectEndpointKind(apiUrl);
    if (kind === 'ocr') {
        payload.useDocOrientationClassify = Boolean(options.useDocOrientationClassify);
        payload.useDocUnwarping = Boolean(options.useDocUnwarping);
        payload.useTextlineOrientation = Boolean(options.useTextlineOrientation);
        return payload;
    }

    if (kind === 'layout-parsing') {
        payload.useDocOrientationClassify = Boolean(options.useDocOrientationClassify);
        payload.useDocUnwarping = Boolean(options.useDocUnwarping);
        payload.useChartRecognition = Boolean(options.useChartRecognition);
        return payload;
    }

    if (options.useDocOrientationClassify) {
        payload.useDocOrientationClassify = true;
    }
    if (options.useDocUnwarping) {
        payload.useDocUnwarping = true;
    }
    if (options.useTextlineOrientation) {
        payload.useTextlineOrientation = true;
    }
    return payload;
}

function joinStringList(list) {
    if (!Array.isArray(list)) {
        return '';
    }
    return list
        .map((line) => (typeof line === 'string' ? line.trim() : ''))
        .filter((line) => line !== '')
        .join('\n');
}

function parseBoxRect(box, poly) {
    if (Array.isArray(box) && box.length >= 4) {
        const nums = box.slice(0, 4).map(Number);
        if (nums.every(Number.isFinite)) {
            const x = Math.min(nums[0], nums[2]);
            const y = Math.min(nums[1], nums[3]);
            const w = Math.abs(nums[2] - nums[0]);
            const h = Math.abs(nums[3] - nums[1]);
            if (w > 0 && h > 0) {
                return { x, y, w, h, cx: x + w / 2, cy: y + h / 2 };
            }
        }
    }

    if (Array.isArray(poly) && poly.length >= 4) {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const pt of poly) {
            if (!Array.isArray(pt) || pt.length < 2) {
                return null;
            }
            const px = Number(pt[0]);
            const py = Number(pt[1]);
            if (!Number.isFinite(px) || !Number.isFinite(py)) {
                return null;
            }
            if (px < minX) minX = px;
            if (py < minY) minY = py;
            if (px > maxX) maxX = px;
            if (py > maxY) maxY = py;
        }
        const w = maxX - minX;
        const h = maxY - minY;
        if (w > 0 && h > 0) {
            return { x: minX, y: minY, w, h, cx: minX + w / 2, cy: minY + h / 2 };
        }
    }

    return null;
}

function medianValue(values) {
    if (values.length === 0) {
        return 0;
    }
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export function orderOcrLines(texts, boxes = null, polys = null) {
    if (!Array.isArray(texts)) {
        return [];
    }

    const entries = [];
    for (let i = 0; i < texts.length; i += 1) {
        const text = typeof texts[i] === 'string' ? texts[i].trim() : '';
        if (!text) {
            continue;
        }
        const rect = parseBoxRect(boxes?.[i], polys?.[i]);
        entries.push({ text, index: i, rect });
    }

    if (entries.length < 2 || entries.some((entry) => !entry.rect)) {
        return entries.map((entry) => entry.text);
    }

    let verticalCount = 0;
    let horizontalCount = 0;
    let hasCjk = false;

    for (const entry of entries) {
        if (CJK_OR_KANA.test(entry.text)) {
            hasCjk = true;
        }
        const charCount = entry.text.replace(/\s+/g, '').length;
        if (charCount < 2) {
            continue;
        }
        if (entry.rect.h > entry.rect.w * 1.35) {
            verticalCount += 1;
        } else if (entry.rect.w > entry.rect.h * 1.35) {
            horizontalCount += 1;
        }
    }

    const isVerticalRtl = hasCjk && verticalCount > 0 && verticalCount >= horizontalCount;
    if (!isVerticalRtl) {
        return entries.map((entry) => entry.text);
    }

    const medianW = Math.max(1, medianValue(entries.map((entry) => entry.rect.w)));
    const byTop = [...entries].sort((a, b) => a.rect.y - b.rect.y || b.rect.cx - a.rect.cx);

    const bands = [];
    for (const entry of byTop) {
        const current = bands[bands.length - 1];
        if (current && entry.rect.y <= current.maxY + medianW * 0.25) {
            current.items.push(entry);
            current.maxY = Math.max(current.maxY, entry.rect.y + entry.rect.h);
        } else {
            bands.push({
                items: [entry],
                maxY: entry.rect.y + entry.rect.h,
            });
        }
    }

    const ordered = [];
    for (const band of bands) {
        const byRight = [...band.items].sort((a, b) => b.rect.cx - a.rect.cx || a.rect.y - b.rect.y);
        const columns = [];

        for (const entry of byRight) {
            let target = null;
            for (const col of columns) {
                const overlap =
                    Math.min(col.maxX, entry.rect.x + entry.rect.w) - Math.max(col.minX, entry.rect.x);
                const minWidth = Math.min(col.maxX - col.minX, entry.rect.w);
                if (
                    minWidth > 0 &&
                    (overlap / minWidth >= 0.35 || Math.abs(entry.rect.cx - col.cx) <= minWidth * 0.45)
                ) {
                    target = col;
                    break;
                }
            }
            if (target) {
                target.items.push(entry);
                target.minX = Math.min(target.minX, entry.rect.x);
                target.maxX = Math.max(target.maxX, entry.rect.x + entry.rect.w);
                target.cx = (target.minX + target.maxX) / 2;
            } else {
                columns.push({
                    items: [entry],
                    minX: entry.rect.x,
                    maxX: entry.rect.x + entry.rect.w,
                    cx: entry.rect.cx,
                });
            }
        }

        columns.sort((a, b) => b.cx - a.cx);
        for (const col of columns) {
            col.items.sort((a, b) => a.rect.y - b.rect.y || a.index - b.index);
            for (const item of col.items) {
                ordered.push(item.text);
            }
        }
    }

    return ordered;
}

function joinOcrNode(node) {
    if (!node || typeof node !== 'object' || !Array.isArray(node.rec_texts)) {
        return null;
    }
    const ordered = orderOcrLines(node.rec_texts, node.rec_boxes, node.rec_polys ?? node.dt_polys);
    return ordered.join('\n');
}

function extractOcrResultItem(item) {
    if (!item || typeof item !== 'object') {
        return '';
    }
    const nodes = [item.prunedResult, item, item.prunedResult?.overall_ocr_res];
    for (const node of nodes) {
        const text = joinOcrNode(node);
        if (text !== null) {
            return text;
        }
    }
    return '';
}

function extractLayoutParsingItem(item) {
    if (!item || typeof item !== 'object') {
        return '';
    }
    if (typeof item.markdown?.text === 'string' && item.markdown.text.trim() !== '') {
        return item.markdown.text.trim();
    }
    if (Array.isArray(item.prunedResult?.parsing_res_list)) {
        return joinStringList(item.prunedResult.parsing_res_list.map((block) => block?.block_content));
    }
    const ocrFallback = joinOcrNode(item.prunedResult?.overall_ocr_res);
    if (ocrFallback !== null) {
        return ocrFallback;
    }
    return '';
}

function extractFormulaResultItem(item) {
    if (!item || typeof item !== 'object') {
        return '';
    }
    if (typeof item.prunedResult?.rec_formula === 'string') {
        return item.prunedResult.rec_formula.trim();
    }
    if (Array.isArray(item.prunedResult?.formula_res_list)) {
        return joinStringList(item.prunedResult.formula_res_list.map((entry) => entry?.rec_formula));
    }
    return '';
}

function extractTableResultItem(item) {
    if (!item || typeof item !== 'object') {
        return '';
    }
    if (typeof item.prunedResult?.pred_html === 'string') {
        return item.prunedResult.pred_html.trim();
    }
    if (Array.isArray(item.prunedResult?.table_res_list)) {
        return joinStringList(item.prunedResult.table_res_list.map((entry) => entry?.pred_html));
    }
    return '';
}

export function extractRecognizeText(responseData) {
    if (!responseData || typeof responseData !== 'object') {
        throw new Error(JSON.stringify(responseData));
    }

    if (typeof responseData.errorCode === 'number' && responseData.errorCode !== 0) {
        const msg = responseData.errorMsg || JSON.stringify(responseData);
        throw new Error(`PaddleOCR API Error (${responseData.errorCode}): ${msg}`);
    }

    const result = responseData.result ?? responseData;
    if (!result || typeof result !== 'object') {
        throw new Error(JSON.stringify(responseData));
    }

    if (Array.isArray(result.ocrResults)) {
        return result.ocrResults
            .map(extractOcrResultItem)
            .filter((page) => page !== '')
            .join('\n\n')
            .trim();
    }

    if (Array.isArray(result.layoutParsingResults)) {
        return result.layoutParsingResults
            .map(extractLayoutParsingItem)
            .filter((page) => page !== '')
            .join('\n\n')
            .trim();
    }

    if (Array.isArray(result.formulaRecResults)) {
        return result.formulaRecResults
            .map(extractFormulaResultItem)
            .filter((page) => page !== '')
            .join('\n\n')
            .trim();
    }

    if (Array.isArray(result.tableRecResults)) {
        return result.tableRecResults
            .map(extractTableResultItem)
            .filter((page) => page !== '')
            .join('\n\n')
            .trim();
    }

    const topPruned = joinOcrNode(result.prunedResult);
    if (topPruned !== null) {
        return topPruned;
    }

    const topDirect = joinOcrNode(result);
    if (topDirect !== null) {
        return topDirect;
    }

    throw new Error(JSON.stringify(responseData));
}

export function extractRecognizeTextFromJsonl(rawPayload) {
    if (rawPayload && typeof rawPayload === 'object') {
        return extractRecognizeText(rawPayload);
    }

    const text = String(rawPayload ?? '').trim();
    if (!text) {
        throw new Error('Empty OCR job result');
    }

    const lines = text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line !== '');

    const pages = [];
    for (const line of lines) {
        const parsed = JSON.parse(line);
        const pageText = extractRecognizeText(parsed);
        if (pageText !== '') {
            pages.push(pageText);
        }
    }

    return pages.join('\n\n').trim();
}
