/**
 * ================================================
 *  ORBIZ — Unified Management Data Hub Controller
 *  Coordinates Upload Schedule & ORCA Sheet Tracker Sync
 *  without duplicating business logic.
 * ================================================
 */

const VALID_TABS = ['schedule', 'sheets-sync'];

function getRequestedTab() {
    const params = new URLSearchParams(window.location.search);
    const tab = (params.get('tab') || '').trim().toLowerCase();
    return VALID_TABS.includes(tab) ? tab : 'schedule';
}

function readAuthSession() {
    try {
        return JSON.parse(sessionStorage.getItem('orca_auth') || 'null');
    } catch {
        return null;
    }
}

const initialTab = getRequestedTab();
const authData = readAuthSession();

// Enforce authentication before loading either workspace
if (!authData || (authData.role !== 'admin' && authData.role !== 'superadmin')) {
    const nextTarget =
        initialTab === 'sheets-sync'
            ? 'data-management.html?tab=sheets-sync'
            : 'data-management.html';
    window.location.href = `login.html?next=${encodeURIComponent(nextTarget)}`;
}

const userEl = document.getElementById('dm-user');
const roleEl = document.getElementById('dm-role');
if (authData) {
    if (userEl) userEl.textContent = authData.username || 'User';
    if (roleEl) roleEl.textContent = authData.role || '';
}

const btnTabSchedule = document.getElementById('tab-btn-schedule');
const btnTabSheets = document.getElementById('tab-btn-sheets');
const frameSchedule = document.getElementById('frame-schedule');
const frameSheets = document.getElementById('frame-sheets');
const restrictedBox = document.getElementById('sheets-restricted');
const standaloneLink = document.getElementById('dm-open-standalone');
const dmNavMcrLink = document.getElementById('dm-nav-mcr-link');
const dmNavMcrLabel = document.getElementById('dm-nav-mcr-label');
const dmMcrOcrLink = document.getElementById('dm-mcr-ocr-link');
const dmMcrOcrLabel = document.getElementById('dm-mcr-ocr-label');

function resolveActiveBranch() {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get('branch') || (() => {
        try { return localStorage.getItem('orbiz_mcr_branch') || ''; } catch { return ''; }
    })();
    return String(raw).trim().toLowerCase() === 'bandung' ? 'Bandung' : 'Jakarta';
}

const activeBranch = resolveActiveBranch();
const activeBranchCode = activeBranch === 'Bandung' ? 'BDG' : 'JKT';
const mcrBranchHref = `mcr/?branch=${encodeURIComponent(activeBranch)}`;
if (dmNavMcrLink) dmNavMcrLink.href = mcrBranchHref;
if (dmNavMcrLabel) dmNavMcrLabel.textContent = `MCR ${activeBranchCode}`;
if (dmMcrOcrLink) dmMcrOcrLink.href = mcrBranchHref;
if (dmMcrOcrLabel) dmMcrOcrLabel.textContent = `MCR ${activeBranchCode} OCR`;

let scheduleLoaded = false;
let sheetsLoaded = false;

function activateTab(tab, updateUrl = true) {
    const resolved = VALID_TABS.includes(tab) ? tab : 'schedule';
    const isSchedule = resolved === 'schedule';
    const canAccessSheets = Boolean(
        authData && (
            authData.role === 'superadmin' ||
            (authData.role === 'admin' && String(authData.username || '').trim().toLowerCase() === 'admin')
        )
    );

    btnTabSchedule?.classList.toggle('active', isSchedule);
    btnTabSchedule?.setAttribute('aria-selected', String(isSchedule));
    btnTabSheets?.classList.toggle('active', !isSchedule);
    btnTabSheets?.setAttribute('aria-selected', String(!isSchedule));

    if (isSchedule) {
        if (!scheduleLoaded && frameSchedule) {
            frameSchedule.src = `admin.html?embed=upload&branch=${encodeURIComponent(activeBranch)}`;
            scheduleLoaded = true;
        }
        frameSchedule?.classList.remove('d-none');
        frameSheets?.classList.add('d-none');
        if (restrictedBox) {
            restrictedBox.classList.add('d-none');
            restrictedBox.classList.remove('d-flex');
        }
        if (standaloneLink) standaloneLink.href = `admin.html?branch=${encodeURIComponent(activeBranch)}#upload`;
    } else {
        frameSchedule?.classList.add('d-none');
        if (canAccessSheets) {
            if (!sheetsLoaded && frameSheets) {
                frameSheets.src = 'sheets-sync.html?embed=sync';
                sheetsLoaded = true;
            }
            frameSheets?.classList.remove('d-none');
            if (restrictedBox) {
                restrictedBox.classList.add('d-none');
                restrictedBox.classList.remove('d-flex');
            }
        } else {
            frameSheets?.classList.add('d-none');
            if (restrictedBox) {
                restrictedBox.classList.remove('d-none');
                restrictedBox.classList.add('d-flex');
            }
        }
        if (standaloneLink) standaloneLink.href = 'sheets-sync.html';
    }

    if (updateUrl) {
        const nextUrl = isSchedule ? '?tab=schedule' : '?tab=sheets-sync';
        window.history.replaceState(null, '', nextUrl);
    }
}

btnTabSchedule?.addEventListener('click', () => activateTab('schedule', true));
btnTabSheets?.addEventListener('click', () => activateTab('sheets-sync', true));
document.getElementById('btn-back-to-schedule')?.addEventListener('click', () => activateTab('schedule', true));

document.getElementById('btn-logout')?.addEventListener('click', () => {
    sessionStorage.removeItem('orca_auth');
    window.location.href = 'index.html';
});

if (authData && (authData.role === 'admin' || authData.role === 'superadmin')) {
    activateTab(initialTab, false);
}
