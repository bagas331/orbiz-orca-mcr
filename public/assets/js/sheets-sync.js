/**
 * ================================================
 *  ORCA + MCR — Unified Spreadsheet Sync Controller
 *  Loads ALL AI Monitoring ORCA sessions and ALL MCR
 *  operational logs, synchronizes them by 7 keys:
 *    (Brand, Location, Studio, Host, Tanggal, Jam, Platform)
 *  and pushes directly to Google Spreadsheet via Apps Script.
 * ================================================
 */

import { getAllSessionLogs } from './modules/firebase-db.js';
import { populateBranchSelect } from './modules/config.js';
import { fetchMcrLogsDataset } from './modules/orca-mcr-sync.js';
import { syncOrcaAndMcrData } from './modules/orca-mcr-log-sync.js';
import {
    getSheetsSyncConfig,
    saveSheetsSyncConfig,
    getLocalSyncStatusMap,
    saveLocalLogSyncStatus,
    clearLocalSyncStatusMap,
    getActiveTargetKey,
    isValidSheetsWebhook,
    pingSheetsWebhook,
    syncUnifiedSessionsToSheets,
    syncMcrLogsToSheets,
    deduplicateSpreadsheetSheets,
} from './modules/sheets-sync-client.js?v=7';

// Auth guard (Superadmin only)
let authData = null;
try {
    authData = JSON.parse(sessionStorage.getItem('orca_auth') || 'null');
} catch {
    authData = null;
}
const isAuthorizedSuperadmin = Boolean(authData && authData.role === 'superadmin');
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

const statTotalOrca = document.getElementById('stat-total-orca');
const statTotalMcr = document.getElementById('stat-total-mcr');
const statMatched7Key = document.getElementById('stat-matched-7key');
const statTargetSend = document.getElementById('stat-target-send');
const syncStatusBanner = document.getElementById('sync-status-banner');

const tabAiBtn = document.getElementById('tab-ai-btn');
const tabMcrBtn = document.getElementById('tab-mcr-btn');
const tabAiCountEl = document.getElementById('tab-ai-count');
const tabMcrCountEl = document.getElementById('tab-mcr-count');
const wrapTableAi = document.getElementById('wrap-table-ai');
const wrapTableMcr = document.getElementById('wrap-table-mcr');
const aiTbody = document.getElementById('ai-tbody');
const mcrTbody = document.getElementById('mcr-tbody');
const checkAllAiEl = document.getElementById('check-all-ai');
const checkAllMcrEl = document.getElementById('check-all-mcr');
const paginationInfoEl = document.getElementById('pagination-info');
const paginationUlEl = document.getElementById('pagination-ul');

// State
let rawOrcaLogs = [];
let mcrDataset = { logs: [], schedules: [], studioRegistry: [] };
let unifiedSessions = [];
let allMcrLogs = [];
let filteredAiRows = [];
let filteredMcrRows = [];

let activeView = 'ai'; // 'ai' | 'mcr'
let currentPage = 1;
const itemsPerPage = 50;
const selectedAiIds = new Set();
const selectedMcrIds = new Set();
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

function getRowSheetStatus(rowKey) {
    const localMap = getLocalSyncStatusMap(activeTargetKey);
    const entry = localMap[rowKey];
    if (!entry) return 'pending';
    const st = String(entry.status || '').toLowerCase();
    if (st === 'synced') return 'synced';
    if (st === 'failed') return 'failed';
    return 'pending';
}

function renderSheetStatusBadge(rowKey) {
    const status = getRowSheetStatus(rowKey);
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
        return `<span class="badge bg-success-subtle text-success border border-success">Cocok 7-Key</span>`;
    }
    if (matchType === 'flexible_6key') {
        return `<span class="badge bg-info-subtle text-info border border-info">Toleransi Jam</span>`;
    }
    if (matchType === 'orca_only') {
        return `<span class="badge bg-secondary-subtle text-secondary border border-secondary">ORCA Saja</span>`;
    }
    return `<span class="badge bg-warning-subtle text-warning border border-warning">MCR Saja</span>`;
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
        if (res.isStandaloneV1) {
            connectionBadge.className = 'badge bg-success-subtle text-success border border-success';
            connectionBadge.textContent = `Terhubung • orca-mcr-v1 (${res.spreadsheetTitle})`;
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
        if (shouldRender) renderActiveTable();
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
            ? 'Auto-Sync aktif: sesi baru dari Operator View akan otomatis dikirim ke Spreadsheet saat End Session.'
            : 'Auto-Sync nonaktif: pengiriman ke Spreadsheet hanya dilakukan manual dari halaman ini.'
    );
});

