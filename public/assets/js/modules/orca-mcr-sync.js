/**
 * ================================================
 *  ORCA -> MCR (fids_data RTDB) Safe Sync Bridge
 *  Uses an isolated named Firebase Modular app
 *  ('mcr-rtdb-bridge' -> orbiz-ls-dash) so it never
 *  collides with ORCA's default Firebase app.
 * ================================================
 */

import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import { getDatabase, ref, get, set } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-database.js";
import { getAuth, signInAnonymously } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";
import {
    mergeOrcaSchedulesIntoMcr,
    removeOrcaSyncedFromMcr,
} from "./mcr-schedule-mapper.js";

const MCR_APP_NAME = 'mcr-rtdb-bridge';
const STORAGE_ORCA_TO_MCR_AUTOSYNC_KEY = 'orca_mcr_auto_sync';

const MCR_FIREBASE_CONFIG = {
    apiKey: "AIzaSyCcRkeK6_0aOM052_X1qtxJJQ5Hc3m4dq4",
    authDomain: "orbiz-ls-dash.firebaseapp.com",
    databaseURL: "https://orbiz-ls-dash-default-rtdb.firebaseio.com",
    projectId: "orbiz-ls-dash",
    storageBucket: "orbiz-ls-dash.firebasestorage.app"
};

let mcrRtdbInstance = null;
let mcrAuthInstance = null;

function getMcrFirebaseClients() {
    if (!mcrRtdbInstance) {
        const existingApp = getApps().find(a => a.name === MCR_APP_NAME);
        const mcrApp = existingApp || initializeApp(MCR_FIREBASE_CONFIG, MCR_APP_NAME);
        mcrRtdbInstance = getDatabase(mcrApp);
        mcrAuthInstance = getAuth(mcrApp);
    }
    return { mcrRtdb: mcrRtdbInstance, mcrAuth: mcrAuthInstance };
}

async function ensureMcrAuth(mcrAuth) {
    if (!mcrAuth.currentUser) {
        try {
            await signInAnonymously(mcrAuth);
        } catch (err) {
            console.warn('[ORCA->MCR Sync] Anonymous auth warning (continuing):', err?.message || err);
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

export function getOrcaToMcrAutoSyncEnabled() {
    const saved = localStorage.getItem(STORAGE_ORCA_TO_MCR_AUTOSYNC_KEY);
    return saved === null ? true : saved === 'true';
}

export function setOrcaToMcrAutoSyncEnabled(enabled) {
    localStorage.setItem(STORAGE_ORCA_TO_MCR_AUTOSYNC_KEY, String(Boolean(enabled)));
    return getOrcaToMcrAutoSyncEnabled();
}

/**
 * Non-destructively sync ORCA schedules into MCR RTDB (`fids_data`).
 * Preserves all existing MCR schedules (other dates, other groups, and manual entries).
 */
export async function syncOrcaSchedulesToMcr(orcaSchedules, branch, organization) {
    if (!Array.isArray(orcaSchedules) || orcaSchedules.length === 0) {
        return { added: 0, updated: 0, unchanged: 0, skipped: 0, preservedExisting: 0 };
    }

    const { mcrRtdb, mcrAuth } = getMcrFirebaseClients();
    await ensureMcrAuth(mcrAuth);

    const existingMcr = await readExistingMcrSchedules(mcrRtdb);
    const result = mergeOrcaSchedulesIntoMcr(existingMcr, orcaSchedules, branch, organization);

    if (result.added > 0 || result.updated > 0) {
        await set(ref(mcrRtdb, 'fids_data'), JSON.stringify(result.merged));
    }

    return {
        added: result.added,
        updated: result.updated,
        unchanged: result.unchanged,
        skipped: result.skipped,
        preservedExisting: result.preservedExisting,
    };
}

/**
 * Safely clears ONLY ORCA-originated (`source === 'orca'`) schedules for (branch, organization)
 * from MCR `fids_data`. Leaves native MCR schedules 100% untouched.
 */
export async function clearOrcaSyncedSchedulesFromMcr(branch, organization) {
    const { mcrRtdb, mcrAuth } = getMcrFirebaseClients();
    await ensureMcrAuth(mcrAuth);

    const existingMcr = await readExistingMcrSchedules(mcrRtdb);
    const { remaining, removed } = removeOrcaSyncedFromMcr(existingMcr, branch, organization);

    if (removed > 0) {
        await set(ref(mcrRtdb, 'fids_data'), JSON.stringify(remaining));
    }

    return { removed };
}

/**
 * Strictly read-only fetch of MCR operational logs (`orbiz_help_logs`),
 * schedules (`fids_data`), and studio registry (`orbiz_help_system/studio_registry`)
 * for enriching and synchronizing MCR logs with ORCA AI Monitoring sessions.
 */
export async function fetchMcrLogsDataset() {
    const { mcrRtdb, mcrAuth } = getMcrFirebaseClients();
    await ensureMcrAuth(mcrAuth);

    const [logsSnap, schedules, registrySnap] = await Promise.all([
        get(ref(mcrRtdb, 'orbiz_help_logs')),
        readExistingMcrSchedules(mcrRtdb),
        get(ref(mcrRtdb, 'orbiz_help_system/studio_registry')),
    ]);

    const rawLogsObj = logsSnap.val();
    const logs = [];
    if (rawLogsObj && typeof rawLogsObj === 'object') {
        for (const [id, val] of Object.entries(rawLogsObj)) {
            if (!val || typeof val !== 'object') continue;
            logs.push({ id, ...val });
        }
    }
    logs.sort((a, b) => (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0));

    const rawRegistry = registrySnap.val();
    const studioRegistry = rawRegistry && typeof rawRegistry === 'object'
        ? Object.values(rawRegistry)
            .filter(item => item && typeof item === 'object' && item.id)
            .sort((a, b) => String(a.id).localeCompare(String(b.id), undefined, { numeric: true }))
        : [];

    return {
        logs,
        schedules: Array.isArray(schedules) ? schedules : [],
        studioRegistry,
    };
}
