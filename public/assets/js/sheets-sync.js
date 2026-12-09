/**
 * ================================================
 *  ORCA + MCR — Single-Table Live Streaming Spreadsheet Sync Controller
 *  Loads ONLY live streaming results from AI Monitoring ORCA & MCR logs,
 *  merges them into ONE table by 7 keys:
 *    (Brand, Location, Studio, Host, Tanggal, Jam, Platform)
 *  and upserts directly into `LIVE_STREAMING_SYNC` via Apps Script (orca-mcr-v2).
 * ================================================
 */

import { getAllSessionLogs } from './modules/firebase-db.js';
import { populateBranchSelect } from './modules/config.js';
import { fetchMcrLogsDataset } from './modules/orca-mcr-sync.js';
import { syncOrcaAndMcrData, filterOrcaAndMcrUnifiedRows } from './modules/orca-mcr-log-sync.js';
import {
    getSheetsSyncConfig,
    saveSheetsSyncConfig,
    getLocalSyncStatusMap,
    saveLocalLogSyncStatus,
    clearLocalSyncStatusMap,
    getActiveTargetKey,
    isValidSheetsWebhook,
    pingSheetsWebhook,
    syncLiveStreamingToSheets,
    deduplicateSpreadsheetSheets,
} from './modules/sheets-sync-client.js?v=8';

// Auth guard (Superadmin only)
let authData = null;
try {
    authData = JSON.parse(sessionStorage.getItem('orca_auth') || 'null');
} catch {
    authData = null;
}
const isAuthorizedSuperadmin = Boolean(
    authData && (
        authData.role === 'superadmin' ||
        (authData.role === 'admin' && String(authData.username || '').trim().toLowerCase() === 'admin')
    )
);
if (!isAuthorizedSuperadmin) {
    window.location.href = 'login.html';
}
const displayUserEl = document.getElementById('display-user');
if (displayUserEl && isAuthorizedSuperadmin) displayUserEl.textContent = authData.username;

document.getElementById('btn-logout')?.addEventListener('click', () => {
    sessionStorage.removeItem('orca_auth');
    window.location.href = 'login.html';
});

// DOM references
const webhookUrlInput = document.getElementById('webhook-url');
const btnSaveConfig = document.getElementById('btn-save-config');
const btnTestWebhook = document.getElementById('btn-test-webhook');
const btnCopyAppsScript = document.getElementById('btn-copy-apps-script');
const btnDedupeSheets = document.getElementById('btn-dedupe-sheets');
const btnClearLocalStatus = document.getElementById('btn-clear-local-status');
const toggleFlexibleTime = document.getElementById('toggle-flexible-time');
const toggleAutoSync = document.getElementById('toggle-auto-sync');
const connectionBadge = document.getElementById('connection-badge');
const configFeedback = document.getElementById('config-feedback');

const fBranch = document.getElementById('filter-branch');
const fPlatform = document.getElementById('filter-platform');
const fBrand = document.getElementById('filter-brand');
const fHost = document.getElementById('filter-host');
const fStudio = document.getElementById('filter-studio');
const fMatchStatus = document.getElementById('filter-match-status');
const fMonth = document.getElementById('filter-month');

const dateRangeInput = document.getElementById('fetch-date-range');
const btnFetchData = document.getElementById('btn-fetch-data');
const btnResetFilters = document.getElementById('btn-reset-filters');
const btnSyncAll = document.getElementById('btn-sync-all');
const excludedNoteEl = document.getElementById('excluded-note');

const statTotalLive = document.getElementById('stat-total-live');
const statMatched7Key = document.getElementById('stat-matched-7key');
const statOrcaOnly = document.getElementById('stat-orca-only');
const statBranchSplit = document.getElementById('stat-branch-split');
const syncStatusBanner = document.getElementById('sync-status-banner');

const liveTbody = document.getElementById('live-tbody');
const checkAllLiveEl = document.getElementById('check-all-live');
const paginationInfoEl = document.getElementById('pagination-info');
const paginationUlEl = document.getElementById('pagination-ul');

// State
let rawOrcaLogs = [];
let mcrDataset = { logs: [], schedules: [], studioRegistry: [], sessionRecords: [] };
let unifiedLiveRows = [];
let filteredRows = [];
let excludedNonLiveMcrCount = 0;
let excludedMcrOnlyCount = 0;

