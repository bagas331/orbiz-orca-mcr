/**
 * ================================================
 *  ORCA <-> MCR Multi-Branch Safe Sync Bridge
 *  Supports BOTH isolated named Firebase Modular apps:
 *   - Jakarta -> `orbiz-ls-dash`
 *   - Bandung -> `orbizls-bdg-system`
 *  Strictly preserves all existing database structures.
 * ================================================
 */

import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import { getDatabase, ref, get, set, query, limitToLast } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-database.js";
import { getAuth, signInAnonymously } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";
import {
    groupOrcaItemsByMcrBranch,
    mergeOrcaSchedulesIntoMcr,
    removeOrcaSyncedFromMcr,
} from "./mcr-schedule-mapper.js";

const STORAGE_ORCA_TO_MCR_AUTOSYNC_KEY = 'orca_mcr_auto_sync';
const DEFAULT_MAX_LOGS_PER_BRANCH = 5000;

export const MCR_BRANCH_CONFIGS = {
    Jakarta: {
        appName: 'mcr-rtdb-jakarta',
        defaultGroup: 'ORBIZ',
        firebaseConfig: {
            apiKey: "AIzaSyCcRkeK6_0aOM052_X1qtxJJQ5Hc3m4dq4",
            authDomain: "orbiz-ls-dash.firebaseapp.com",
            databaseURL: "https://orbiz-ls-dash-default-rtdb.firebaseio.com",
            projectId: "orbiz-ls-dash",
            storageBucket: "orbiz-ls-dash.firebasestorage.app"
        },
    },
    Bandung: {
        appName: 'mcr-rtdb-bandung',
        defaultGroup: 'ORCA',
        firebaseConfig: {
            apiKey: "AIzaSyB6JBuKsQ0QEwm7ltfM1v-R4KKLqNE24mw",
            authDomain: "orbizls-bdg-system.firebaseapp.com",
            databaseURL: "https://orbizls-bdg-system-default-rtdb.asia-southeast1.firebasedatabase.app",
            projectId: "orbizls-bdg-system",
            storageBucket: "orbizls-bdg-system.firebasestorage.app",
            messagingSenderId: "235806090214",
            appId: "1:235806090214:web:0b51a4420032f3e731ec27"
        },
    },
};

const clientCache = new Map();

export function normalizeMcrBranchName(branch) {
    const val = String(branch || '').trim().toLowerCase();
    if (val === 'bandung' || val === 'bdg') return 'Bandung';
    return 'Jakarta';
}

export function getMcrBranchMeta(branch = 'Jakarta') {
    const branchName = normalizeMcrBranchName(branch);
    const cfg = MCR_BRANCH_CONFIGS[branchName];
    return {
        branch: branchName,
        code: branchName === 'Bandung' ? 'BDG' : 'JKT',
        dbProjectId: cfg.firebaseConfig.projectId,
        defaultGroup: cfg.defaultGroup,
    };
}

function getMcrFirebaseClients(branch = 'Jakarta') {
    const branchName = normalizeMcrBranchName(branch);
    if (!clientCache.has(branchName)) {
        const cfg = MCR_BRANCH_CONFIGS[branchName];
        const existingApp = getApps().find(a => a.name === cfg.appName);
        const mcrApp = existingApp || initializeApp(cfg.firebaseConfig, cfg.appName);
        clientCache.set(branchName, {
            branchName,
            mcrRtdb: getDatabase(mcrApp),
            mcrAuth: getAuth(mcrApp),
            defaultGroup: cfg.defaultGroup,
        });
    }
    return clientCache.get(branchName);
}

async function ensureMcrAuth(mcrAuth, branchName) {
    if (!mcrAuth.currentUser) {
        try {
            await signInAnonymously(mcrAuth);
        } catch (err) {
            // Bandung RTDB allows direct access without anonymous auth enabled
            console.warn(`[ORCA->MCR Sync:${branchName}] Anonymous auth skipped:`, err?.message || err);
        }
    }
}

