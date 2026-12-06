const DATA_URL_PREFIX = /^data:[^;]+;base64,/i;
const EXPLICIT_AUTH_SCHEME = /^(token|bearer)\s+/i;
const CJK_OR_KANA = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/;
const HIRAGANA_CHAR = /^[\u3040-\u309f]$/;
const KATAKANA_CHAR = /^[\u30a0-\u30ff]$/;
const HAN_CHAR = /^[\u3400-\u9fff\uf900-\ufaff]$/;
const SMALL_HIRAGANA_CHAR = /^[ぁぃぅぇぉっゃゅょゎ]$/;
const SMALL_KATAKANA_CHAR = /^[ァィゥェォッャュョヮヵヶ]$/;
const LATIN_OR_DIGIT_CHAR = /^[A-Za-z0-9]$/;
const PUNCT_CHAR =
    /^[\u3000-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65\u2010-\u2027\u2030-\u203b\u00b0\u25e6!?,.:;()[\]{}\-—…·・]$/;
const LINE_START_BAD_PUNCT = /^[、。！？：；°.,!?:;」』）\]]$/;
const LINE_END_GOOD_PUNCT = /^[。！？…：°!?]$/;
const VERTICAL_PUNCT_RE = /[\ufe10-\ufe1f\ufe30-\ufe4f]/;
const KANA_RE = /[\u3040-\u30ff]/;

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

function classifyChar(ch) {
    if (HIRAGANA_CHAR.test(ch)) {
        return 'H';
    }
    if (KATAKANA_CHAR.test(ch)) {
        return 'K';
    }
    if (HAN_CHAR.test(ch)) {
        return 'C';
    }
    if (PUNCT_CHAR.test(ch)) {
        return 'P';
    }
    if (LATIN_OR_DIGIT_CHAR.test(ch)) {
        return 'L';
    }
    return 'O';
}

function scoreReadingDirection(lines) {
    let score = 0;
    let transitions = 0;

    for (const rawLine of lines) {
        const chars = Array.from(String(rawLine ?? '').replace(/\s+/g, ''));
        if (chars.length === 0) {
            continue;
        }
        const first = chars[0];
        if (SMALL_HIRAGANA_CHAR.test(first) || SMALL_KATAKANA_CHAR.test(first) || first === 'ー') {
            score -= 2.0;
        } else if (LINE_START_BAD_PUNCT.test(first)) {
            score -= 1.8;
        }

        const last = chars[chars.length - 1];
        if (chars.length >= 2 && LINE_END_GOOD_PUNCT.test(last)) {
            score += 0.8;
        }

        for (let i = 0; i < chars.length - 1; i += 1) {
            const a = chars[i];
            const b = chars[i + 1];
            const ca = classifyChar(a);
            const cb = classifyChar(b);
            transitions += 1;

            if (ca === 'H' && cb === 'H') {
                score += SMALL_HIRAGANA_CHAR.test(a) && SMALL_HIRAGANA_CHAR.test(b) ? -1.5 : 1.0;
            } else if (ca === 'K' && cb === 'K') {
                score += SMALL_KATAKANA_CHAR.test(a) && SMALL_KATAKANA_CHAR.test(b) ? -1.5 : 1.0;
            } else if (ca === 'C' && cb === 'C') {
                score += 1.0;
            } else if (ca === 'C' && cb === 'H') {
                score += 0.4;
            } else if (ca === 'K' && cb === 'H') {
                score += SMALL_HIRAGANA_CHAR.test(b) ? -2.5 : 0.2;
            } else if (ca === 'H' && cb === 'K') {
                score += SMALL_KATAKANA_CHAR.test(b) ? -2.5 : -0.6;
            } else if ((ca === 'C' && cb === 'K') || (ca === 'K' && cb === 'C')) {
                score -= 1.2;
            } else if ((a === 'っ' || a === 'ッ') && cb === 'P') {
                score -= 1.2;
            }
        }
    }

    return { score, transitions };
}

function parseHorizontalGridCandidate(entry) {
    const chars = Array.from(entry.text.replace(/\s+/g, ''));
    if (chars.length < 2 || chars.length > 10) {
        return null;
    }
    if (entry.rect.w <= entry.rect.h * 1.35 || !CJK_OR_KANA.test(entry.text)) {
        return null;
    }

    let cjkCount = 0;
    let nonPunctCount = 0;
    let latinOrDigitCount = 0;
    for (const ch of chars) {
        const cls = classifyChar(ch);
        if (cls === 'H' || cls === 'K' || cls === 'C') {
            cjkCount += 1;
            nonPunctCount += 1;
        } else if (cls === 'L') {
            latinOrDigitCount += 1;
            nonPunctCount += 1;
        } else if (cls !== 'P') {
            nonPunctCount += 1;
        }
    }

    if (nonPunctCount === 0 || latinOrDigitCount / chars.length >= 0.25 || cjkCount / nonPunctCount < 0.75) {
        return null;
    }

    const charW = entry.rect.w / chars.length;
    const aspect = charW / entry.rect.h;
    if (aspect < 0.6 || aspect > 1.38) {
        return null;
    }

    return {
        entry,
        chars,
        charW,
        h: entry.rect.h,
    };
}