let currentPage = 1;
const itemsPerPage = 50;
const selectedKeys = new Set();
let activeTargetKey = '';
let isBusy = false;
let activeDateStart = null;
let activeDateEnd = null;

// Init config UI
const initialConfig = getSheetsSyncConfig();
activeTargetKey = initialConfig.webhookUrl || '__default__';
if (webhookUrlInput) webhookUrlInput.value = initialConfig.webhookUrl;
if (toggleFlexibleTime) toggleFlexibleTime.checked = initialConfig.allowFlexibleTime;
if (toggleAutoSync) toggleAutoSync.checked = initialConfig.autoSyncOnEnd;
if (fBranch) populateBranchSelect(fBranch, { includeAll: true });

let fpInstance = null;
if (typeof flatpickr !== 'undefined' && dateRangeInput) {
    fpInstance = flatpickr(dateRangeInput, {
        mode: 'range',
        dateFormat: 'Y-m-d',
        theme: 'dark',
    });
}

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function formatNumber(n) {
    const num = Math.max(0, Math.round(Number(n) || 0));
    return num.toLocaleString('id-ID');
}

function formatMetricPair(sec, pct, hasAi) {
    if (!hasAi || sec === null || sec === undefined) {
        return `<span class="text-secondary">-</span>`;
    }
    return `${formatNumber(sec)} <span class="text-secondary">(${Math.round(Number(pct) || 0)}%)</span>`;
}

function showConfigFeedback(type, message) {
    if (!configFeedback) return;
    configFeedback.className = `alert alert-${type} mt-3 mb-0 py-2 px-3 small`;
    configFeedback.textContent = message;
}

function showSyncBanner(type, message) {
    if (!syncStatusBanner) return;
    syncStatusBanner.className = `alert alert-${type} py-2 px-3 small mb-3`;
    syncStatusBanner.textContent = message;
}

function hideSyncBanner() {
    if (!syncStatusBanner) return;
    syncStatusBanner.className = 'alert py-2 px-3 small mb-3 d-none';
}

function getRowSheetStatus(syncKey) {
    const localMap = getLocalSyncStatusMap(activeTargetKey);
    const entry = localMap[syncKey];
    if (!entry) return 'pending';
    const st = String(entry.status || '').toLowerCase();
    if (st === 'synced') return 'synced';
    if (st === 'failed') return 'failed';
    return 'pending';
}

function renderSheetStatusBadge(syncKey) {
    const status = getRowSheetStatus(syncKey);
    if (status === 'synced') {
        return `<span class="badge bg-success-subtle text-success border border-success">Tersimpan</span>`;
    }
    if (status === 'failed') {
        return `<span class="badge bg-danger-subtle text-danger border border-danger">Gagal</span>`;
    }
    return `<span class="badge bg-secondary-subtle text-secondary border border-secondary">Belum</span>`;
}

function renderMatchBadge(matchType) {
    if (matchType === 'exact_7key') {
        return `<span class="badge bg-success-subtle text-success border border-success" title="Cocok 7-Key Exact (ORCA + MCR)">Tersinkron</span>`;
    }
    if (matchType === 'mirror_platform') {
        return `<span class="badge bg-success-subtle text-success border border-success" title="Cocok Mirror Platform (ORCA + MCR)">Tersinkron</span>`;
    }
    if (matchType === 'flexible_6key') {
        return `<span class="badge bg-success-subtle text-success border border-success" title="Cocok Toleransi Jam (ORCA + MCR)">Tersinkron</span>`;
    }
    return `<span class="badge bg-info-subtle text-info border border-info" title="Sesi ORCA AI Monitoring tanpa log insiden di MCR">Tanpa Log MCR</span>`;
}

