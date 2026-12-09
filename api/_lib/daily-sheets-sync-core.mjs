/**
 * ============================================================================
 *  ORCA + MCR Daily Automated Google Sheets Sync Core (Read-Only Firebase)
 *  Reuses the exact 7-Key + Mirror Platform matching engine from
 *  `public/assets/js/modules/orca-mcr-log-sync.js` so scheduled 07:00 WIB
 *  runs produce identical results to manual Sheet Sync.
 * ============================================================================
 */

import {
    syncOrcaAndMcrData,
    filterOrcaAndMcrUnifiedRows,
} from '../../public/assets/js/modules/orca-mcr-log-sync.js';

export const ORCA_FIRESTORE_RUN_QUERY_URL =
    'https://firestore.googleapis.com/v1/projects/ai-monitoring-orca-8cfb3/databases/(default)/documents:runQuery';

export const MCR_REST_BRANCHES = [
    {
        branch: 'Jakarta',
        defaultGroup: 'ORBIZ',
        baseUrl: 'https://orbiz-ls-dash-default-rtdb.firebaseio.com',
        hasStudioRegistryNode: true,
    },
    {
        branch: 'Bandung',
        defaultGroup: 'ORCA',
        baseUrl: 'https://orbizls-bdg-system-default-rtdb.asia-southeast1.firebasedatabase.app',
        hasStudioRegistryNode: false,
    },
];

const DEFAULT_LOOKBACK_DAYS = 3;
const MAX_LOOKBACK_DAYS = 31;
const BATCH_LIMIT = 100;
const FIREBASE_TIMEOUT_MS = 20000;
const APPS_SCRIPT_TIMEOUT_MS = 45000;
const MCR_LOGS_LIMIT_PER_BRANCH = 3000;
const MCR_SESSIONS_DAYS_LIMIT = 15;

export function isValidSheetsWebhookUrl(url) {
    return (
        typeof url === 'string' &&
        /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url.trim())
    );
}

function formatWibYmd(dateObj) {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Jakarta',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).format(dateObj);
}

function shiftYmdDays(ymd, deltaDays) {
    const dt = new Date(`${ymd}T00:00:00Z`);
    dt.setUTCDate(dt.getUTCDate() + deltaDays);
    return dt.toISOString().slice(0, 10);
}

/**
 * Computes the rolling WIB (Asia/Jakarta) date window [startDateYmd..endDateYmd]
 * and widened UTC ISO bounds for Firestore `timestamp` range queries.
 */
export function computeRollingWindowWib(nowDate = new Date(), lookbackDays = DEFAULT_LOOKBACK_DAYS) {
    const safeDays = Math.min(
        MAX_LOOKBACK_DAYS,
        Math.max(1, Number.isFinite(Number(lookbackDays)) ? Math.round(Number(lookbackDays)) : DEFAULT_LOOKBACK_DAYS)
    );
    const endDateYmd = formatWibYmd(nowDate instanceof Date ? nowDate : new Date(nowDate));
    const startDateYmd = shiftYmdDays(endDateYmd, -(safeDays - 1));
    // Widen UTC query start by 1 day so 00:00-06:59 WIB sessions (previous UTC day) are never missed
    const queryStartYmd = shiftYmdDays(startDateYmd, -1);

    return {
        lookbackDays: safeDays,
        startDateYmd,
        endDateYmd,
        queryStartUtcIso: `${queryStartYmd}T17:00:00.000Z`,
        queryEndUtcIso: `${endDateYmd}T23:59:59.999Z`,
    };
}

