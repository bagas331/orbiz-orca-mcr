/**
 * ================================================
 *  ORCA Host Monitoring — Google Sheets Sync Client
 *  Connects ORCA session logs to Orbiz Operator Management
 *  via the shared Google Apps Script webhook (orca-v1).
 * ================================================
 */

export const LEGACY_SHEETS_WEBHOOK =
    'https://script.google.com/macros/s/AKfycbyei4eZOBMRVjy60ism0LSK5YwSMiWB-0YJoSZEr09KHzcuc_nvedGKHz5biLuObJqRpA/exec';
export const DEFAULT_SHEETS_WEBHOOK =
    'https://script.google.com/macros/s/AKfycbyEJNB2VS1cB7nA31psbo1sOROIcRbs7bGi4ofJIK-RjZpmrkXoIo1ws_DYGg4tMlP0hQ/exec';

export const SHEETS_SYNC_CONFIG_KEY = 'orca_sheets_sync_config_v1';
export const SHEETS_SYNC_STATUS_MAP_KEY = 'orca_sheets_sync_status_map_v1';
export const SHEETS_SYNC_STATUS_MAP_V2_KEY = 'orca_sheets_sync_status_map_v2';
const BATCH_LIMIT = 10;
const REQUEST_TIMEOUT_MS = 120000;
const targetKeyCache = new Map();

export function resolveSyncTargetKey(targetOrUrl) {
    if (typeof targetOrUrl === 'string' && targetOrUrl.trim()) {
        return targetOrUrl.trim();
    }
    return getSheetsSyncConfig().webhookUrl;
}

/**
 * Groups items by normalized brand name so each Apps Script call only opens 1 brand tab
 * (massively faster on workbooks with 40+ brand tabs), capped at BATCH_LIMIT per request.
 */
function buildBrandBatches(items) {
    const byBrand = new Map();
    for (const item of items) {
        const key = String(item?.brand || '').trim().toLowerCase() || '__unknown__';
        if (!byBrand.has(key)) byBrand.set(key, []);
        byBrand.get(key).push(item);
    }
    const batches = [];
    for (const group of byBrand.values()) {
        for (let i = 0; i < group.length; i += BATCH_LIMIT) {
            batches.push(group.slice(i, i + BATCH_LIMIT));
        }
    }
    return batches;
}

export function getLocalSyncStatusMap(targetKey = null) {
    const key = resolveSyncTargetKey(targetKey);
    try {
        const rawV2 = localStorage.getItem(SHEETS_SYNC_STATUS_MAP_V2_KEY);
        if (rawV2) {
            const parsed = JSON.parse(rawV2);
            if (parsed && typeof parsed === 'object' && parsed[key] && typeof parsed[key] === 'object') {
                return parsed[key];
            }
        }
    } catch {
        return {};
    }
    return {};
}

export function saveLocalLogSyncStatus(logId, syncMeta, targetKey = null) {
    if (!logId) return;
    const key = resolveSyncTargetKey(targetKey || syncMeta?.targetKey || null);
    try {
        const rawV2 = localStorage.getItem(SHEETS_SYNC_STATUS_MAP_V2_KEY);
        const allTargets = rawV2 ? JSON.parse(rawV2) : {};
        if (!allTargets[key] || typeof allTargets[key] !== 'object') {
            allTargets[key] = {};
        }
        allTargets[key][logId] = {
            status: syncMeta.status || 'pending',
            sessionId: syncMeta.sessionId || null,
            platforms: Array.isArray(syncMeta.platforms) ? syncMeta.platforms : [],
            matchType: syncMeta.matchType || null,
            message: syncMeta.message || '',
            updatedAt: new Date().toISOString(),
        };
        localStorage.setItem(SHEETS_SYNC_STATUS_MAP_V2_KEY, JSON.stringify(allTargets));
    } catch (e) {
        console.warn('[SheetsSync] Failed to save local sync status:', e);
    }
}

export function clearLocalSyncStatusMap(targetKey = null) {
    const key = resolveSyncTargetKey(targetKey);
    try {
        const rawV2 = localStorage.getItem(SHEETS_SYNC_STATUS_MAP_V2_KEY);
        if (!rawV2) return;
        const allTargets = JSON.parse(rawV2);
        if (allTargets && typeof allTargets === 'object' && key in allTargets) {
            delete allTargets[key];
            localStorage.setItem(SHEETS_SYNC_STATUS_MAP_V2_KEY, JSON.stringify(allTargets));
        }
    } catch (e) {
        console.warn('[SheetsSync] Failed to clear local sync status:', e);
    }
}

export function isValidSheetsWebhook(url) {
    return typeof url === 'string' && /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url.trim());
}