async function refreshConnectionTarget(url, showSuccessAlert = false, shouldRender = true) {
    if (!isValidSheetsWebhook(url)) {
        connectionBadge.className = 'badge bg-secondary-subtle text-secondary border border-secondary';
        connectionBadge.textContent = 'Belum dikonfigurasi';
        return;
    }
    try {
        const res = await pingSheetsWebhook(url);
        activeTargetKey = res.targetKey || url;
        if (res.isLatestV2) {
            connectionBadge.className = 'badge bg-success-subtle text-success border border-success';
            connectionBadge.textContent = `Terhubung • orca-mcr-v2 (${res.spreadsheetTitle})`;
            if (showSuccessAlert) showConfigFeedback('success', res.message);
        } else {
            connectionBadge.className = 'badge bg-warning-subtle text-warning border border-warning';
            connectionBadge.textContent = `Versi (${res.version}) — perlu update Code.gs`;
            if (showSuccessAlert) showConfigFeedback('warning', res.message);
        }
    } catch (err) {
        activeTargetKey = url;
        connectionBadge.className = 'badge bg-danger-subtle text-danger border border-danger';
        connectionBadge.textContent = 'Koneksi gagal';
        if (showSuccessAlert) showConfigFeedback('danger', err.message || 'Gagal menghubungi Google Apps Script.');
    } finally {
        if (shouldRender) renderTable();
    }
}

// Config listeners
btnSaveConfig?.addEventListener('click', async () => {
    const url = webhookUrlInput.value.trim();
    if (!isValidSheetsWebhook(url)) {
        showConfigFeedback('danger', 'URL Apps Script tidak valid. Pastikan berawal https://script.google.com/macros/s/... dan berakhiran /exec.');
        return;
    }
    saveSheetsSyncConfig({ webhookUrl: url });
    activeTargetKey = url;
    showConfigFeedback('info', 'URL Google Apps Script disimpan. Memeriksa spreadsheet target...');
    await refreshConnectionTarget(url, true);
});

toggleFlexibleTime?.addEventListener('change', () => {
    saveSheetsSyncConfig({ allowFlexibleTime: toggleFlexibleTime.checked });
    recomputeUnifiedData();
    applyFilters();
});

toggleAutoSync?.addEventListener('change', () => {
    saveSheetsSyncConfig({ autoSyncOnEnd: toggleAutoSync.checked });
    showConfigFeedback(
        'info',
        toggleAutoSync.checked
            ? 'Auto-Sync aktif: sesi baru dari Operator View akan otomatis dikirim ke tab LIVE_STREAMING_SYNC.'
            : 'Auto-Sync nonaktif: pengiriman ke Spreadsheet hanya dilakukan manual dari halaman ini.'
    );
});

btnClearLocalStatus?.addEventListener('click', () => {
    clearLocalSyncStatusMap(activeTargetKey);
    renderTable();
    showConfigFeedback('info', 'Status sync lokal di browser telah direset untuk spreadsheet aktif.');
});

btnDedupeSheets?.addEventListener('click', async () => {
    if (isBusy) return;
    const url = webhookUrlInput.value.trim();
    if (!isValidSheetsWebhook(url)) {
        showConfigFeedback('danger', 'Masukkan URL Google Apps Script (/exec) yang valid terlebih dahulu.');
        return;
    }

    isBusy = true;
    btnDedupeSheets.disabled = true;
    btnDedupeSheets.innerHTML = '<span class="spinner-border spinner-border-sm"></span> Membersihkan...';
    updateSummaryStats();

    try {
        const res = await deduplicateSpreadsheetSheets(url);
        showConfigFeedback('success', res.message);
    } catch (err) {
        showConfigFeedback('danger', err.message || 'Gagal membersihkan duplikat.');
    } finally {
        isBusy = false;
        btnDedupeSheets.disabled = false;
        btnDedupeSheets.innerHTML = '<i data-lucide="sparkles" style="width: 14px;"></i> Bersihkan Duplikat';
        try { lucide.createIcons(); } catch {}
        updateSummaryStats();
    }
});

btnTestWebhook?.addEventListener('click', async () => {
    const url = webhookUrlInput.value.trim();
    if (!isValidSheetsWebhook(url)) {
        showConfigFeedback('danger', 'URL Google Apps Script tidak valid.');
        return;
    }
    saveSheetsSyncConfig({ webhookUrl: url });

    btnTestWebhook.disabled = true;
    btnTestWebhook.innerHTML = '<span class="spinner-border spinner-border-sm"></span> Menguji...';
    connectionBadge.className = 'badge bg-warning-subtle text-warning border border-warning';
    connectionBadge.textContent = 'Menguji koneksi...';

    try {
        await refreshConnectionTarget(url, true);
    } finally {
        btnTestWebhook.disabled = false;
        btnTestWebhook.innerHTML = '<i data-lucide="activity" style="width: 14px;"></i> Test Koneksi';
        try { lucide.createIcons(); } catch {}
    }
});