function projectRowsToColumns(rowCandidates, cellW) {
    const columns = [];
    const byLengthDesc = [...rowCandidates].sort(
        (a, b) => b.chars.length - a.chars.length || a.entry.rect.y - b.entry.rect.y
    );

    for (const row of byLengthDesc) {
        const usedCols = new Set();
        const step = row.entry.rect.w / row.chars.length;
        for (let k = 0; k < row.chars.length; k += 1) {
            const cx = row.entry.rect.x + (k + 0.5) * step;
            const x = row.entry.rect.x + k * step;
            const item = {
                text: row.chars[k],
                x,
                y: row.entry.rect.y,
                w: step,
                h: row.entry.rect.h,
                cx,
                cy: row.entry.rect.cy,
                index: row.entry.index,
            };

            let bestCol = null;
            let bestDist = Infinity;
            for (const col of columns) {
                if (usedCols.has(col)) {
                    continue;
                }
                const dist = Math.abs(cx - col.meanCx);
                if (dist <= cellW * 0.52 && dist < bestDist) {
                    bestDist = dist;
                    bestCol = col;
                }
            }

            if (bestCol) {
                usedCols.add(bestCol);
                bestCol.items.push(item);
                bestCol.sumCx += cx;
                bestCol.meanCx = bestCol.sumCx / bestCol.items.length;
            } else {
                const newCol = {
                    items: [item],
                    sumCx: cx,
                    meanCx: cx,
                };
                usedCols.add(newCol);
                columns.push(newCol);
            }
        }
    }

    columns.sort((a, b) => b.meanCx - a.meanCx);
    for (const col of columns) {
        col.items.sort((a, b) => a.cy - b.cy || a.index - b.index);
    }
    return columns;
}