export function getSheetsSyncConfig() {
    const defaults = {
        webhookUrl: DEFAULT_SHEETS_WEBHOOK,
        autoSyncOnEnd: true,
        allowFlexibleTime: true,
    };
    try {
        const raw = localStorage.getItem(SHEETS_SYNC_CONFIG_KEY);
        if (!raw) return defaults;
        const parsed = JSON.parse(raw);
        const cleanUrl = typeof parsed.webhookUrl === 'string' ? parsed.webhookUrl.trim() : '';
        return {
            webhookUrl: isValidSheetsWebhook(cleanUrl) && cleanUrl !== LEGACY_SHEETS_WEBHOOK ? cleanUrl : DEFAULT_SHEETS_WEBHOOK,
            autoSyncOnEnd: parsed.autoSyncOnEnd !== false,
            allowFlexibleTime: parsed.allowFlexibleTime !== false,
        };
    } catch {
        return defaults;
    }
}

export function saveSheetsSyncConfig(partial) {
    const next = { ...getSheetsSyncConfig(), ...partial };
    if (typeof next.webhookUrl === 'string') {
        next.webhookUrl = next.webhookUrl.trim();
    }
    try {
        localStorage.setItem(SHEETS_SYNC_CONFIG_KEY, JSON.stringify(next));
    } catch (e) {
        console.warn('[SheetsSync] Failed to save config to localStorage:', e);
    }
    return next;
}

/**
 * Normalizes a Firestore log's scheduled date into YYYY-MM-DD (Asia/Jakarta fallback).
 */
export function normalizeLogDate(log) {
    const raw = String(log?.dateDay || log?.date || '').trim();
    if (raw) {
        // YYYY-MM-DD or "YYYY-MM-DD Monday"
        const isoMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;

        // DD/MM/YYYY or DD-MM-YYYY
        const dmyMatch = raw.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
        if (dmyMatch) {
            return `${dmyMatch[3]}-${dmyMatch[2].padStart(2, '0')}-${dmyMatch[1].padStart(2, '0')}`;
        }
    }

    if (log?.timestamp) {
        const dt = new Date(log.timestamp);
        if (!Number.isNaN(dt.getTime())) {
            return new Intl.DateTimeFormat('en-CA', {
                timeZone: 'Asia/Jakarta',
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
            }).format(dt);
        }
    }

    return raw;
}

/**
 * Maps an ORCA Firestore session log document to an Apps Script orca-v1 item payload.
 */
export function mapFirestoreLogToOrcaItem(log) {
    const totalDurationSec = Math.max(0, Math.round(Number(log?.total_duration_seconds) || 0));
    const speakingSec = Math.min(totalDurationSec, Math.max(0, Math.round(Number(log?.speaking_seconds) || 0)));
    const facingCameraSec = Math.min(totalDurationSec, Math.max(0, Math.round(Number(log?.facing_camera_seconds) || 0)));

    return {
        sourceId: String(log?.id || '').trim(),
        brand: String(log?.brand || '').trim(),
        location: String(log?.branch || log?.location || '').trim(),
        studio: String(log?.studio_id || log?.studio || '').trim(),
        host: String(log?.host_name || log?.hostName || '').trim(),
        date: normalizeLogDate(log),
        time: String(log?.lsTime || '').trim(),
        platform: String(log?.platform || '').trim(),
        totalDurationSec,
        speakingSec,
        facingCameraSec,
    };
}