btnClearLocalStatus?.addEventListener('click', () => {
    clearLocalSyncStatusMap(activeTargetKey);
    renderActiveTable();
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
    const res = await fetch('assets/apps-script/Code.gs');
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
            showConfigFeedback('success', 'Kode Google Apps Script (Code.gs) disalin ke clipboard! Tempel di Extensions -> Apps Script pada Spreadsheet Anda.');
        } catch {
            // Fallback to modal if clipboard permission denied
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
        showConfigFeedback('success', 'Kode Google Apps Script (Code.gs) berhasil disalin.');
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
        { allowFlexibleTime }
    );
    unifiedSessions = synced.unifiedSessions;
    allMcrLogs = synced.mcrLogs;
}

function populateFilters() {
    const combined = [...unifiedSessions, ...allMcrLogs];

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

    const availableMonths = [...new Set(combined.map((r) => (r.date && /^\d{4}-\d{2}/.test(r.date) ? r.date.slice(0, 7) : '')).filter(Boolean))].sort((a, b) => b.localeCompare(a));
    createOpts(availableMonths, fMonth, selMonth, formatMonthLabel);

    const matchBranch = (r) => selBranch === 'all' || (r.location || '').toLowerCase() === selBranch.toLowerCase();
    const matchMonth = (r) => selMonth === 'all' || (r.date || '').startsWith(selMonth);

    createOpts(
        getAvailable('studio', combined.filter((r) => matchBranch(r) && matchMonth(r) && (selBrand === 'all' || r.brand === selBrand) && (selPlatform === 'all' || r.platform === selPlatform) && (selHost === 'all' || r.host === selHost))),
        fStudio,
        selStudio
    );
    createOpts(
        getAvailable('brand', combined.filter((r) => matchBranch(r) && matchMonth(r) && (selStudio === 'all' || r.studio === selStudio) && (selPlatform === 'all' || r.platform === selPlatform) && (selHost === 'all' || r.host === selHost))),
        fBrand,
        selBrand
    );
    createOpts(
        getAvailable('platform', combined.filter((r) => matchBranch(r) && matchMonth(r) && (selStudio === 'all' || r.studio === selStudio) && (selBrand === 'all' || r.brand === selBrand) && (selHost === 'all' || r.host === selHost))),
        fPlatform,
        selPlatform
    );
    createOpts(
        getAvailable('host', combined.filter((r) => matchBranch(r) && matchMonth(r) && (selStudio === 'all' || r.studio === selStudio) && (selBrand === 'all' || r.brand === selBrand) && (selPlatform === 'all' || r.platform === selPlatform))),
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

    let mMatch = true;
    if (ms === 'matched') {
        mMatch = row.syncMatchType === 'exact_7key' || row.syncMatchType === 'flexible_6key';
    } else if (ms === 'exact_7key') {
        mMatch = row.syncMatchType === 'exact_7key';
    } else if (ms === 'flexible_6key') {
        mMatch = row.syncMatchType === 'flexible_6key';
    } else if (ms === 'unmatched') {
        mMatch = row.syncMatchType === 'orca_only' || row.syncMatchType === 'unmatched';
    }

    return mBranch && mStudio && mBrand && mPlatform && mHost && mMonth && mRange && mMatch;
}

function applyFilters() {
    populateFilters();
    filteredAiRows = unifiedSessions.filter(rowMatchesFilters);
    filteredMcrRows = allMcrLogs.filter(rowMatchesFilters);
    updateSummaryStats();
    renderActiveTable();
}

function getTargetPayloadSets() {
    const aiRows = selectedAiIds.size > 0
        ? filteredAiRows.filter((r) => selectedAiIds.has(r.id))
        : filteredAiRows;
    const mcrRows = selectedMcrIds.size > 0
        ? filteredMcrRows.filter((r) => selectedMcrIds.has(r.id))
        : filteredMcrRows;
    return { aiRows, mcrRows };
}

function updateSummaryStats() {
    const matchedAiCount = filteredAiRows.filter((r) => r.syncMatchType === 'exact_7key' || r.syncMatchType === 'flexible_6key').length;
    const { aiRows, mcrRows } = getTargetPayloadSets();
    const totalTarget = aiRows.length + mcrRows.length;

    if (statTotalOrca) statTotalOrca.textContent = filteredAiRows.length;
    if (statTotalMcr) statTotalMcr.textContent = filteredMcrRows.length;
    if (statMatched7Key) statMatched7Key.textContent = matchedAiCount;
    if (statTargetSend) statTargetSend.textContent = totalTarget;
    const countEl = document.getElementById('ready-sync-count');
    if (countEl) countEl.textContent = totalTarget;
    if (tabAiCountEl) tabAiCountEl.textContent = filteredAiRows.length;
    if (tabMcrCountEl) tabMcrCountEl.textContent = filteredMcrRows.length;
    if (btnSyncAll) btnSyncAll.disabled = isBusy || totalTarget === 0;
}

function renderActiveTable() {
    updateSummaryStats();
    if (activeView === 'ai') {
        wrapTableAi?.classList.remove('d-none');
        wrapTableMcr?.classList.add('d-none');
        renderAiTable();
    } else {
        wrapTableAi?.classList.add('d-none');
        wrapTableMcr?.classList.remove('d-none');
        renderMcrTable();
    }
}

function renderAiTable() {
    if (filteredAiRows.length === 0) {
        aiTbody.innerHTML = `<tr><td colspan="20" class="text-center py-5 text-secondary">Tidak ada data AI Monitoring ORCA yang sesuai filter.</td></tr>`;
        paginationInfoEl.textContent = 'Showing 0 of 0 entries';
        paginationUlEl.innerHTML = '';
        if (checkAllAiEl) checkAllAiEl.checked = false;
        return;
    }

    const totalPages = Math.ceil(filteredAiRows.length / itemsPerPage);
    if (currentPage > totalPages) currentPage = 1;
    const startIndex = (currentPage - 1) * itemsPerPage;
    const pageRows = filteredAiRows.slice(startIndex, startIndex + itemsPerPage);

    aiTbody.innerHTML = pageRows.map((r) => {
        const checked = selectedAiIds.has(r.id) ? 'checked' : '';
        return `
        <tr>
            <td><input class="form-check-input bg-transparent border-secondary ai-row-cb" type="checkbox" data-id="${escapeHtml(r.id)}" ${checked}></td>
            <td class="text-nowrap">${escapeHtml(r.location)}</td>
            <td class="text-nowrap fw-medium">${escapeHtml(r.date || '-')}</td>
            <td class="text-nowrap">${escapeHtml(r.scheduleTime)}</td>
            <td class="text-nowrap">${escapeHtml(r.studio)}</td>
            <td class="fw-medium text-white">${escapeHtml(r.brand)}</td>
            <td>${escapeHtml(r.platform)}</td>
            <td class="text-uppercase fw-semibold text-white">${escapeHtml(r.host)}</td>
            <td class="text-nowrap">${renderMatchBadge(r.syncMatchType)}</td>
            <td class="fw-bold text-info font-monospace">${formatNumber(r.totalDurationSec)}</td>
            <td class="font-monospace">${formatNumber(r.faceDetectedSec)} <span class="text-secondary">(${r.faceDetectedPct}%)</span></td>
            <td class="font-monospace text-success">${formatNumber(r.facingCameraSec)} <span class="text-secondary">(${r.facingCameraPct}%)</span></td>
            <td class="font-monospace">${formatNumber(r.headDownSec)} <span class="text-secondary">(${r.headDownPct}%)</span></td>
            <td class="font-monospace">${formatNumber(r.notFacingSec)} <span class="text-secondary">(${r.notFacingPct}%)</span></td>
            <td class="font-monospace">${formatNumber(r.offFrameSec)} <span class="text-secondary">(${r.offFramePct}%)</span></td>
            <td class="font-monospace text-info">${formatNumber(r.speakingSec)} <span class="text-secondary">(${r.speakingPct}%)</span></td>
            <td class="font-monospace text-warning">${r.mcrManualHelpCount}x / ${formatNumber(r.mcrManualHelpSeconds)}s</td>
            <td class="font-monospace text-warning">${r.mcrMicSilenceCount}x / ${formatNumber(r.mcrMicSilenceSeconds)}s</td>
            <td class="font-monospace text-warning">${r.mcrBackupCount}x / ${formatNumber(r.mcrBackupSeconds)}s</td>
            <td class="text-nowrap">${renderSheetStatusBadge(`ai:${r.id}`)}</td>
        </tr>`;
    }).join('');

    if (checkAllAiEl) {
        checkAllAiEl.checked = pageRows.length > 0 && pageRows.every((r) => selectedAiIds.has(r.id));
    }

    const endCount = Math.min(startIndex + itemsPerPage, filteredAiRows.length);
    paginationInfoEl.textContent = `Showing ${startIndex + 1} to ${endCount} of ${filteredAiRows.length} AI Monitoring sessions`;
    renderPagination(totalPages);
}

function renderMcrTable() {
    if (filteredMcrRows.length === 0) {
        mcrTbody.innerHTML = `<tr><td colspan="15" class="text-center py-5 text-secondary">Tidak ada data log MCR yang sesuai filter.</td></tr>`;
        paginationInfoEl.textContent = 'Showing 0 of 0 entries';
        paginationUlEl.innerHTML = '';
        if (checkAllMcrEl) checkAllMcrEl.checked = false;
        return;
    }

    const totalPages = Math.ceil(filteredMcrRows.length / itemsPerPage);
    if (currentPage > totalPages) currentPage = 1;
    const startIndex = (currentPage - 1) * itemsPerPage;
    const pageRows = filteredMcrRows.slice(startIndex, startIndex + itemsPerPage);

    mcrTbody.innerHTML = pageRows.map((r) => {
        const checked = selectedMcrIds.has(r.id) ? 'checked' : '';
        return `
        <tr>
            <td><input class="form-check-input bg-transparent border-secondary mcr-row-cb" type="checkbox" data-id="${escapeHtml(r.id)}" ${checked}></td>
            <td class="text-nowrap">${escapeHtml(r.location)}</td>
            <td class="text-nowrap fw-medium">${escapeHtml(r.date || '-')}</td>
            <td class="text-nowrap font-monospace">${escapeHtml(r.eventTime)}</td>
            <td class="text-nowrap">${escapeHtml(r.scheduleTime)}</td>
            <td class="text-nowrap">${escapeHtml(r.studio)}</td>
            <td class="fw-medium text-white">${escapeHtml(r.brand)}</td>
            <td>${escapeHtml(r.platform)}</td>
            <td class="text-uppercase fw-semibold text-white">${escapeHtml(r.host)}</td>
            <td class="font-monospace small">${escapeHtml(r.liveId)}</td>
            <td class="text-nowrap"><span class="badge bg-dark border border-secondary text-warning">${escapeHtml(r.activityType)}</span></td>
            <td class="font-monospace text-warning">${formatNumber(r.durationSec)}</td>
            <td class="text-nowrap">${renderMatchBadge(r.syncMatchType)}</td>
            <td class="text-start small text-secondary" style="min-width: 240px;">${escapeHtml(r.msg)}</td>
            <td class="text-nowrap">${renderSheetStatusBadge(`mcr:${r.id}`)}</td>
        </tr>`;
    }).join('');

    if (checkAllMcrEl) {
        checkAllMcrEl.checked = pageRows.length > 0 && pageRows.every((r) => selectedMcrIds.has(r.id));
    }

    const endCount = Math.min(startIndex + itemsPerPage, filteredMcrRows.length);
    paginationInfoEl.textContent = `Showing ${startIndex + 1} to ${endCount} of ${filteredMcrRows.length} MCR logs`;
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
        renderActiveTable();
    }
});

