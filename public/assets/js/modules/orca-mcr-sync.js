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
 *  - Jakarta -> `orbiz-ls-dash`
 *  - Bandung -> `orbizls-bdg-system`
 * Preserves all existing MCR schedules and native group conventions.
 */
export async function syncOrcaSchedulesToMcr(orcaSchedules, branch, organization) {
    const branchName = normalizeMcrBranchName(branch);
    if (!Array.isArray(orcaSchedules) || orcaSchedules.length === 0) {
        return { branch: branchName, added: 0, updated: 0, unchanged: 0, skipped: 0, preservedExisting: 0 };
    }

    const { mcrRtdb, mcrAuth } = getMcrFirebaseClients(branchName);
    await ensureMcrAuth(mcrAuth, branchName);

    const existingMcr = await readExistingMcrSchedules(mcrRtdb);
    // Preserve Bandung's native `group: "ORCA"` convention for non-Reckitt schedules
    const normalizedExisting = branchName === 'Bandung'
        ? existingMcr.map(item => ({
            ...item,
            group: String(item?.group || 'ORCA').toUpperCase() === 'RECKITT' ? 'RECKITT' : 'ORBIZ',
        }))
        : existingMcr;

    const result = mergeOrcaSchedulesIntoMcr(normalizedExisting, orcaSchedules, branchName, organization);

    const finalMerged = branchName === 'Bandung'
        ? result.merged.map(item => ({
            ...item,
            group: String(item?.group || '').toUpperCase() === 'RECKITT' ? 'RECKITT' : 'ORCA',
        }))
        : result.merged;

    if (result.added > 0 || result.updated > 0) {
        await set(ref(mcrRtdb, 'fids_data'), JSON.stringify(finalMerged));
    }

    return {
        branch: branchName,
        added: result.added,
        updated: result.updated,
        unchanged: result.unchanged,
        skipped: result.skipped,
        preservedExisting: result.preservedExisting,
    };
}

/**
 * Safely clears ONLY ORCA-originated (`source === 'orca'`) schedules for (branch, organization)
 * from the matching branch's MCR `fids_data`. Leaves native MCR schedules 100% untouched.
 */
export async function clearOrcaSyncedSchedulesFromMcr(branch, organization) {
    const branchName = normalizeMcrBranchName(branch);
    const { mcrRtdb, mcrAuth } = getMcrFirebaseClients(branchName);
    await ensureMcrAuth(mcrAuth, branchName);

    const existingMcr = await readExistingMcrSchedules(mcrRtdb);
    const normalizedExisting = branchName === 'Bandung'
        ? existingMcr.map(item => ({
            ...item,
            group: String(item?.group || 'ORCA').toUpperCase() === 'RECKITT' ? 'RECKITT' : 'ORBIZ',
        }))
        : existingMcr;

    const { remaining, removed } = removeOrcaSyncedFromMcr(normalizedExisting, branchName, organization);

    if (removed > 0) {
        const finalRemaining = branchName === 'Bandung'
            ? remaining.map(item => ({
                ...item,
                group: String(item?.group || '').toUpperCase() === 'RECKITT' ? 'RECKITT' : 'ORCA',
            }))
            : remaining;
        await set(ref(mcrRtdb, 'fids_data'), JSON.stringify(finalRemaining));
    }

    return { branch: branchName, removed };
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

    const [logsSnap, rawSchedules, registrySnap] = await Promise.all([
        get(query(ref(mcrRtdb, 'orbiz_help_logs'), limitToLast(safeLimit))),
        readExistingMcrSchedules(mcrRtdb),
        get(ref(mcrRtdb, 'orbiz_help_system/studio_registry')),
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

    return { branch: branchName, logs, schedules, studioRegistry };
}

/**
 * Strictly read-only fetch of MCR operational logs (`orbiz_help_logs`),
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
    const errors = [];

    settled.forEach((res, idx) => {
        const bName = requestedBranches[idx];
        if (res.status === 'fulfilled') {
            logs.push(...res.value.logs);
            schedules.push(...res.value.schedules);
            studioRegistry.push(...res.value.studioRegistry);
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

    return {
        logs,
        schedules,
        studioRegistry,
        branchErrors: errors,
    };
}