async function postToAppsScript(webhookUrl, payload) {
    if (!isValidSheetsWebhook(webhookUrl)) {
        throw new Error('URL Google Apps Script tidak valid. Harus berakhiran /exec.');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
        const res = await fetch(webhookUrl.trim(), {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify(payload),
            signal: controller.signal,
        });

        if (!res.ok) {
            const errText = await res.text().catch(() => '');
            throw new Error(`HTTP ${res.status}: ${errText || res.statusText}`);
        }

        const data = await res.json();
        return data;
    } catch (err) {
        if (err && err.name === 'AbortError') {
            throw new Error('Request ke Google Apps Script timeout (120 detik). Coba filter per brand atau tanggal lebih sempit.');
        }
        throw err;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Tests connectivity and checks whether the deployed script supports orca-v1.
 */
export async function pingSheetsWebhook(webhookUrl) {
    const body = await postToAppsScript(webhookUrl, { action: 'ping' });
    if (!body || !body.success) {
        throw new Error(body?.message || 'Koneksi ke Apps Script ditolak.');
    }
    const spreadsheetId = String(body.spreadsheetId || '').trim();
    const targetKey = spreadsheetId || webhookUrl.trim();
    targetKeyCache.set(webhookUrl.trim(), targetKey);
    return {
        success: true,
        version: body.version || 'legacy',
        isOrcaV1: body.version === 'orca-v1',
        spreadsheetId,
        spreadsheetTitle: body.spreadsheetTitle || '-',
        targetKey,
        sheets: Array.isArray(body.sheets) ? body.sheets : [],
        message: body.version === 'orca-v1'
            ? `Terhubung ke "${body.spreadsheetTitle || 'Spreadsheet'}" (versi orca-v1 siap).`
            : `Terhubung, tetapi deployment masih versi lama (${body.version || 'unknown'}). Deploy ulang Code.gs terbaru.`,
    };
}

export async function getActiveTargetKey(webhookUrl) {
    const cleanUrl = String(webhookUrl || '').trim();
    if (!cleanUrl) return '';
    if (targetKeyCache.has(cleanUrl)) return targetKeyCache.get(cleanUrl);
    try {
        const pingRes = await pingSheetsWebhook(cleanUrl);
        return pingRes.targetKey;
    } catch {
        return cleanUrl;
    }
}

/**
 * Previews matching for an array of Firestore log documents without writing to Sheets.
 */
export async function previewOrcaLogs(webhookUrl, logs, options = {}) {
    const allowFlexibleTime = options.allowFlexibleTime !== false;
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
    const items = logs.map(mapFirestoreLogToOrcaItem);
    const batches = buildBrandBatches(items);
    const allResults = [];
    let processedCount = 0;

    for (const batch of batches) {
        const body = await postToAppsScript(webhookUrl, {
            action: 'preview_orca',
            allowFlexibleTime,
            items: batch,
        });

        if (!body || !Array.isArray(body.results)) {
            throw new Error(body?.message || 'Respons pratinjau dari Apps Script tidak valid.');
        }

        allResults.push(...body.results);
        processedCount += batch.length;
        if (onProgress) onProgress(Math.min(processedCount, items.length), items.length);
    }

    return allResults;
}

/**
 * Commits previously matched items (each must include expectedSessionId) to Google Sheets.
 */
export async function syncOrcaLogs(webhookUrl, matchedItems, options = {}) {
    const allowFlexibleTime = options.allowFlexibleTime !== false;
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
    const batches = buildBrandBatches(matchedItems);
    const allResults = [];
    let processedCount = 0;

    for (const batch of batches) {
        const body = await postToAppsScript(webhookUrl, {
            action: 'sync_orca',
            allowFlexibleTime,
            items: batch,
        });

        if (!body || !Array.isArray(body.results)) {
            throw new Error(body?.message || 'Respons sinkronisasi dari Apps Script tidak valid.');
        }

        allResults.push(...body.results);
        processedCount += batch.length;
        if (onProgress) onProgress(Math.min(processedCount, matchedItems.length), matchedItems.length);
    }

    return allResults;
}

/**
 * Background auto-sync helper for a single newly saved session log.
 */
export async function autoSyncSingleLog(log) {
    const config = getSheetsSyncConfig();
    if (!config.autoSyncOnEnd || !isValidSheetsWebhook(config.webhookUrl)) {
        return { skipped: true, status: 'pending', message: 'Auto-sync nonaktif.' };
    }

    let targetKey = config.webhookUrl;
    try {
        targetKey = await getActiveTargetKey(config.webhookUrl);
    } catch {
        targetKey = config.webhookUrl;
    }

    try {
        const previewResults = await previewOrcaLogs(config.webhookUrl, [log], {
            allowFlexibleTime: config.allowFlexibleTime,
        });
        const preview = previewResults[0];

        if (!preview || !preview.success || !preview.sessionId) {
            const msg = String(preview?.message || '');
            if (msg.includes('Tab brand tidak ditemukan') || msg.includes('Sesi tidak cocok')) {
                try {
                    const staged = await postToAppsScript(config.webhookUrl, {
                        action: 'stage_orca',
                        allowFlexibleTime: config.allowFlexibleTime,
                        item: mapFirestoreLogToOrcaItem(log),
                    });
                    if (staged && staged.success) {
                        return {
                            skipped: false,
                            targetKey,
                            status: staged.status === 'synced' ? 'synced' : 'pending',
                            sessionId: staged.sessionId || null,
                            platforms: staged.platforms || [],
                            matchType: staged.matchType || null,
                            message: staged.message || 'Disimpan di antrean tunggu jadwal Sheet Tracker.',
                        };
                    }
                } catch {
                    // Fallback gracefully if Apps Script deployment has not yet enabled stage_orca
                }
            }
            return {
                skipped: false,
                targetKey,
                status: 'failed',
                message: preview?.message || 'Sesi tidak cocok di Sheet Tracker.',
            };
        }

        const item = {
            ...mapFirestoreLogToOrcaItem(log),
            expectedSessionId: preview.sessionId,
        };

        const syncResults = await syncOrcaLogs(config.webhookUrl, [item], {
            allowFlexibleTime: config.allowFlexibleTime,
        });
        const synced = syncResults[0];

        if (!synced || !synced.success) {
            return {
                skipped: false,
                targetKey,
                status: 'failed',
                message: synced?.message || 'Gagal menulis hasil ke Sheet Tracker.',
            };
        }

        return {
            skipped: false,
            targetKey,
            status: 'synced',
            sessionId: synced.sessionId,
            platforms: synced.platforms || [],
            matchType: synced.matchType || preview.matchType || 'exact',
            message: synced.message || 'Tersinkron',
        };
    } catch (err) {
        return {
            skipped: false,
            targetKey,
            status: 'failed',
            message: err?.message || 'Koneksi ke Google Apps Script gagal.',
        };
    }
}
