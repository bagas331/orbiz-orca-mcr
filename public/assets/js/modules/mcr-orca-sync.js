/**
 * ================================================
 *  MCR -> ORCA Master Control Auto-Sync Bridge
 *  Runs on ORCA's isolated Modular Firebase v10.8.0
 *  instance (ai-monitoring-orca-8cfb3), preventing any
 *  collision with MCR's Compat RTDB instance (orbiz-ls-dash).
 * ================================================
 */

import { BRANCHES } from './config.js';
import {
    upsertSchedules,
    deleteMcrSyncedSchedule,
    clearMcrSyncedSchedules,
} from './firebase-db.js';
import {
    groupMcrItemsForOrca,
    mapMcrGroupToOrganization,
    mapMcrItemToOrcaDoc,
} from './mcr-schedule-mapper.js';

const STORAGE_BRANCH_KEY = 'mcr_orca_target_branch';
const STORAGE_AUTOSYNC_KEY = 'mcr_orca_auto_sync';

function getSettings() {
    const savedBranch = localStorage.getItem(STORAGE_BRANCH_KEY) || (BRANCHES[0]?.name || 'Jakarta');
    const validBranch = BRANCHES.some(b => b.name === savedBranch)
        ? savedBranch
        : (BRANCHES[0]?.name || 'Jakarta');
    const savedAuto = localStorage.getItem(STORAGE_AUTOSYNC_KEY);
    return {
        branch: validBranch,
        autoSync: savedAuto === null ? true : savedAuto === 'true',
    };
}

function saveSettings({ branch, autoSync } = {}) {
    if (branch && BRANCHES.some(b => b.name === branch)) {
        localStorage.setItem(STORAGE_BRANCH_KEY, branch);
    }
    if (typeof autoSync === 'boolean') {
        localStorage.setItem(STORAGE_AUTOSYNC_KEY, String(autoSync));
    }
    return getSettings();
}

/**
 * Non-destructively sync an array of MCR schedules to ORCA Firestore (`schedules`).
 * Preserves all unrelated/existing schedules inside ORCA Firestore.
 */
async function syncSchedules(mcrItems, options = {}) {
    const settings = getSettings();
    const targetBranch = options.branch || settings.branch;
    const { buckets, skipped } = groupMcrItemsForOrca(mcrItems, targetBranch);

    const totals = {
        added: 0,
        updated: 0,
        unchanged: 0,
        preservedExisting: 0,
        skipped,
        buckets: [],
    };

    for (const bucket of buckets) {
        const res = await upsertSchedules(bucket.items, bucket.branch, bucket.organization);
        totals.added += res.added;
        totals.updated += res.updated;
        totals.unchanged += res.unchanged;
        totals.preservedExisting += res.preservedExisting;
        totals.buckets.push({
            branch: bucket.branch,
            organization: bucket.organization,
            ...res,
        });
    }

    return totals;
}

/**
 * Safely delete a single MCR-synced schedule from ORCA Firestore (matched by mcrId + source='mcr').
 */
async function deleteSyncedSchedule(mcrId, item = null, options = {}) {
    const settings = getSettings();
    const mapped = item ? mapMcrItemToOrcaDoc(item, options.branch || settings.branch) : null;
    return await deleteMcrSyncedSchedule(
        mcrId,
        mapped?.branch || null,
        mapped?.organization || null
    );
}

/**
 * Safely remove ONLY MCR-synced records for a given MCR group ("ORBIZ" / "RECKITT").
 */
async function clearSyncedGroup(mcrGroup, options = {}) {
    const settings = getSettings();
    const targetBranch = options.branch || settings.branch;
    const org = mapMcrGroupToOrganization(mcrGroup);
    return await clearMcrSyncedSchedules(targetBranch, org);
}

const McrOrcaSync = {
    getBranches: () => BRANCHES.map(b => ({ ...b })),
    getSettings,
    saveSettings,
    mapMcrItemToOrcaDoc,
    mapMcrGroupToOrganization,
    syncSchedules,
    deleteSyncedSchedule,
    clearSyncedGroup,
};

window.McrOrcaSync = McrOrcaSync;
window.dispatchEvent(new CustomEvent('mcr-orca-sync-ready', { detail: McrOrcaSync }));

export default McrOrcaSync;