function decodeFirestoreValue(v) {
    if (!v || typeof v !== 'object') return null;
    if ('stringValue' in v) return v.stringValue;
    if ('integerValue' in v) return Number(v.integerValue);
    if ('doubleValue' in v) return Number(v.doubleValue);
    if ('booleanValue' in v) return v.booleanValue;
    if ('nullValue' in v) return null;
    if ('timestampValue' in v) return v.timestampValue;
    if ('arrayValue' in v) return (v.arrayValue.values || []).map(decodeFirestoreValue);
    if ('mapValue' in v) {
        const out = {};
        for (const [k, val] of Object.entries(v.mapValue.fields || {})) {
            out[k] = decodeFirestoreValue(val);
        }
        return out;
    }
    return null;
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = FIREBASE_TIMEOUT_MS, fetchImpl = fetch) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetchImpl(url, { ...options, signal: controller.signal });
        const text = await res.text();
        let data = null;
        try {
            data = JSON.parse(text);
        } catch {
            data = null;
        }
        if (!res.ok) {
            const detail = (data && (data.error?.message || data[0]?.error?.message || data.message)) || text.slice(0, 200);
            throw new Error(`HTTP ${res.status}: ${detail}`);
        }
        if (data && typeof data === 'object' && !Array.isArray(data) && data.error) {
            throw new Error(String(data.error?.message || data.error));
        }
        return data;
    } catch (err) {
        if (err && err.name === 'AbortError') {
            throw new Error(`Request timeout (${Math.round(timeoutMs / 1000)}s)`);
        }
        throw err;
    } finally {
        clearTimeout(timer);
    }
}

function deriveStudioRegistryReadOnly(helpSystemObj, branchName, defaultGroup) {
    if (!helpSystemObj || typeof helpSystemObj !== 'object') return [];
    const list = [];
    for (const key of Object.keys(helpSystemObj)) {
        if (key === 'global_config' || key === 'studio_registry') continue;
        const m = key.match(/^studio[\s\-_]*0*(\d+)$/i);
        if (!m) continue;
        const num = parseInt(m[1], 10);
        list.push({
            id: key,
            fidsId: `STD-${num}`,
            name: String(num),
            group: defaultGroup,
            branch: branchName,
            location: branchName,
        });
    }
    return list.sort((a, b) => String(a.id).localeCompare(String(b.id), undefined, { numeric: true }));
}

export async function fetchOrcaSessionsForWindow(queryStartUtcIso, queryEndUtcIso, fetchImpl = fetch) {
    const body = {
        structuredQuery: {
            from: [{ collectionId: 'sessions' }],
            where: {
                compositeFilter: {
                    op: 'AND',
                    filters: [
                        {
                            fieldFilter: {
                                field: { fieldPath: 'timestamp' },
                                op: 'GREATER_THAN_OR_EQUAL',
                                value: { stringValue: queryStartUtcIso },
                            },
                        },
                        {
                            fieldFilter: {
                                field: { fieldPath: 'timestamp' },
                                op: 'LESS_THAN_OR_EQUAL',
                                value: { stringValue: queryEndUtcIso },
                            },
                        },
                    ],
                },
            },
            orderBy: [{ field: { fieldPath: 'timestamp' }, direction: 'DESCENDING' }],
            limit: 2000,
        },
    };

    const rows = await fetchJsonWithTimeout(
        ORCA_FIRESTORE_RUN_QUERY_URL,
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        },
        FIREBASE_TIMEOUT_MS,
        fetchImpl
    );

    const docs = [];
    for (const entry of Array.isArray(rows) ? rows : []) {
        if (!entry || !entry.document) continue;
        const id = String(entry.document.name || '').split('/').pop();
        const doc = { id };
        for (const [k, v] of Object.entries(entry.document.fields || {})) {
            doc[k] = decodeFirestoreValue(v);
        }
        docs.push(doc);
    }
    return docs;
}

