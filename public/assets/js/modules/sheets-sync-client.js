/**
 * ================================================
 *  ORCA + MCR — Standalone Google Sheets Sync Client
 *  Sends ALL AI Monitoring ORCA data and ALL MCR Logs
 *  (synced via 7 keys: Brand, Location, Studio, Host,
 *   Tanggal, Jam, Platform) directly to Google Sheets
 *  via standalone Apps Script (orca-mcr-v1).
 * ================================================
 */

import { normalizeOrcaSessionRecord } from './orca-mcr-log-sync.js';

export const SHEETS_SYNC_CONFIG_KEY = 'orca_mcr_sheets_sync_config_v2';
export const SHEETS_SYNC_STATUS_MAP_V2_KEY = 'orca_mcr_sheets_sync_status_map_v2';
const SESSION_BATCH_LIMIT = 50;
const MCR_BATCH_LIMIT = 100;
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
            throw new Error('Request ke Google Apps Script timeout (120 detik). Coba perkecil filter tanggal atau kirim per halaman.');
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

    const isStandaloneV1 = body.version === 'orca-mcr-v1';
    return {
        success: true,
        version: body.version || 'unknown',
        isStandaloneV1,
        spreadsheetId,
        spreadsheetTitle: body.spreadsheetTitle || '-',
        spreadsheetUrl: body.spreadsheetUrl || '',
        targetKey,
        sheets: Array.isArray(body.sheets) ? body.sheets : [],
        message: isStandaloneV1
            ? `Terhubung ke "${body.spreadsheetTitle || 'Spreadsheet'}" (versi orca-mcr-v1 siap).`
            : `Terhubung ke "${body.spreadsheetTitle || 'Spreadsheet'}", tetapi versi Apps Script (${body.version || 'unknown'}) bukan orca-mcr-v1. Salin & deploy Code.gs terbaru.`,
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

function dedupeItemsById(items) {
    const byId = new Map();
    for (const item of Array.isArray(items) ? items : []) {
        if (!item || !item.id) continue;
        const key = String(item.id).trim().replace(/^'/, '');
        if (!key) continue;
        byId.set(key, item);
    }
    return Array.from(byId.values());
}

async function sendInBatches(webhookUrl, action, items, batchSize, onProgress) {
    const list = dedupeItemsById(items);
    const allResults = [];
    let inserted = 0;
    let updated = 0;
    let duplicatesRemoved = 0;

    for (let i = 0; i < list.length; i += batchSize) {
        const batch = list.slice(i, i + batchSize);
        const body = await postToAppsScript(webhookUrl, {
            action,
            items: batch,
        });

        if (!body || !body.success) {
            throw new Error(body?.message || `Gagal menjalankan ${action} pada Google Apps Script.`);
        }

        inserted += Number(body.inserted || 0);
        updated += Number(body.updated || 0);
        duplicatesRemoved += Number(body.duplicatesRemoved || 0);
        if (Array.isArray(body.results)) {
            allResults.push(...body.results);
        }
        if (typeof onProgress === 'function') {
            onProgress(Math.min(i + batch.length, list.length), list.length);
        }
    }

    return {
        inserted,
        updated,
        duplicatesRemoved,
        totalProcessed: inserted + updated,
        results: allResults,
    };
}

/**
 * Triggers server-side deduplication on both AI_MONITORING_SYNC and MCR_LOGS_SYNC tabs.
 */
export async function deduplicateSpreadsheetSheets(webhookUrl) {
    const body = await postToAppsScript(webhookUrl, { action: 'deduplicate_sheets' });
    if (!body || !body.success) {
        throw new Error(body?.message || 'Gagal membersihkan duplikat pada Google Spreadsheet.');
    }
    return {
        success: true,
        aiDuplicatesRemoved: Number(body.aiDuplicatesRemoved || 0),
        mcrDuplicatesRemoved: Number(body.mcrDuplicatesRemoved || 0),
        duplicatesRemoved: Number(body.duplicatesRemoved || 0),
        message: body.message || 'Pembersihan duplikat selesai.',
    };
}

/**
 * Syncs unified ORCA AI Monitoring + matched MCR summary rows directly to Spreadsheet (`AI_MONITORING_SYNC`).
 */
export async function syncUnifiedSessionsToSheets(webhookUrl, unifiedSessions, options = {}) {
    return await sendInBatches(
        webhookUrl,
        'sync_unified_sessions',
        unifiedSessions,
        SESSION_BATCH_LIMIT,
        options.onProgress
    );
}

/**
 * Syncs individual MCR operational log rows directly to Spreadsheet (`MCR_LOGS_SYNC`).
 */
export async function syncMcrLogsToSheets(webhookUrl, mcrLogs, options = {}) {
    return await sendInBatches(
        webhookUrl,
        'sync_mcr_logs',
        mcrLogs,
        MCR_BATCH_LIMIT,
        options.onProgress
    );
}

/**
 * Background auto-sync helper when an Operator ends a session in monitor.html.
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
        const normalized = {
            ...normalizeOrcaSessionRecord(log),
            syncMatchType: 'orca_only',
            mcrLogCount: 0,
            mcrManualHelpCount: 0,
            mcrManualHelpSeconds: 0,
            mcrMicSilenceCount: 0,
            mcrMicSilenceSeconds: 0,
            mcrBackupCount: 0,
            mcrBackupSeconds: 0,
            mcrAcknowledgeCount: 0,
            mcrSystemCount: 0,
            mcrLiveIds: '-',
            mcrActivitiesSummary: '-',
        };

        const res = await syncUnifiedSessionsToSheets(config.webhookUrl, [normalized]);
        const first = res.results[0];
        return {
            skipped: false,
            targetKey,
            status: 'synced',
            sheetName: 'AI_MONITORING_SYNC',
            row: first?.row || null,
            message: 'Tersinkron otomatis ke Spreadsheet.',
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