let cachedCodeGsText = '';
async function loadCodeGsText() {
    if (cachedCodeGsText) return cachedCodeGsText;
    const res = await fetch('assets/apps-script/Code.gs?v=9');
    if (!res.ok) throw new Error('Gagal memuat template Code.gs');
    cachedCodeGsText = await res.text();
    return cachedCodeGsText;
}

btnCopyAppsScript?.addEventListener('click', async () => {
    try {
        const code = await loadCodeGsText();
        const box = document.getElementById('apps-script-code-box');
        if (box) box.value = code;
        try {
            await navigator.clipboard.writeText(code);
            showConfigFeedback('success', 'Kode Google Apps Script (orca-mcr-v2) disalin! Tempel di Extensions -> Apps Script pada Spreadsheet Anda.');
        } catch {
            // Fallback to modal copy button
        }
        const modalEl = document.getElementById('appsScriptModal');
        if (modalEl && typeof bootstrap !== 'undefined') {
            new bootstrap.Modal(modalEl).show();
        }
    } catch (err) {
        showConfigFeedback('danger', err.message);
    }
});

document.getElementById('btn-modal-copy-gs')?.addEventListener('click', async () => {
    const box = document.getElementById('apps-script-code-box');
    if (!box) return;
    box.select();
    try {
        await navigator.clipboard.writeText(box.value);
        showConfigFeedback('success', 'Kode Google Apps Script (orca-mcr-v2) berhasil disalin.');
    } catch {
        document.execCommand('copy');
    }
});