// Tab switches
tabAiBtn?.addEventListener('click', () => {
    activeView = 'ai';
    currentPage = 1;
    tabAiBtn.classList.add('active');
    tabMcrBtn?.classList.remove('active');
    renderActiveTable();
});

tabMcrBtn?.addEventListener('click', () => {
    activeView = 'mcr';
    currentPage = 1;
    tabMcrBtn.classList.add('active');
    tabAiBtn?.classList.remove('active');
    renderActiveTable();
});

// Row selection listeners
aiTbody?.addEventListener('change', (e) => {
    const cb = e.target.closest('.ai-row-cb');
    if (!cb) return;
    if (cb.checked) selectedAiIds.add(cb.dataset.id);
    else selectedAiIds.delete(cb.dataset.id);
    updateSummaryStats();
});

mcrTbody?.addEventListener('change', (e) => {
    const cb = e.target.closest('.mcr-row-cb');
    if (!cb) return;
    if (cb.checked) selectedMcrIds.add(cb.dataset.id);
    else selectedMcrIds.delete(cb.dataset.id);
    updateSummaryStats();
});

checkAllAiEl?.addEventListener('change', () => {
    const startIndex = (currentPage - 1) * itemsPerPage;
    const pageRows = filteredAiRows.slice(startIndex, startIndex + itemsPerPage);
    pageRows.forEach((r) => {
        if (checkAllAiEl.checked) selectedAiIds.add(r.id);
        else selectedAiIds.delete(r.id);
    });
    renderAiTable();
    updateSummaryStats();
});

