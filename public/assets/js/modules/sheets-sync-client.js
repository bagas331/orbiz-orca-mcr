/**
 * ================================================
 *  ORCA + MCR — Standalone Google Sheets Sync Client (orca-mcr-v2)
 *  Sends ONE unified Live Streaming table (ORCA AI Monitoring +
 *  synced MCR live logs joined by 7 keys: Brand, Location, Studio,
 *  Host, Tanggal, Jam, Platform) directly to `LIVE_STREAMING_SYNC`.
 * ================================================
 */

import { normalizeOrcaSessionRecord } from './orca-mcr-log-sync.js';

export const SHEETS_SYNC_CONFIG_KEY = 'orca_mcr_sheets_sync_config_v2';
export const SHEETS_SYNC_STATUS_MAP_V2_KEY = 'orca_mcr_sheets_sync_status_map_v2';
const BATCH_LIMIT = 50;
const REQUEST_TIMEOUT_MS = 120000;
const targetKeyCache = new Map();

export function resolveSyncTargetKey(targetOrUrl) {
    if (typeof targetOrUrl === 'string' && targetOrUrl.trim()) {
        return targetOrUrl.trim();
    }
    return getSheetsSyncConfig().webhookUrl || '__default__';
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
            sheetName: syncMeta.sheetName || null,
            row: syncMeta.row || null,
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
        webhookUrl: '',
        autoSyncOnEnd: true,
        allowFlexibleTime: true,
    };
    try {
        const raw = localStorage.getItem(SHEETS_SYNC_CONFIG_KEY);
        if (!raw) return defaults;
        const parsed = JSON.parse(raw);
        const cleanUrl = typeof parsed.webhookUrl === 'string' ? parsed.webhookUrl.trim() : '';
        return {
            webhookUrl: isValidSheetsWebhook(cleanUrl) ? cleanUrl : '',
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

export function normalizeLogDate(log) {
    const raw = String(log?.dateDay || log?.date || '').trim();
    if (raw) {
        const isoMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;

        const dmyMatch = raw.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/);
        if (dmyMatch) {
            const yyyy = dmyMatch[3].length === 2 ? `20${dmyMatch[3]}` : dmyMatch[3];
            return `${yyyy}-${dmyMatch[2].padStart(2, '0')}-${dmyMatch[1].padStart(2, '0')}`;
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

async function postToAppsScript(webhookUrl, payload) {
    if (!isValidSheetsWebhook(webhookUrl)) {
        throw new Error('URL Google Apps Script tidak valid. Harus berawal https://script.google.com/macros/s/... dan berakhiran /exec.');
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

        return await res.json();
    } catch (err) {
        if (err && err.name === 'AbortError') {
            throw new Error('Request ke Google Apps Script timeout (120 detik). Coba perkecil filter tanggal atau pilih sebagian baris.');
        }
        throw err;
    } finally {
        clearTimeout(timer);
    }
}

export async function pingSheetsWebhook(webhookUrl) {
    const body = await postToAppsScript(webhookUrl, { action: 'ping' });
    if (!body || !body.success) {
        throw new Error(body?.message || 'Koneksi ke Apps Script ditolak.');
    }
    const spreadsheetId = String(body.spreadsheetId || '').trim();
    const targetKey = spreadsheetId || webhookUrl.trim();
    targetKeyCache.set(webhookUrl.trim(), targetKey);

    const isLatestV2 = body.version === 'orca-mcr-v2';
    return {
        success: true,
        version: body.version || 'unknown',
        isLatestV2,
        spreadsheetId,
        spreadsheetTitle: body.spreadsheetTitle || '-',
        spreadsheetUrl: body.spreadsheetUrl || '',
        targetKey,
        sheets: Array.isArray(body.sheets) ? body.sheets : [],
        message: isLatestV2
            ? `Terhubung ke "${body.spreadsheetTitle || 'Spreadsheet'}" (versi orca-mcr-v2 siap • tab LIVE_STREAMING_SYNC).`
            : `Terhubung ke "${body.spreadsheetTitle || 'Spreadsheet'}", tetapi versi Apps Script (${body.version || 'unknown'}) bukan orca-mcr-v2. Klik "Salin Code.gs" & update deployment Apps Script Anda.`,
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

function dedupeItemsBySyncKey(items) {
    const byKey = new Map();
    for (const item of Array.isArray(items) ? items : []) {
        if (!item) continue;
        const key = String(item.syncKey || item.id || '').trim().replace(/^'/, '');
        if (!key) continue;
        byKey.set(key, item);
    }
    return Array.from(byKey.values());
}

/**
 * Syncs unified live streaming rows (ORCA AI Monitoring + synced MCR logs)
 * directly into the single `LIVE_STREAMING_SYNC` Google Spreadsheet tab.
 */
export async function syncLiveStreamingToSheets(webhookUrl, liveRows, options = {}) {
    const list = dedupeItemsBySyncKey(liveRows);
    const allResults = [];
    let inserted = 0;
    let updated = 0;
    let upgraded = 0;
    let skipped = 0;
    let duplicatesRemoved = 0;

    for (let i = 0; i < list.length; i += BATCH_LIMIT) {
        const batch = list.slice(i, i + BATCH_LIMIT);
        const body = await postToAppsScript(webhookUrl, {
            action: 'sync_live_streaming',
            items: batch,
        });

        if (!body || !body.success) {
            throw new Error(body?.message || 'Gagal mengirim data live streaming ke Google Apps Script.');
        }

        inserted += Number(body.inserted || 0);
        updated += Number(body.updated || 0);
        upgraded += Number(body.upgraded || 0);
        skipped += Number(body.skipped || 0);
        duplicatesRemoved += Number(body.duplicatesRemoved || 0);
        if (Array.isArray(body.results)) {
            allResults.push(...body.results);
        }
        if (typeof options.onProgress === 'function') {
            options.onProgress(Math.min(i + batch.length, list.length), list.length);
        }
    }

    return {
        inserted,
        updated,
        upgraded,
        skipped,
        duplicatesRemoved,
        totalProcessed: inserted + updated + upgraded,
        results: allResults,
    };
}

/**
 * Triggers server-side deduplication on `LIVE_STREAMING_SYNC`.
 */
export async function deduplicateSpreadsheetSheets(webhookUrl) {
    const body = await postToAppsScript(webhookUrl, { action: 'deduplicate_sheets' });
    if (!body || !body.success) {
        throw new Error(body?.message || 'Gagal membersihkan duplikat pada Google Spreadsheet.');
    }
    return {
        success: true,
        duplicatesRemoved: Number(body.duplicatesRemoved || 0),
        message: body.message || 'Pembersihan duplikat selesai.',
    };
}

/**
 * Background auto-sync helper when an Operator ends a live session in monitor.html.
 */
export async function autoSyncSingleLog(log) {
    const config = getSheetsSyncConfig();
    if (!config.autoSyncOnEnd || !isValidSheetsWebhook(config.webhookUrl)) {
        return { skipped: true, status: 'pending', message: 'Auto-sync nonaktif atau URL Apps Script belum diatur.' };
    }

    let targetKey = config.webhookUrl;
    try {
        targetKey = await getActiveTargetKey(config.webhookUrl);
    } catch {
        targetKey = config.webhookUrl;
    }

    try {
        const base = normalizeOrcaSessionRecord(log);
        const row = {
            ...base,
            id: base.syncKey,
            hasAiData: true,
            hasMcrData: false,
            syncMatchType: 'orca_only',
            mcrLogCount: 0,
            mcrManualHelpCount: 0,
            mcrManualHelpSeconds: 0,
            mcrMicSilenceCount: 0,
            mcrMicSilenceSeconds: 0,
            mcrBackupCount: 0,
            mcrBackupSeconds: 0,
            mcrAcknowledgeCount: 0,
            mcrLiveIds: '-',
            mcrActivitiesSummary: '-',
        };

        const res = await syncLiveStreamingToSheets(config.webhookUrl, [row]);
        const first = res.results[0];
        return {
            skipped: false,
            targetKey,
            status: 'synced',
            sheetName: 'LIVE_STREAMING_SYNC',
            row: first?.row || null,
            message: 'Tersinkron otomatis ke LIVE_STREAMING_SYNC.',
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