const MONTH_NAMES_ID = [
    'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
    'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];

function formatMonthLabel(ym) {
    const match = /^(\d{4})-(\d{2})$/.exec(String(ym || ''));
    if (!match) return String(ym || '');
    const year = match[1];
    const monthIdx = Number(match[2]) - 1;
    return `${MONTH_NAMES_ID[monthIdx] || match[2]} ${year}`;
}

function getMonthDateRange(ym) {
    const match = /^(\d{4})-(\d{2})$/.exec(String(ym || ''));
    if (!match) return { start: null, end: null };
    const year = Number(match[1]);
    const month = Number(match[2]);
    const lastDay = new Date(year, month, 0).getDate();
    return {
        start: `${match[1]}-${match[2]}-01`,
        end: `${match[1]}-${match[2]}-${String(lastDay).padStart(2, '0')}`,
    };
}

function recomputeUnifiedData() {
    const allowFlexibleTime = toggleFlexibleTime ? toggleFlexibleTime.checked : true;
    const synced = syncOrcaAndMcrData(
        rawOrcaLogs,
        mcrDataset.logs,
        mcrDataset.schedules,
        mcrDataset.studioRegistry,
        { allowFlexibleTime, sessionRecords: mcrDataset.sessionRecords || [] }
    );
    unifiedLiveRows = filterOrcaAndMcrUnifiedRows(synced.unifiedLiveSessions);
    excludedNonLiveMcrCount = synced.stats.excludedNonLiveMcrCount || 0;
    excludedMcrOnlyCount = synced.stats.mcrOnlySessionCount || 0;
    if (excludedNoteEl) {
        const notes = [];
        if (excludedNonLiveMcrCount > 0) notes.push(`${excludedNonLiveMcrCount} log sistem/idle`);
        if (excludedMcrOnlyCount > 0) notes.push(`${excludedMcrOnlyCount} log MCR tanpa sesi ORCA`);
        excludedNoteEl.textContent = notes.length > 0 ? `(Disaring: ${notes.join(', ')})` : '';
    }
}

function populateFilters() {
    const selBranch = fBranch?.value || 'all';
    const selStudio = fStudio.value;
    const selBrand = fBrand.value;
    const selPlatform = fPlatform.value;
    const selHost = fHost.value;
    const selMonth = fMonth?.value || 'all';

    const getAvailable = (key, rows) => [...new Set(rows.map((r) => r[key]).filter((v) => v && v !== '-'))].sort();
    const createOpts = (arr, el, currentVal, labelFn = (v) => v) => {
        if (!el || !el.firstElementChild) return;
        el.innerHTML = el.firstElementChild.outerHTML;
        arr.forEach((val) => {
            const opt = document.createElement('option');
            opt.value = val;
            opt.textContent = labelFn(val);
            if (val === currentVal) opt.selected = true;
            el.appendChild(opt);
        });
        if (!arr.includes(currentVal) && currentVal !== 'all') {
            el.value = 'all';
        }
    };

    const availableMonths = [...new Set(unifiedLiveRows.map((r) => (r.date && /^\d{4}-\d{2}/.test(r.date) ? r.date.slice(0, 7) : '')).filter(Boolean))].sort((a, b) => b.localeCompare(a));
    createOpts(availableMonths, fMonth, selMonth, formatMonthLabel);

    const matchBranch = (r) => selBranch === 'all' || (r.location || '').toLowerCase() === selBranch.toLowerCase();
    const matchMonth = (r) => selMonth === 'all' || (r.date || '').startsWith(selMonth);

    createOpts(
        getAvailable('studio', unifiedLiveRows.filter((r) => matchBranch(r) && matchMonth(r) && (selBrand === 'all' || r.brand === selBrand) && (selPlatform === 'all' || r.platform === selPlatform) && (selHost === 'all' || r.host === selHost))),
        fStudio,
        selStudio
    );
    createOpts(
        getAvailable('brand', unifiedLiveRows.filter((r) => matchBranch(r) && matchMonth(r) && (selStudio === 'all' || r.studio === selStudio) && (selPlatform === 'all' || r.platform === selPlatform) && (selHost === 'all' || r.host === selHost))),
        fBrand,
        selBrand
    );
    createOpts(
        getAvailable('platform', unifiedLiveRows.filter((r) => matchBranch(r) && matchMonth(r) && (selStudio === 'all' || r.studio === selStudio) && (selBrand === 'all' || r.brand === selBrand) && (selHost === 'all' || r.host === selHost))),
        fPlatform,
        selPlatform
    );
    createOpts(
        getAvailable('host', unifiedLiveRows.filter((r) => matchBranch(r) && matchMonth(r) && (selStudio === 'all' || r.studio === selStudio) && (selBrand === 'all' || r.brand === selBrand) && (selPlatform === 'all' || r.platform === selPlatform))),
        fHost,
        selHost
    );
}

function rowMatchesFilters(row) {
    const br = fBranch?.value || 'all';
    const s = fStudio.value;
    const b = fBrand.value;
    const p = fPlatform.value;
    const h = fHost.value;
    const ms = fMatchStatus.value;
    const mo = fMonth?.value || 'all';

    const mBranch = br === 'all' || (row.location || '').toLowerCase() === br.toLowerCase();
    const mStudio = s === 'all' || row.studio === s;
    const mBrand = b === 'all' || row.brand === b;
    const mPlatform = p === 'all' || row.platform === p;
    const mHost = h === 'all' || row.host === h;
    const mMonth = mo === 'all' || (row.date || '').startsWith(mo);

    let mRange = true;
    if (activeDateStart && activeDateEnd && row.date) {
        mRange = row.date >= activeDateStart && row.date <= activeDateEnd;
    }

    const mMatch = !ms || ms === 'all' || row.hasAiData !== false;

    return mBranch && mStudio && mBrand && mPlatform && mHost && mMonth && mRange && mMatch;
}

function applyFilters() {
    populateFilters();
    filteredRows = unifiedLiveRows.filter(rowMatchesFilters);
    updateSummaryStats();
    renderTable();
}

function getTargetRows() {
    if (selectedKeys.size > 0) {
        return filteredRows.filter((r) => selectedKeys.has(r.syncKey));
    }
    return filteredRows;
}

function updateSummaryStats() {
    const matchedCount = filteredRows.filter((r) => r.syncMatchType === 'exact_7key' || r.syncMatchType === 'mirror_platform' || r.syncMatchType === 'flexible_6key').length;
    const orcaOnlyCount = filteredRows.filter((r) => r.syncMatchType === 'orca_only').length;
    const jktCount = filteredRows.filter((r) => String(r.location || '').toLowerCase() === 'jakarta').length;
    const bdgCount = filteredRows.filter((r) => String(r.location || '').toLowerCase() === 'bandung').length;
    const targetRows = getTargetRows();

    if (statTotalLive) statTotalLive.textContent = filteredRows.length;
    if (statMatched7Key) statMatched7Key.textContent = matchedCount;
    if (statOrcaOnly) statOrcaOnly.textContent = orcaOnlyCount;
    if (statBranchSplit) statBranchSplit.textContent = `JKT ${jktCount} • BDG ${bdgCount}`;

    const countEl = document.getElementById('ready-sync-count');
    if (countEl) countEl.textContent = targetRows.length;
    if (btnSyncAll) btnSyncAll.disabled = isBusy || targetRows.length === 0;
}

function renderTable() {
    updateSummaryStats();

    if (filteredRows.length === 0) {
        liveTbody.innerHTML = `<tr><td colspan="23" class="text-center py-5 text-secondary">Tidak ada data sesi live streaming yang sesuai filter.</td></tr>`;
        paginationInfoEl.textContent = 'Showing 0 of 0 entries';
        paginationUlEl.innerHTML = '';
        if (checkAllLiveEl) checkAllLiveEl.checked = false;
        return;
    }

    const totalPages = Math.ceil(filteredRows.length / itemsPerPage);
    if (currentPage > totalPages) currentPage = 1;
    const startIndex = (currentPage - 1) * itemsPerPage;
    const pageRows = filteredRows.slice(startIndex, startIndex + itemsPerPage);

    liveTbody.innerHTML = pageRows.map((r) => {
        const checked = selectedKeys.has(r.syncKey) ? 'checked' : '';
        const hasAi = r.hasAiData !== false && r.totalDurationSec !== null;
        return `
        <tr>
            <td><input class="form-check-input bg-transparent border-secondary live-row-cb" type="checkbox" data-key="${escapeHtml(r.syncKey)}" ${checked}></td>
            <td class="text-nowrap">${escapeHtml(r.location)}</td>
            <td class="text-nowrap fw-medium">${escapeHtml(r.date || '-')}</td>
            <td class="text-nowrap">${escapeHtml(r.scheduleTime)}</td>
            <td class="text-nowrap">${escapeHtml(r.studio)}</td>
            <td class="fw-medium text-white">${escapeHtml(r.brand)}</td>
            <td>${escapeHtml(r.platform)}</td>
            <td class="text-uppercase fw-semibold text-white">${escapeHtml(r.host)}</td>
            <td class="text-nowrap">${renderMatchBadge(r.syncMatchType)}</td>
            <td class="font-monospace small text-secondary">${escapeHtml(r.mcrLiveIds || '-')}</td>
            <td class="fw-bold text-info font-monospace">${hasAi ? formatNumber(r.totalDurationSec) : '<span class="text-secondary">-</span>'}</td>
            <td class="font-monospace">${formatMetricPair(r.faceDetectedSec, r.faceDetectedPct, hasAi)}</td>
            <td class="font-monospace text-success">${formatMetricPair(r.facingCameraSec, r.facingCameraPct, hasAi)}</td>
            <td class="font-monospace">${formatMetricPair(r.headDownSec, r.headDownPct, hasAi)}</td>
            <td class="font-monospace">${formatMetricPair(r.notFacingSec, r.notFacingPct, hasAi)}</td>
            <td class="font-monospace">${formatMetricPair(r.offFrameSec, r.offFramePct, hasAi)}</td>
            <td class="font-monospace text-info">${formatMetricPair(r.speakingSec, r.speakingPct, hasAi)}</td>
            <td class="font-monospace text-warning fw-semibold">${formatNumber(r.mcrLogCount)}</td>
            <td class="font-monospace text-warning">${r.mcrManualHelpCount}x / ${formatNumber(r.mcrManualHelpSeconds)}s</td>
            <td class="font-monospace text-warning">${r.mcrMicSilenceCount}x / ${formatNumber(r.mcrMicSilenceSeconds)}s</td>
            <td class="font-monospace text-warning">${r.mcrBackupCount}x / ${formatNumber(r.mcrBackupSeconds)}s</td>
            <td class="text-start small text-secondary" style="min-width: 220px;">${escapeHtml(r.mcrActivitiesSummary || '-')}</td>
            <td class="text-nowrap">${renderSheetStatusBadge(r.syncKey)}</td>
        </tr>`;
    }).join('');

    if (checkAllLiveEl) {
        checkAllLiveEl.checked = pageRows.length > 0 && pageRows.every((r) => selectedKeys.has(r.syncKey));
    }

    const endCount = Math.min(startIndex + itemsPerPage, filteredRows.length);
    paginationInfoEl.textContent = `Showing ${startIndex + 1} to ${endCount} of ${filteredRows.length} live streaming sessions`;
    renderPagination(totalPages);
}

function renderPagination(totalPages) {
    let html = `<li class="page-item ${currentPage === 1 ? 'disabled' : ''}">
        <button class="page-link" type="button" data-page="${currentPage - 1}">Prev</button>
    </li>`;

    const startPage = Math.max(1, currentPage - 2);
    const endPage = Math.min(totalPages, currentPage + 2);

    for (let i = startPage; i <= endPage; i++) {
        html += `<li class="page-item ${i === currentPage ? 'active' : ''}">
            <button class="page-link" type="button" data-page="${i}">${i}</button>
        </li>`;
    }

    html += `<li class="page-item ${currentPage === totalPages ? 'disabled' : ''}">
        <button class="page-link" type="button" data-page="${currentPage + 1}">Next</button>
    </li>`;

    paginationUlEl.innerHTML = html;
}

paginationUlEl?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-page]');
    if (!btn) return;
    const next = Number(btn.dataset.page);
    if (Number.isInteger(next) && next >= 1) {
        currentPage = next;
        renderTable();
    }
});