export async function fetchBranchMcrDatasetRest(branchCfg, fetchImpl = fetch) {
    const { branch, defaultGroup, baseUrl, hasStudioRegistryNode } = branchCfg;
    const regPath = hasStudioRegistryNode ? 'orbiz_help_system/studio_registry' : 'orbiz_help_system';

    const [logsRaw, fidsRaw, regRaw, sessionsRaw] = await Promise.all([
        fetchJsonWithTimeout(
            `${baseUrl}/orbiz_help_logs.json?orderBy=%22$key%22&limitToLast=${MCR_LOGS_LIMIT_PER_BRANCH}`,
            {},
            FIREBASE_TIMEOUT_MS,
            fetchImpl
        ),
        fetchJsonWithTimeout(`${baseUrl}/fids_data.json`, {}, FIREBASE_TIMEOUT_MS, fetchImpl),
        fetchJsonWithTimeout(`${baseUrl}/${regPath}.json`, {}, FIREBASE_TIMEOUT_MS, fetchImpl),
        fetchJsonWithTimeout(
            `${baseUrl}/orbiz_mcr_sessions.json?orderBy=%22$key%22&limitToLast=${MCR_SESSIONS_DAYS_LIMIT}`,
            {},
            FIREBASE_TIMEOUT_MS,
            fetchImpl
        ).catch(() => null),
    ]);

    const logs = [];
    if (logsRaw && typeof logsRaw === 'object') {
        for (const [id, val] of Object.entries(logsRaw)) {
            if (!val || typeof val !== 'object') continue;
            logs.push({
                id,
                ...val,
                branch,
                location: val.location || branch,
            });
        }
    }
    logs.sort((a, b) => (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0));

    let parsedSchedules = [];
    if (typeof fidsRaw === 'string') {
        try {
            parsedSchedules = JSON.parse(fidsRaw);
        } catch {
            parsedSchedules = [];
        }
    } else if (Array.isArray(fidsRaw)) {
        parsedSchedules = fidsRaw;
    }
    const schedules = (Array.isArray(parsedSchedules) ? parsedSchedules : [])
        .filter((s) => s && typeof s === 'object')
        .map((s) => ({ ...s, branch, location: s.location || branch }));

    let studioRegistry = [];
    if (hasStudioRegistryNode && regRaw && typeof regRaw === 'object' && Object.keys(regRaw).length > 0) {
        studioRegistry = Object.values(regRaw)
            .filter((item) => item && typeof item === 'object' && item.id)
            .map((item) => ({ ...item, branch, location: branch }))
            .sort((a, b) => String(a.id).localeCompare(String(b.id), undefined, { numeric: true }));
    } else {
        studioRegistry = deriveStudioRegistryReadOnly(regRaw, branch, defaultGroup);
    }

    const sessionRecords = [];
    if (sessionsRaw && typeof sessionsRaw === 'object') {
        for (const [dateKey, dayMap] of Object.entries(sessionsRaw)) {
            if (!dayMap || typeof dayMap !== 'object') continue;
            for (const [sessKey, rec] of Object.entries(dayMap)) {
                if (!rec || typeof rec !== 'object') continue;
                sessionRecords.push({
                    id: `sess:${branch}:${dateKey}:${sessKey}`,
                    ...rec,
                    date: rec.date || dateKey,
                    branch,
                    location: rec.location || branch,
                    source: 'mcr_session',
                    activityType: 'SESSION_MONITORED',
                    timestamp: Number(rec.timestamp || rec.updatedAt) || 0,
                });
            }
        }
    }
    sessionRecords.sort((a, b) => (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0));

    return { branch, logs, schedules, studioRegistry, sessionRecords };
}