checkAllMcrEl?.addEventListener('change', () => {
    const startIndex = (currentPage - 1) * itemsPerPage;
    const pageRows = filteredMcrRows.slice(startIndex, startIndex + itemsPerPage);
    pageRows.forEach((r) => {
        if (checkAllMcrEl.checked) selectedMcrIds.add(r.id);
        else selectedMcrIds.delete(r.id);
    });
    renderMcrTable();
    updateSummaryStats();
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
    // Widen Firestore UTC query by 1 day on start so UTC+7 (00:00-06:59 WIB) sessions are not skipped
    const queryStart = start ? shiftYmdDays(start, -1) : null;
    const [orcaLogs, mcrData] = await Promise.all([
        getAllSessionLogs(queryStart, end, 5000),
        fetchMcrLogsDataset(),
    ]);
    rawOrcaLogs = orcaLogs;
    mcrDataset = mcrData;
    recomputeUnifiedData();
    selectedAiIds.clear();
    selectedMcrIds.clear();
    currentPage = 1;
    applyFilters();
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

// Direct Sync to Google Spreadsheet via Apps Script (AI_MONITORING_SYNC + MCR_LOGS_SYNC)
btnSyncAll?.addEventListener('click', async () => {
    if (isBusy) return;
    const webhookUrl = webhookUrlInput.value.trim();
    if (!isValidSheetsWebhook(webhookUrl)) {
        showSyncBanner('danger', 'Masukkan dan simpan URL Web App Google Apps Script (/exec) terlebih dahulu.');
        return;
    }

    const { aiRows, mcrRows } = getTargetPayloadSets();
    if (aiRows.length === 0 && mcrRows.length === 0) {
        showSyncBanner('warning', 'Tidak ada data terfilter untuk dikirim ke Spreadsheet.');
        return;
    }

    isBusy = true;
    updateSummaryStats();
    btnSyncAll.innerHTML = '<span class="spinner-border spinner-border-sm"></span> Mengirim...';
    showSyncBanner('info', `Mengirim ${aiRows.length} data AI Monitoring dan ${mcrRows.length} log MCR langsung ke Google Spreadsheet...`);

    try {
        activeTargetKey = await getActiveTargetKey(webhookUrl);

        let aiSummary = { inserted: 0, updated: 0 };
        if (aiRows.length > 0) {
            aiSummary = await syncUnifiedSessionsToSheets(webhookUrl, aiRows, {
                onProgress: (done, total) => {
                    showSyncBanner('info', `Menulis tab AI_MONITORING_SYNC: ${done} / ${total}...`);
                },
            });
            aiRows.forEach((r) => {
                saveLocalLogSyncStatus(`ai:${r.id}`, { status: 'synced', sheetName: 'AI_MONITORING_SYNC' }, activeTargetKey);
            });
        }

        let mcrSummary = { inserted: 0, updated: 0 };
        if (mcrRows.length > 0) {
            mcrSummary = await syncMcrLogsToSheets(webhookUrl, mcrRows, {
                onProgress: (done, total) => {
                    showSyncBanner('info', `Menulis tab MCR_LOGS_SYNC: ${done} / ${total}...`);
                },
            });
            mcrRows.forEach((r) => {
                saveLocalLogSyncStatus(`mcr:${r.id}`, { status: 'synced', sheetName: 'MCR_LOGS_SYNC' }, activeTargetKey);
            });
        }

        const totalDeduped = (aiSummary.duplicatesRemoved || 0) + (mcrSummary.duplicatesRemoved || 0);
        const dedupeNote = totalDeduped > 0 ? ` (${totalDeduped} baris duplikat lama otomatis dibersihkan)` : '';

        showSyncBanner(
            'success',
            `Berhasil dikirim ke Google Spreadsheet! Tab AI_MONITORING_SYNC: ${aiSummary.inserted} baru, ${aiSummary.updated} diperbarui. Tab MCR_LOGS_SYNC: ${mcrSummary.inserted} baru, ${mcrSummary.updated} diperbarui.${dedupeNote}`
        );
    } catch (err) {
        showSyncBanner('danger', `Gagal mengirim ke Google Spreadsheet: ${err.message}`);
    } finally {
        isBusy = false;
        btnSyncAll.innerHTML = `<i data-lucide="upload-cloud" style="width: 15px;"></i> Kirim ke Spreadsheet (<span id="ready-sync-count">0</span>)`;
        try { lucide.createIcons(); } catch {}
        renderActiveTable();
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
        aiTbody.innerHTML = `<tr><td colspan="20" class="text-danger text-center py-5">Gagal memuat data: ${escapeHtml(err.message)}</td></tr>`;
        mcrTbody.innerHTML = `<tr><td colspan="15" class="text-danger text-center py-5">Gagal memuat data: ${escapeHtml(err.message)}</td></tr>`;
    }
}

if (isAuthorizedSuperadmin) {
    init();
}