// Selection listeners
liveTbody?.addEventListener('change', (e) => {
    const cb = e.target.closest('.live-row-cb');
    if (!cb) return;
    if (cb.checked) selectedKeys.add(cb.dataset.key);
    else selectedKeys.delete(cb.dataset.key);
    updateSummaryStats();
});

checkAllLiveEl?.addEventListener('change', () => {
    const startIndex = (currentPage - 1) * itemsPerPage;
    const pageRows = filteredRows.slice(startIndex, startIndex + itemsPerPage);
    pageRows.forEach((r) => {
        if (checkAllLiveEl.checked) selectedKeys.add(r.syncKey);
        else selectedKeys.delete(r.syncKey);
    });
    renderTable();
});

// Filter changes
[fBranch, fStudio, fBrand, fPlatform, fHost, fMatchStatus, fMonth].forEach((el) => {
    el?.addEventListener('change', () => {
        currentPage = 1;
        applyFilters();
    });
});

function formatLocalYmd(dateObj) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function shiftYmdDays(ymd, deltaDays) {
    if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return ymd;
    const dt = new Date(`${ymd}T00:00:00Z`);
    dt.setUTCDate(dt.getUTCDate() + deltaDays);
    return dt.toISOString().slice(0, 10);
}

async function fetchAllDatasets(start = null, end = null) {
    // Widen Firestore UTC query by 1 day on start so UTC+7 (00:00-06:59 WIB) sessions are never skipped
    const queryStart = start ? shiftYmdDays(start, -1) : null;
    const [orcaLogs, mcrData] = await Promise.all([
        getAllSessionLogs(queryStart, end, 5000),
        fetchMcrLogsDataset({ maxLogsPerBranch: 5000 }),
    ]);
    rawOrcaLogs = orcaLogs;
    mcrDataset = mcrData;
    recomputeUnifiedData();
    selectedKeys.clear();
    currentPage = 1;
    applyFilters();
    if (Array.isArray(mcrData.branchErrors) && mcrData.branchErrors.length > 0) {
        const msg = mcrData.branchErrors.map((e) => `${e.branch}: ${e.message}`).join(' | ');
        showSyncBanner('warning', `Sebagian cabang MCR gagal dimuat (${msg}). Data cabang lain tetap ditampilkan.`);
    }
}