function dedupeItemsBySyncKey(items) {
    const map = new Map();
    for (const item of Array.isArray(items) ? items : []) {
        if (!item) continue;
        const key = String(item.syncKey || item.id || '').trim().replace(/^'/, '');
        if (!key) continue;
        map.set(key, item);
    }
    return Array.from(map.values());
}

export async function postRowsToAppsScript(webhookUrl, rows, fetchImpl = fetch) {
    if (!isValidSheetsWebhookUrl(webhookUrl)) {
        throw new Error('SHEETS_WEBHOOK_URL tidak valid (harus https://script.google.com/macros/s/.../exec).');
    }
    const uniqueRows = dedupeItemsBySyncKey(rows);
    let inserted = 0;
    let updated = 0;
    let upgraded = 0;
    let skipped = 0;
    let duplicatesRemoved = 0;
    let batches = 0;

    for (let i = 0; i < uniqueRows.length; i += BATCH_LIMIT) {
        const batch = uniqueRows.slice(i, i + BATCH_LIMIT);
        const body = await fetchJsonWithTimeout(
            webhookUrl.trim(),
            {
                method: 'POST',
                headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                body: JSON.stringify({
                    action: 'sync_live_streaming',
                    items: batch,
                }),
            },
            APPS_SCRIPT_TIMEOUT_MS,
            fetchImpl
        );
        if (!body || body.success !== true) {
            throw new Error(body?.message || 'Google Apps Script mengembalikan status gagal.');
        }
        inserted += Number(body.inserted || 0);
        updated += Number(body.updated || 0);
        upgraded += Number(body.upgraded || 0);
        skipped += Number(body.skipped || 0);
        duplicatesRemoved += Number(body.duplicatesRemoved || 0);
        batches++;
    }

    return {
        batches,
        sentRows: uniqueRows.length,
        inserted,
        updated,
        upgraded,
        skipped,
        duplicatesRemoved,
    };
}

/**
 * End-to-end daily scheduled sync pipeline (strictly read-only on Firebase,
 * idempotent upsert on Google Sheets `LIVE_STREAMING_SYNC`).
 */
export async function runDailySheetsSync({
    webhookUrl,
    now = new Date(),
    lookbackDays = DEFAULT_LOOKBACK_DAYS,
    allowFlexibleTime = true,
    executionId = 'manual',
    fetchImpl = fetch,
    logger = console,
} = {}) {
    if (!isValidSheetsWebhookUrl(webhookUrl)) {
        throw new Error(
            'Environment variable SHEETS_WEBHOOK_URL belum disetel atau tidak valid (harus URL Web App Google Apps Script berakhiran /exec).'
        );
    }

    const window = computeRollingWindowWib(now, lookbackDays);
    logger.info(
        `[daily-sheets-sync] start executionId=${executionId} window=${window.startDateYmd}..${window.endDateYmd}`
    );

    const [orcaLogs, ...mcrSettled] = await Promise.all([
        fetchOrcaSessionsForWindow(window.queryStartUtcIso, window.queryEndUtcIso, fetchImpl),
        ...MCR_REST_BRANCHES.map((cfg) =>
            fetchBranchMcrDatasetRest(cfg, fetchImpl)
                .then((value) => ({ status: 'fulfilled', value }))
                .catch((reason) => ({ status: 'rejected', branch: cfg.branch, reason }))
        ),
    ]);

    const allMcrLogs = [];
    const allSchedules = [];
    const allRegistry = [];
    const allSessionRecords = [];
    const branchErrors = [];

    for (const res of mcrSettled) {
        if (res.status === 'fulfilled') {
            allMcrLogs.push(...res.value.logs);
            allSchedules.push(...res.value.schedules);
            allRegistry.push(...res.value.studioRegistry);
            allSessionRecords.push(...res.value.sessionRecords);
        } else {
            const msg = res.reason?.message || String(res.reason || 'Unknown error');
            branchErrors.push({ branch: res.branch, message: msg });
            logger.warn(`[daily-sheets-sync] MCR ${res.branch} read skipped: ${msg}`);
        }
    }

    allMcrLogs.sort((a, b) => (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0));
    allSessionRecords.sort((a, b) => (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0));

    const synced = syncOrcaAndMcrData(orcaLogs, allMcrLogs, allSchedules, allRegistry, {
        allowFlexibleTime,
        sessionRecords: allSessionRecords,
    });

    const targetRows = filterOrcaAndMcrUnifiedRows(synced.unifiedLiveSessions).filter(
        (row) => row.date && row.date >= window.startDateYmd && row.date <= window.endDateYmd
    );

    const sheetsResult =
        targetRows.length > 0
            ? await postRowsToAppsScript(webhookUrl, targetRows, fetchImpl)
            : { batches: 0, sentRows: 0, inserted: 0, updated: 0, upgraded: 0, skipped: 0, duplicatesRemoved: 0 };

    const summary = {
        executionId,
        window,
        counts: {
            rawOrcaFetched: orcaLogs.length,
            targetRows: targetRows.length,
            matchedRows: targetRows.filter((r) => r.syncMatchType !== 'orca_only').length,
            orcaNoLogRows: targetRows.filter((r) => r.syncMatchType === 'orca_only').length,
            jakartaRows: targetRows.filter((r) => String(r.location || '').toLowerCase() === 'jakarta').length,
            bandungRows: targetRows.filter((r) => String(r.location || '').toLowerCase() === 'bandung').length,
        },
        sheetsResult,
        branchErrors,
    };

    logger.info(
        `[daily-sheets-sync] done executionId=${executionId} rows=${summary.counts.targetRows} (JKT=${summary.counts.jakartaRows}, BDG=${summary.counts.bandungRows}) inserted=${sheetsResult.inserted} updated=${sheetsResult.updated} upgraded=${sheetsResult.upgraded}`
    );

    return summary;
}
