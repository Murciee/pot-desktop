import { Body, fetch, ResponseType } from '@tauri-apps/api/http';

import {
    base64ToUint8Array,
    buildAuthHeader,
    buildJobsOptionalPayload,
    buildRequestPayload,
    DEFAULT_JOBS_MODEL,
    extractRecognizeText,
    extractRecognizeTextFromJsonl,
    isJobsEndpoint,
    normalizeApiUrl,
} from './utils';

const JOBS_POLL_TIMEOUT_MS = 90_000;
const JOBS_POLL_DELAYS_MS = [500, 700, 1000, 1200, 1500];

function createAbortError() {
    const error = new Error('OCR request aborted');
    error.name = 'AbortError';
    return error;
}

function sleep(ms, signal) {
    if (signal?.aborted) {
        return Promise.reject(createAbortError());
    }
    return new Promise((resolve, reject) => {
        let onAbort;
        const timer = setTimeout(() => {
            if (signal && onAbort) {
                signal.removeEventListener('abort', onAbort);
            }
            resolve();
        }, ms);
        if (signal) {
            onAbort = () => {
                clearTimeout(timer);
                reject(createAbortError());
            };
            signal.addEventListener('abort', onAbort, { once: true });
        }
    });
}

async function recognizeViaJobsV2(base64, apiUrl, authorization, config, signal) {
    if (signal?.aborted) {
        throw createAbortError();
    }
    const model = String(config.model || DEFAULT_JOBS_MODEL).trim() || DEFAULT_JOBS_MODEL;
    const optionalPayload = buildJobsOptionalPayload(model, config);
    const fileBytes = base64ToUint8Array(base64);

    const submitRes = await fetch(apiUrl, {
        method: 'POST',
        headers: {
            Authorization: authorization,
            'content-type': 'multipart/form-data',
        },
        timeout: 60,
        body: Body.form({
            model,
            optionalPayload: JSON.stringify(optionalPayload),
            file: {
                file: fileBytes,
                mime: 'image/png',
                fileName: 'screenshot.png',
            },
        }),
    });

    if (signal?.aborted) {
        throw createAbortError();
    }

    if (!submitRes.ok) {
        throw `Http Request Error\nHttp Status: ${submitRes.status}\n${JSON.stringify(submitRes.data)}`;
    }

    const submitData = submitRes.data;
    if (typeof submitData?.code === 'number' && submitData.code !== 0) {
        throw `PaddleOCR Job Error (${submitData.code}): ${submitData.msg || JSON.stringify(submitData)}`;
    }

    const jobId = submitData?.data?.jobId;
    if (!jobId) {
        throw JSON.stringify(submitData);
    }

    const statusUrl = `${apiUrl}/${encodeURIComponent(jobId)}`;
    const deadline = Date.now() + JOBS_POLL_TIMEOUT_MS;
    let attempt = 0;

    while (Date.now() < deadline) {
        if (signal?.aborted) {
            throw createAbortError();
        }
        const delayMs = JOBS_POLL_DELAYS_MS[Math.min(attempt, JOBS_POLL_DELAYS_MS.length - 1)];
        await sleep(delayMs, signal);
        attempt += 1;

        if (signal?.aborted) {
            throw createAbortError();
        }

        const pollRes = await fetch(statusUrl, {
            method: 'GET',
            headers: {
                Authorization: authorization,
            },
            timeout: 30,
        });

        if (signal?.aborted) {
            throw createAbortError();
        }

        if (!pollRes.ok) {
            throw `Http Request Error\nHttp Status: ${pollRes.status}\n${JSON.stringify(pollRes.data)}`;
        }

        const pollData = pollRes.data;
        if (typeof pollData?.code === 'number' && pollData.code !== 0) {
            throw `PaddleOCR Job Error (${pollData.code}): ${pollData.msg || JSON.stringify(pollData)}`;
        }

        const job = pollData?.data ?? {};
        const state = String(job.state || job.status || '').toLowerCase();

        if (state === 'done' || state === 'completed') {
            const jsonUrl = job.resultUrl?.jsonUrl;
            if (!jsonUrl) {
                throw JSON.stringify(pollData);
            }

            const resultRes = await fetch(jsonUrl, {
                method: 'GET',
                timeout: 60,
                responseType: ResponseType.Text,
            });
            if (!resultRes.ok) {
                throw `Http Request Error\nHttp Status: ${resultRes.status}\n${JSON.stringify(resultRes.data)}`;
            }
            return extractRecognizeTextFromJsonl(resultRes.data);
        }

        if (state === 'failed' || state === 'error') {
            const errMsg = job.errorMsg || job.error || JSON.stringify(job);
            throw `PaddleOCR Job Failed: ${errMsg}`;
        }
    }

    throw `PaddleOCR Job Timeout (${model}, jobId=${jobId})`;
}

export async function recognize(base64, _language, options = {}) {
    const { config = {}, signal } = options;
    const apiUrl = normalizeApiUrl(config.apiUrl);
    const authorization = buildAuthHeader(config.token, apiUrl);

    if (isJobsEndpoint(apiUrl)) {
        return recognizeViaJobsV2(base64, apiUrl, authorization, config, signal);
    }

    const headers = {
        Authorization: authorization,
        'Content-Type': 'application/json',
    };

    const postRequest = (payload) =>
        fetch(apiUrl, {
            method: 'POST',
            headers,
            timeout: 60,
            body: {
                type: 'Json',
                payload,
            },
        });

    const payload = buildRequestPayload(base64, apiUrl, config);
    let res = await postRequest(payload);

    if (!res.ok && res.status === 422 && Object.keys(payload).length > 2) {
        res = await postRequest(buildRequestPayload(base64, apiUrl, config, { minimal: true }));
    }

    if (!res.ok) {
        throw `Http Request Error\nHttp Status: ${res.status}\n${JSON.stringify(res.data)}`;
    }

    return extractRecognizeText(res.data);
}

export * from './Config';
export * from './info';