btnFetchData?.addEventListener('click', async () => {
    let start = null;
    let end = null;
    if (fpInstance && fpInstance.selectedDates.length === 2) {
        start = formatLocalYmd(fpInstance.selectedDates[0]);
        end = formatLocalYmd(fpInstance.selectedDates[1]);
    } else if (fpInstance && fpInstance.selectedDates.length === 1) {
        start = formatLocalYmd(fpInstance.selectedDates[0]);
        end = start;
    } else if (fMonth && fMonth.value && fMonth.value !== 'all') {
        const range = getMonthDateRange(fMonth.value);
        start = range.start;
        end = range.end;
    }

    activeDateStart = start;
    activeDateEnd = end;

    btnFetchData.disabled = true;
    btnFetchData.innerHTML = '<span class="spinner-border spinner-border-sm"></span>';
    try {
        await fetchAllDatasets(start, end);
        hideSyncBanner();
    } catch (err) {
        showSyncBanner('danger', `Gagal memuat data dari Firebase: ${err.message}`);
    } finally {
        btnFetchData.disabled = false;
        btnFetchData.innerHTML = '<i data-lucide="database" style="width: 14px;"></i> Fetch Data';
        try { lucide.createIcons(); } catch {}
    }
});

btnResetFilters?.addEventListener('click', async () => {
    if (fBranch) fBranch.value = 'all';
    fPlatform.value = 'all';
    fBrand.value = 'all';
    fHost.value = 'all';
    fStudio.value = 'all';
    fMatchStatus.value = 'all';
    if (fMonth) fMonth.value = 'all';
    if (fpInstance) fpInstance.clear();
    activeDateStart = null;
    activeDateEnd = null;

    btnResetFilters.disabled = true;
    try {
        await fetchAllDatasets(null, null);
        hideSyncBanner();
    } catch (err) {
        showSyncBanner('danger', `Gagal memuat ulang data: ${err.message}`);
    } finally {
        btnResetFilters.disabled = false;
    }
});