function transposeMisgroupedVerticalGrids(entries) {
    const candidates = entries
        .map(parseHorizontalGridCandidate)
        .filter(Boolean)
        .sort((a, b) => a.entry.rect.y - b.entry.rect.y || a.entry.rect.x - b.entry.rect.x);

    if (candidates.length < 2) {
        return entries;
    }

    const clusters = [];
    for (const cand of candidates) {
        const rect = cand.entry.rect;
        let target = null;
        for (let i = clusters.length - 1; i >= 0; i -= 1) {
            const cluster = clusters[i];
            const maxCharW = Math.max(cluster.cellW, cand.charW);
            const minCharW = Math.min(cluster.cellW, cand.charW);
            const maxH = Math.max(cluster.cellH, cand.h);
            const minH = Math.min(cluster.cellH, cand.h);
            if (maxCharW / minCharW > 1.45 || maxH / minH > 1.45) {
                continue;
            }

            const last = cluster.lastRect;
            const sameRow = Math.abs(rect.cy - last.cy) <= cluster.cellH * 0.4;
            if (sameRow) {
                const hGap = Math.max(rect.x - (last.x + last.w), last.x - (rect.x + rect.w));
                if (hGap >= -cluster.cellW * 0.3 && hGap <= cluster.cellW * 2.5) {
                    target = cluster;
                    break;
                }
                continue;
            }

            const dy = rect.cy - last.cy;
            const vGap = rect.y - (last.y + last.h);
            if (dy < cluster.cellH * 0.55 || dy > cluster.cellW * 1.28 || vGap > cluster.cellH * 0.28) {
                continue;
            }

            const overlap =
                Math.min(cluster.maxX, rect.x + rect.w) - Math.max(cluster.minX, rect.x);
            const minSpan = Math.min(cluster.maxX - cluster.minX, rect.w);
            if (minSpan > 0 && overlap / minSpan >= 0.45) {
                target = cluster;
                break;
            }
        }

        if (target) {
            target.rows.push(cand);
            target.minX = Math.min(target.minX, rect.x);
            target.maxX = Math.max(target.maxX, rect.x + rect.w);
            target.minY = Math.min(target.minY, rect.y);
            target.maxY = Math.max(target.maxY, rect.y + rect.h);
            target.lastRect = rect;
            target.cellW = medianValue(target.rows.map((r) => r.charW));
            target.cellH = medianValue(target.rows.map((r) => r.h));
        } else {
            clusters.push({
                rows: [cand],
                minX: rect.x,
                maxX: rect.x + rect.w,
                minY: rect.y,
                maxY: rect.y + rect.h,
                lastRect: rect,
                cellW: cand.charW,
                cellH: cand.h,
            });
        }
    }

    const consumed = new Set();
    const replacements = new Map();

    for (const cluster of clusters) {
        const distinctRows = [];
        for (const row of cluster.rows) {
            const prev = distinctRows[distinctRows.length - 1];
            if (prev && Math.abs(row.entry.rect.cy - prev.cy) <= cluster.cellH * 0.4) {
                prev.items.push(row);
                prev.minX = Math.min(prev.minX, row.entry.rect.x);
                prev.maxX = Math.max(prev.maxX, row.entry.rect.x + row.entry.rect.w);
                prev.cy = (prev.cy + row.entry.rect.cy) / 2;
            } else {
                distinctRows.push({
                    items: [row],
                    minX: row.entry.rect.x,
                    maxX: row.entry.rect.x + row.entry.rect.w,
                    cy: row.entry.rect.cy,
                });
            }
        }

        if (distinctRows.length < 2) {
            continue;
        }

        const dys = [];
        for (let i = 1; i < distinctRows.length; i += 1) {
            dys.push(distinctRows[i].cy - distinctRows[i - 1].cy);
        }
        const medianDy = medianValue(dys);
        const clusterEntrySet = new Set(cluster.rows.map((r) => r.entry));

        const companions = [];
        for (const entry of entries) {
            if (clusterEntrySet.has(entry) || consumed.has(entry)) {
                continue;
            }
            const charCount = Array.from(entry.text.replace(/\s+/g, '')).length;
            if (charCount < 2 || entry.rect.h <= entry.rect.w * 1.35 || !CJK_OR_KANA.test(entry.text)) {
                continue;
            }
            if (entry.rect.w < cluster.cellW * 0.55 || entry.rect.w > cluster.cellW * 1.65) {
                continue;
            }

            const withinX =
                entry.rect.cx >= cluster.minX - cluster.cellW * 0.35 &&
                entry.rect.cx <= cluster.maxX + cluster.cellW * 0.35;
            const vGapBelow = entry.rect.y - cluster.maxY;
            const vGapAbove = cluster.minY - (entry.rect.y + entry.rect.h);
            const verticalAdjacent =
                withinX &&
                ((vGapBelow >= -cluster.cellH * 0.6 && vGapBelow <= cluster.cellH * 2.6) ||
                    (vGapAbove >= -cluster.cellH * 0.6 && vGapAbove <= cluster.cellH * 2.6));

            const vOverlap =
                Math.min(cluster.maxY, entry.rect.y + entry.rect.h) - Math.max(cluster.minY, entry.rect.y);
            const minSpanY = Math.min(cluster.maxY - cluster.minY, entry.rect.h);
            const hGap = Math.max(entry.rect.x - cluster.maxX, cluster.minX - (entry.rect.x + entry.rect.w));
            const sideAdjacent =
                minSpanY > 0 &&
                vOverlap / minSpanY >= 0.45 &&
                hGap >= -cluster.cellW * 0.4 &&
                hGap <= cluster.cellW * 1.1;

            if (verticalAdjacent || sideAdjacent) {
                companions.push(entry);
            }
        }

        const projectedCols = projectRowsToColumns(cluster.rows, cluster.cellW);
        if (projectedCols.length < 2) {
            continue;
        }

        const horizTexts = cluster.rows.map((r) => r.entry.text);
        const vertTexts = projectedCols.map((col) => col.items.map((item) => item.text).join(''));
        const hScore = scoreReadingDirection(horizTexts);
        const vScore = scoreReadingDirection(vertTexts);
        const hasKana = horizTexts.some((t) => KANA_RE.test(t));
        const hasVerticalPunct = horizTexts.some((t) => VERTICAL_PUNCT_RE.test(t));

        const maxRowSpan = Math.max(...distinctRows.map((r) => r.maxX - r.minX));
        let hasRaggedNonLastRow = false;
        for (let i = 1; i < distinctRows.length - 1; i += 1) {
            const span = distinctRows[i].maxX - distinctRows[i].minX;
            if (span <= maxRowSpan - cluster.cellW * 0.75) {
                for (let j = i + 1; j < distinctRows.length; j += 1) {
                    if (distinctRows[j].maxX - distinctRows[j].minX >= maxRowSpan - cluster.cellW * 0.35) {
                        hasRaggedNonLastRow = true;
                        break;
                    }
                }
            }
            if (hasRaggedNonLastRow) {
                break;
            }
        }

        let shouldTranspose = false;
        if (companions.length > 0) {
            shouldTranspose = medianDy <= cluster.cellW * 1.28 && vScore.score >= hScore.score - 1.0;
        } else if (
            distinctRows.length >= 3 &&
            projectedCols.length <= 8 &&
            medianDy <= cluster.cellW * 1.18
        ) {
            const minTransitions = Math.min(hScore.transitions, vScore.transitions);
            const margin = vScore.score - hScore.score;
            shouldTranspose =
                hasVerticalPunct ||
                (hasKana && margin >= Math.max(3.5, minTransitions * 0.2)) ||
                (hasKana && hasRaggedNonLastRow && margin >= 2.0);
        }

        if (!shouldTranspose) {
            continue;
        }

        for (const comp of companions) {
            const item = {
                text: comp.text,
                x: comp.rect.x,
                y: comp.rect.y,
                w: comp.rect.w,
                h: comp.rect.h,
                cx: comp.rect.cx,
                cy: comp.rect.cy,
                index: comp.index,
            };
            let bestCol = null;
            let bestDist = Infinity;
            for (const col of projectedCols) {
                const dist = Math.abs(comp.rect.cx - col.meanCx);
                if (dist <= cluster.cellW * 0.55 && dist < bestDist) {
                    bestDist = dist;
                    bestCol = col;
                }
            }
            if (bestCol) {
                bestCol.items.push(item);
                bestCol.sumCx += comp.rect.cx;
                bestCol.meanCx = bestCol.sumCx / bestCol.items.length;
            } else {
                projectedCols.push({
                    items: [item],
                    sumCx: comp.rect.cx,
                    meanCx: comp.rect.cx,
                });
            }
        }

        projectedCols.sort((a, b) => b.meanCx - a.meanCx);
        const allClusterEntries = [...clusterEntrySet, ...companions];
        let anchorEntry = allClusterEntries[0];
        for (const entry of allClusterEntries) {
            consumed.add(entry);
            if (entry.index < anchorEntry.index) {
                anchorEntry = entry;
            }
        }

        const synthesized = projectedCols.map((col, colIdx) => {
            col.items.sort((a, b) => a.cy - b.cy || a.index - b.index);
            let minX = Infinity;
            let minY = Infinity;
            let maxX = -Infinity;
            let maxY = -Infinity;
            for (const item of col.items) {
                if (item.x < minX) minX = item.x;
                if (item.y < minY) minY = item.y;
                if (item.x + item.w > maxX) maxX = item.x + item.w;
                if (item.y + item.h > maxY) maxY = item.y + item.h;
            }
            const w = Math.max(1, maxX - minX);
            const h = Math.max(1, maxY - minY);
            return {
                text: col.items.map((item) => item.text).join(''),
                index: anchorEntry.index + colIdx * 0.001,
                rect: {
                    x: minX,
                    y: minY,
                    w,
                    h,
                    cx: minX + w / 2,
                    cy: minY + h / 2,
                },
            };
        });

        replacements.set(anchorEntry, synthesized);
    }

    if (consumed.size === 0) {
        return entries;
    }

    const result = [];
    for (const entry of entries) {
        if (replacements.has(entry)) {
            result.push(...replacements.get(entry));
        } else if (!consumed.has(entry)) {
            result.push(entry);
        }
    }
    return result;
}