async function readExistingMcrSchedules(mcrRtdb) {
    const snapshot = await get(ref(mcrRtdb, 'fids_data'));
    const raw = snapshot.val();
    if (!raw) return [];
    if (Array.isArray(raw)) return raw;
    try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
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

export function getOrcaToMcrAutoSyncEnabled() {
    const saved = localStorage.getItem(STORAGE_ORCA_TO_MCR_AUTOSYNC_KEY);
    return saved === null ? true : saved === 'true';
}

export function setOrcaToMcrAutoSyncEnabled(enabled) {
    localStorage.setItem(STORAGE_ORCA_TO_MCR_AUTOSYNC_KEY, String(Boolean(enabled)));
    return getOrcaToMcrAutoSyncEnabled();
}

/**
 * Non-destructively sync ORCA schedules into the matching branch's MCR RTDB (`fids_data`):
 *  - Jakarta -> `orbiz-ls-dash` (group `ORBIZ` / `RECKITT`)
 *  - Bandung -> `orbizls-bdg-system` (group `ORCA` / `RECKITT`)
 * Automatically routes each row by its explicit Location/Studio branch hint
 * (`Jakarta`/`JKT` vs `Bandung`/`BDG`), falling back to `branch`, so Bandung schedules
 * never pollute MCR Jakarta (and vice versa).
 */
export async function syncOrcaSchedulesToMcr(orcaSchedules, branch, organization) {
    const fallbackBranch = normalizeMcrBranchName(branch);
    const fallbackMeta = getMcrBranchMeta(fallbackBranch);
    if (!Array.isArray(orcaSchedules) || orcaSchedules.length === 0) {
        return {
            branch: fallbackMeta.branch,
            code: fallbackMeta.code,
            dbProjectId: fallbackMeta.dbProjectId,
            added: 0,
            updated: 0,
            unchanged: 0,
            skipped: 0,
            preservedExisting: 0,
            branches: [],
        };
    }

    const buckets = groupOrcaItemsByMcrBranch(orcaSchedules, fallbackBranch);
    const branchResults = [];
    let totalAdded = 0;
    let totalUpdated = 0;
    let totalUnchanged = 0;
    let totalSkipped = 0;
    let totalPreserved = 0;

    for (const bucket of buckets) {
        const targetBranch = normalizeMcrBranchName(bucket.branch);
        const meta = getMcrBranchMeta(targetBranch);
        const { mcrRtdb, mcrAuth } = getMcrFirebaseClients(targetBranch);
        await ensureMcrAuth(mcrAuth, targetBranch);

        const existingMcr = await readExistingMcrSchedules(mcrRtdb);
        const result = mergeOrcaSchedulesIntoMcr(existingMcr, bucket.items, targetBranch, organization);

        const finalMerged = targetBranch === 'Bandung'
            ? result.merged.map(item => ({
                ...item,
                group: String(item?.group || '').toUpperCase() === 'RECKITT' ? 'RECKITT' : 'ORCA',
            }))
            : result.merged;

        if (result.added > 0 || result.updated > 0) {
            await set(ref(mcrRtdb, 'fids_data'), JSON.stringify(finalMerged));
        }

        totalAdded += result.added;
        totalUpdated += result.updated;
        totalUnchanged += result.unchanged;
        totalSkipped += result.skipped;
        totalPreserved += result.preservedExisting;

        branchResults.push({
            branch: meta.branch,
            code: meta.code,
            dbProjectId: meta.dbProjectId,
            total: bucket.items.length,
            added: result.added,
            updated: result.updated,
            unchanged: result.unchanged,
            skipped: result.skipped,
            preservedExisting: result.preservedExisting,
        });
    }

    const primarySummaryBranch = branchResults.length === 1
        ? branchResults[0].branch
        : branchResults.map(r => r.branch).join(' & ');
    const primarySummaryCode = branchResults.length === 1
        ? branchResults[0].code
        : branchResults.map(r => r.code).join('+');
    const primarySummaryDb = branchResults.length === 1
        ? branchResults[0].dbProjectId
        : branchResults.map(r => r.dbProjectId).join(', ');

    return {
        branch: primarySummaryBranch,
        code: primarySummaryCode,
        dbProjectId: primarySummaryDb,
        added: totalAdded,
        updated: totalUpdated,
        unchanged: totalUnchanged,
        skipped: totalSkipped,
        preservedExisting: totalPreserved,
        branches: branchResults,
    };
}

/**
 * Safely clears ONLY ORCA-originated (`source === 'orca'`) schedules for (branch, organization)
 * from the matching branch's MCR `fids_data`. Leaves native MCR schedules 100% untouched.
 */
export async function clearOrcaSyncedSchedulesFromMcr(branch, organization) {
    const branchName = normalizeMcrBranchName(branch);
    const meta = getMcrBranchMeta(branchName);
    const { mcrRtdb, mcrAuth } = getMcrFirebaseClients(branchName);
    await ensureMcrAuth(mcrAuth, branchName);

    const existingMcr = await readExistingMcrSchedules(mcrRtdb);
    const { remaining, removed } = removeOrcaSyncedFromMcr(existingMcr, branchName, organization);

    if (removed > 0) {
        const finalRemaining = branchName === 'Bandung'
            ? remaining.map(item => ({
                ...item,
                group: String(item?.group || '').toUpperCase() === 'RECKITT' ? 'RECKITT' : 'ORCA',
            }))
            : remaining;
        await set(ref(mcrRtdb, 'fids_data'), JSON.stringify(finalRemaining));
    }

    return {
        branch: meta.branch,
        code: meta.code,
        dbProjectId: meta.dbProjectId,
        removed,
    };
}

/**
 * Read-only fetch of a single MCR branch (`Jakarta` or `Bandung`).
 * Uses `limitToLast` on `orbiz_help_logs` so large databases (Bandung: 50,000+ logs) load fast.
 */
async function fetchSingleBranchMcrDataset(branchName, maxLogsPerBranch) {
    const { mcrRtdb, mcrAuth, defaultGroup } = getMcrFirebaseClients(branchName);
    await ensureMcrAuth(mcrAuth, branchName);

    const safeLimit = Number.isInteger(maxLogsPerBranch) && maxLogsPerBranch > 0
        ? Math.min(maxLogsPerBranch, 15000)
        : DEFAULT_MAX_LOGS_PER_BRANCH;

    const [logsSnap, rawSchedules, registrySnap, sessionsSnap] = await Promise.all([
        get(query(ref(mcrRtdb, 'orbiz_help_logs'), limitToLast(safeLimit))),
        readExistingMcrSchedules(mcrRtdb),
        get(ref(mcrRtdb, 'orbiz_help_system/studio_registry')),
        get(query(ref(mcrRtdb, 'orbiz_mcr_sessions'), limitToLast(60))).catch(() => null),
    ]);

    const rawLogsObj = logsSnap.val();
    const logs = [];
    if (rawLogsObj && typeof rawLogsObj === 'object') {
        for (const [id, val] of Object.entries(rawLogsObj)) {
            if (!val || typeof val !== 'object') continue;
            logs.push({
                id,
                ...val,
                branch: branchName,
                location: val.location || branchName,
            });
        }
    }
    logs.sort((a, b) => (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0));

    const schedules = (Array.isArray(rawSchedules) ? rawSchedules : [])
        .filter(s => s && typeof s === 'object')
        .map(s => ({
            ...s,
            branch: branchName,
            location: s.location || branchName,
        }));

    const rawRegistry = registrySnap.val();
    let studioRegistry = [];
    if (rawRegistry && typeof rawRegistry === 'object' && Object.keys(rawRegistry).length > 0) {
        studioRegistry = Object.values(rawRegistry)
            .filter(item => item && typeof item === 'object' && item.id)
            .map(item => ({
                ...item,
                branch: branchName,
                location: branchName,
            }))
            .sort((a, b) => String(a.id).localeCompare(String(b.id), undefined, { numeric: true }));
    } else {
        // Read-only fallback for Bandung (`Studio 1`..`Studio 30` directly under `orbiz_help_system`)
        const helpSysSnap = await get(ref(mcrRtdb, 'orbiz_help_system'));
        studioRegistry = deriveStudioRegistryReadOnly(helpSysSnap.val(), branchName, defaultGroup);
    }

    // Read-only flatten of zero-incident monitored sessions (`orbiz_mcr_sessions/{YYYY-MM-DD}/{sessionKey}`)
    const sessionRecords = [];
    const rawSessionsByDate = sessionsSnap && typeof sessionsSnap.val === 'function' ? sessionsSnap.val() : null;
    if (rawSessionsByDate && typeof rawSessionsByDate === 'object') {
        for (const [dateKey, dayMap] of Object.entries(rawSessionsByDate)) {
            if (!dayMap || typeof dayMap !== 'object') continue;
            for (const [sessKey, rec] of Object.entries(dayMap)) {
                if (!rec || typeof rec !== 'object') continue;
                sessionRecords.push({
                    id: `sess:${branchName}:${dateKey}:${sessKey}`,
                    ...rec,
                    date: rec.date || dateKey,
                    branch: branchName,
                    location: rec.location || branchName,
                    source: 'mcr_session',
                    activityType: 'SESSION_MONITORED',
                    timestamp: Number(rec.timestamp || rec.updatedAt) || 0,
                });
            }
        }
    }
    sessionRecords.sort((a, b) => (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0));

    return { branch: branchName, logs, schedules, studioRegistry, sessionRecords };
}

/**
 * Strictly read-only fetch of MCR operational logs (`orbiz_help_logs`),
 * zero-incident monitored sessions (`orbiz_mcr_sessions`),
 * schedules (`fids_data`), and studio registry across BOTH Jakarta & Bandung
 * (or a subset specified in `options.branches`).
 */
export async function fetchMcrLogsDataset(options = {}) {
    const requestedBranches = Array.isArray(options.branches) && options.branches.length > 0
        ? [...new Set(options.branches.map(normalizeMcrBranchName))]
        : Object.keys(MCR_BRANCH_CONFIGS);
    const maxLogsPerBranch = options.maxLogsPerBranch || DEFAULT_MAX_LOGS_PER_BRANCH;

    const settled = await Promise.allSettled(
        requestedBranches.map(b => fetchSingleBranchMcrDataset(b, maxLogsPerBranch))
    );

    const logs = [];
    const schedules = [];
    const studioRegistry = [];
    const sessionRecords = [];
    const errors = [];

    settled.forEach((res, idx) => {
        const bName = requestedBranches[idx];
        if (res.status === 'fulfilled') {
            logs.push(...res.value.logs);
            schedules.push(...res.value.schedules);
            studioRegistry.push(...res.value.studioRegistry);
            if (Array.isArray(res.value.sessionRecords)) {
                sessionRecords.push(...res.value.sessionRecords);
            }
        } else {
            const msg = res.reason?.message || String(res.reason || 'Unknown error');
            console.warn(`[MCR Fetch:${bName}] Gagal memuat:`, msg);
            errors.push({ branch: bName, message: msg });
        }
    });

    if (errors.length === requestedBranches.length && errors.length > 0) {
        throw new Error(errors.map(e => `${e.branch}: ${e.message}`).join(' | '));
    }

    logs.sort((a, b) => (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0));
    sessionRecords.sort((a, b) => (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0));

    return {
        logs,
        schedules,
        studioRegistry,
        sessionRecords,
        branchErrors: errors,
    };
}