// Direct Sync to Google Spreadsheet (`LIVE_STREAMING_SYNC`)
btnSyncAll?.addEventListener('click', async () => {
    if (isBusy) return;
    const webhookUrl = webhookUrlInput.value.trim();
    if (!isValidSheetsWebhook(webhookUrl)) {
        showSyncBanner('danger', 'Masukkan dan simpan URL Web App Google Apps Script (/exec) terlebih dahulu.');
        return;
    }

    const targetRows = getTargetRows();
    if (targetRows.length === 0) {
        showSyncBanner('warning', 'Tidak ada sesi live streaming untuk dikirim ke Spreadsheet.');
        return;
    }

    isBusy = true;
    updateSummaryStats();
    btnSyncAll.innerHTML = '<span class="spinner-border spinner-border-sm"></span> Mengirim...';
    showSyncBanner('info', `Mengirim ${targetRows.length} sesi live streaming ke tab LIVE_STREAMING_SYNC...`);

    try {
        activeTargetKey = await getActiveTargetKey(webhookUrl);
        const summary = await syncLiveStreamingToSheets(webhookUrl, targetRows, {
            onProgress: (done, total) => {
                showSyncBanner('info', `Menulis tab LIVE_STREAMING_SYNC: ${done} / ${total}...`);
            },
        });

        targetRows.forEach((r) => {
            saveLocalLogSyncStatus(r.syncKey, { status: 'synced', sheetName: 'LIVE_STREAMING_SYNC' }, activeTargetKey);
        });

        const parts = [
            `${summary.inserted} baru`,
            `${summary.updated} diperbarui`,
        ];
        if (summary.upgraded > 0) parts.push(`${summary.upgraded} di-upgrade dari MCR ke ORCA+MCR`);
        if (summary.duplicatesRemoved > 0) parts.push(`${summary.duplicatesRemoved} duplikat lama dibersihkan`);

        showSyncBanner(
            'success',
            `Berhasil disinkronkan ke tab LIVE_STREAMING_SYNC: ${parts.join(', ')}.`
        );
    } catch (err) {
        showSyncBanner('danger', `Gagal mengirim ke Google Spreadsheet: ${err.message}`);
    } finally {
        isBusy = false;
        btnSyncAll.innerHTML = `<i data-lucide="upload-cloud" style="width: 15px;"></i> Kirim ke Spreadsheet (<span id="ready-sync-count">0</span>)`;
        try { lucide.createIcons(); } catch {}
        renderTable();
    }
});

// Initial load
async function init() {
    try {
        await Promise.all([
            refreshConnectionTarget(initialConfig.webhookUrl, false, false),
            fetchAllDatasets(null, null),
        ]);
    } catch (err) {
        liveTbody.innerHTML = `<tr><td colspan="23" class="text-danger text-center py-5">Gagal memuat data: ${escapeHtml(err.message)}</td></tr>`;
    }
}

if (isAuthorizedSuperadmin) {
    init();
}