export function orderOcrLines(texts, boxes = null, polys = null) {
    if (!Array.isArray(texts)) {
        return [];
    }

    const rawEntries = [];
    for (let i = 0; i < texts.length; i += 1) {
        const text = typeof texts[i] === 'string' ? texts[i].trim() : '';
        if (!text) {
            continue;
        }
        const rect = parseBoxRect(boxes?.[i], polys?.[i]);
        rawEntries.push({ text, index: i, rect });
    }

    if (rawEntries.length < 2 || rawEntries.some((entry) => !entry.rect)) {
        return rawEntries.map((entry) => entry.text);
    }

    const entries = transposeMisgroupedVerticalGrids(rawEntries);

    let verticalCount = 0;
    let horizontalCount = 0;
    let hasCjk = false;

    for (const entry of entries) {
        if (CJK_OR_KANA.test(entry.text)) {
            hasCjk = true;
        }
        const charCount = Array.from(entry.text.replace(/\s+/g, '')).length;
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
    const blocks = item.prunedResult?.parsing_res_list;
    if (
        Array.isArray(blocks) &&
        blocks.length > 0 &&
        blocks.every((block) => block?.block_label === 'vertical_text' && typeof block?.block_content === 'string')
    ) {
        const joinedVertical = joinStringList(blocks.map((block) => block.block_content));
        if (joinedVertical !== '') {
            return joinedVertical;
        }
    }
    if (typeof item.markdown?.text === 'string' && item.markdown.text.trim() !== '') {
        return item.markdown.text.trim();
    }
    if (Array.isArray(blocks)) {
        return joinStringList(blocks.map((block) => block?.block_content));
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
