/**
 * ================================================
 *  ORCA Host Monitoring — Sheet Tracker Sync Page
 *  Superadmin dedicated page to preview and sync
 *  Total Duration (s), Speaking (s), Facing Camera (s)
 *  to Google Sheets via the shared Apps Script (orca-v1).
 * ================================================
 */

import { getAllSessionLogs } from './modules/firebase-db.js';
import { populateBranchSelect } from './modules/config.js';
import {
    getSheetsSyncConfig,
    saveSheetsSyncConfig,
    getLocalSyncStatusMap,
    saveLocalLogSyncStatus,
    clearLocalSyncStatusMap,
    getActiveTargetKey,
    isValidSheetsWebhook,
    pingSheetsWebhook,
    previewOrcaLogs,
    syncOrcaLogs,
    mapFirestoreLogToOrcaItem,
    normalizeLogDate,
} from './modules/sheets-sync-client.js?v=5';

// Auth guard (Superadmin only)
const authData = JSON.parse(sessionStorage.getItem('orca_auth') || 'null');
if (!authData || authData.role !== 'superadmin') {
    window.location.href = 'login.html';
}
const displayUserEl = document.getElementById('display-user');
if (displayUserEl && authData) displayUserEl.textContent = authData.username;

document.getElementById('btn-logout')?.addEventListener('click', () => {
    sessionStorage.removeItem('orca_auth');
    window.location.href = 'login.html';
});

// DOM references
const webhookUrlInput = document.getElementById('webhook-url');
const btnSaveConfig = document.getElementById('btn-save-config');
const btnTestWebhook = document.getElementById('btn-test-webhook');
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
const fSyncStatus = document.getElementById('filter-sync-status');
const fMonth = document.getElementById('filter-month');

const dateRangeInput = document.getElementById('fetch-date-range');
const btnFetchData = document.getElementById('btn-fetch-data');
const btnResetFilters = document.getElementById('btn-reset-filters');
const btnPreviewSync = document.getElementById('btn-preview-sync');
const btnCommitSync = document.getElementById('btn-commit-sync');
const readySyncCountEl = document.getElementById('ready-sync-count');

const statTotalFiltered = document.getElementById('stat-total-filtered');
const statSelectedCount = document.getElementById('stat-selected-count');
const statPreviewMatched = document.getElementById('stat-preview-matched');
const statPreviewRejected = document.getElementById('stat-preview-rejected');
const syncStatusBanner = document.getElementById('sync-status-banner');

const tbody = document.getElementById('sync-tbody');
const checkAllEl = document.getElementById('check-all');
const paginationInfoEl = document.getElementById('pagination-info');
const paginationUlEl = document.getElementById('pagination-ul');

// State
let allLogs = [];
let filteredLogs = [];
let currentPage = 1;
const itemsPerPage = 50;
const selectedIds = new Set();
const previewMap = new Map(); // logId -> { success, status, matchType, sessionId, platforms, message, alreadySynced }
let activeTargetKey = '';
let isBusy = false;

// Init config UI
const initialConfig = getSheetsSyncConfig();
activeTargetKey = initialConfig.webhookUrl;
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

function getEffectiveSyncMeta(log) {
    const localMap = getLocalSyncStatusMap(activeTargetKey);
    const local = localMap[log.id];
    if (local) return local;
    return {
        status: 'pending',
        sessionId: null,
        message: '',
    };
}

function getLogSyncStatus(log) {
    const raw = String(getEffectiveSyncMeta(log).status || '').toLowerCase();
    if (raw === 'synced') return 'synced';
    if (raw === 'failed') return 'failed';
    return 'pending';
}

function formatNumber(n) {
    const num = Math.max(0, Math.round(Number(n) || 0));
    return num.toLocaleString('id-ID');
}

async function refreshConnectionTarget(url, showSuccessAlert = false, shouldRender = true) {
    if (!isValidSheetsWebhook(url)) return;
    try {
        const res = await pingSheetsWebhook(url);
        activeTargetKey = res.targetKey || url;
        if (res.isOrcaV1) {
            connectionBadge.className = 'badge bg-success-subtle text-success border border-success';
            connectionBadge.textContent = `Terhubung • orca-v1 (${res.spreadsheetTitle})`;
            if (showSuccessAlert) showConfigFeedback('success', res.message);
        } else {
            connectionBadge.className = 'badge bg-warning-subtle text-warning border border-warning';
            connectionBadge.textContent = `Versi lama (${res.version})`;
            if (showSuccessAlert) showConfigFeedback('warning', res.message);
        }
    } catch (err) {
        activeTargetKey = url;
        connectionBadge.className = 'badge bg-danger-subtle text-danger border border-danger';
        connectionBadge.textContent = 'Koneksi gagal';
        if (showSuccessAlert) showConfigFeedback('danger', err.message || 'Gagal menghubungi Google Apps Script.');
    } finally {
        previewMap.clear();
        if (shouldRender) applyFilters();
    }
}

// Config event listeners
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
    previewMap.clear();
    updateSummaryAndButtons();
    renderTable();
});

toggleAutoSync?.addEventListener('change', () => {
    saveSheetsSyncConfig({ autoSyncOnEnd: toggleAutoSync.checked });
    showConfigFeedback(
        'info',
        toggleAutoSync.checked
            ? 'Auto-Sync aktif: sesi baru dari Operator View akan otomatis dikirim ke Sheet Tracker saat End Session.'
            : 'Auto-Sync nonaktif: pengiriman ke Sheet Tracker hanya dilakukan manual dari halaman ini.'
    );
});

btnClearLocalStatus?.addEventListener('click', () => {
    clearLocalSyncStatusMap(activeTargetKey);
    previewMap.clear();
    applyFilters();
    showConfigFeedback('info', 'Status sync lokal di browser telah direset untuk spreadsheet aktif.');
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

const MONTH_NAMES_ID = [
    'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
    'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];

function getLogMonthKey(log) {
    const ymd = normalizeLogDate(log);
    if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return '';
    return ymd.slice(0, 7);
}

function formatMonthLabel(ym) {
    const match = /^(\d{4})-(\d{2})$/.exec(String(ym || ''));
    if (!match) return String(ym || '');
    const year = match[1];
    const monthIdx = Number(match[2]) - 1;
    const monthName = MONTH_NAMES_ID[monthIdx] || match[2];
    return `${monthName} ${year}`;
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

// Filters & Data loading
function populateFilters() {
    const selBranch = fBranch?.value || 'all';
    const selStudio = fStudio.value;
    const selBrand = fBrand.value;
    const selPlatform = fPlatform.value;
    const selHost = fHost.value;
    const selMonth = fMonth?.value || 'all';

    const getAvailable = (key, logs) => [...new Set(logs.map((l) => l[key]).filter(Boolean))].sort();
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

    const matchBranch = (l) => selBranch === 'all' || (l.branch || '').toLowerCase() === selBranch.toLowerCase();
    const matchMonth = (l) => selMonth === 'all' || getLogMonthKey(l) === selMonth;

    // Populate Month options from all loaded logs (newest first) so user can switch months freely
    const availableMonths = [...new Set(allLogs.map(getLogMonthKey).filter(Boolean))].sort((a, b) => b.localeCompare(a));
    createOpts(availableMonths, fMonth, selMonth, formatMonthLabel);

    createOpts(
        getAvailable('studio_id', allLogs.filter((l) => matchBranch(l) && matchMonth(l) && (selBrand === 'all' || l.brand === selBrand) && (selPlatform === 'all' || l.platform === selPlatform) && (selHost === 'all' || l.host_name === selHost))),
        fStudio,
        selStudio
    );
    createOpts(
        getAvailable('brand', allLogs.filter((l) => matchBranch(l) && matchMonth(l) && (selStudio === 'all' || l.studio_id === selStudio) && (selPlatform === 'all' || l.platform === selPlatform) && (selHost === 'all' || l.host_name === selHost))),
        fBrand,
        selBrand
    );
    createOpts(
        getAvailable('platform', allLogs.filter((l) => matchBranch(l) && matchMonth(l) && (selStudio === 'all' || l.studio_id === selStudio) && (selBrand === 'all' || l.brand === selBrand) && (selHost === 'all' || l.host_name === selHost))),
        fPlatform,
        selPlatform
    );
    createOpts(
        getAvailable('host_name', allLogs.filter((l) => matchBranch(l) && matchMonth(l) && (selStudio === 'all' || l.studio_id === selStudio) && (selBrand === 'all' || l.brand === selBrand) && (selPlatform === 'all' || l.platform === selPlatform))),
        fHost,
        selHost
    );
}

function applyFilters() {
    populateFilters();

    const br = fBranch?.value || 'all';
    const s = fStudio.value;
    const b = fBrand.value;
    const p = fPlatform.value;
    const h = fHost.value;
    const st = fSyncStatus.value;
    const mo = fMonth?.value || 'all';

    filteredLogs = allLogs.filter((l) => {
        const mBranch = br === 'all' || (l.branch || '').toLowerCase() === br.toLowerCase();
        const mStudio = s === 'all' || l.studio_id === s;
        const mBrand = b === 'all' || l.brand === b;
        const mPlatform = p === 'all' || l.platform === p;
        const mHost = h === 'all' || l.host_name === h;
        const mStatus = st === 'all' || getLogSyncStatus(l) === st;
        const mMonth = mo === 'all' || getLogMonthKey(l) === mo;
        return mBranch && mStudio && mBrand && mPlatform && mHost && mStatus && mMonth;
    });

    updateSummaryAndButtons();
    renderTable();
}

function getTargetLogsForAction() {
    if (selectedIds.size > 0) {
        return filteredLogs.filter((l) => selectedIds.has(l.id));
    }
    return filteredLogs;
}

function updateSummaryAndButtons() {
    const targetLogs = getTargetLogsForAction();
    let matchedCount = 0;
    let rejectedCount = 0;

    targetLogs.forEach((log) => {
        const prev = previewMap.get(log.id);
        if (!prev) return;
        if (prev.success && prev.status === 'matched') matchedCount++;
        else if (!prev.success) rejectedCount++;
    });

    statTotalFiltered.textContent = filteredLogs.length;
    statSelectedCount.textContent = selectedIds.size > 0 ? `${selectedIds.size} dipilih` : `${filteredLogs.length} (semua filter)`;
    statPreviewMatched.textContent = matchedCount;
    statPreviewRejected.textContent = rejectedCount;
    const countEl = document.getElementById('ready-sync-count');
    if (countEl) countEl.textContent = matchedCount;

    btnPreviewSync.disabled = isBusy || targetLogs.length === 0;
    btnCommitSync.disabled = isBusy || matchedCount === 0;
}

function renderStatusBadge(log) {
    const meta = getEffectiveSyncMeta(log);
    const status = getLogSyncStatus(log);
    if (status === 'synced') {
        const sid = meta.sessionId ? ` title="Session ID: ${escapeHtml(meta.sessionId)}"` : '';
        return `<span class="badge bg-success-subtle text-success border border-success"${sid}>Sudah Sync</span>`;
    }
    if (status === 'failed') {
        const msg = meta.message ? ` title="${escapeHtml(meta.message)}"` : '';
        return `<span class="badge bg-danger-subtle text-danger border border-danger"${msg}>Gagal</span>`;
    }
    return `<span class="badge bg-secondary-subtle text-secondary border border-secondary">Belum Sync</span>`;
}

function renderPreviewCell(log) {
    const prev = previewMap.get(log.id);
    if (!prev) {
        const meta = getEffectiveSyncMeta(log);
        const status = getLogSyncStatus(log);
        if (status === 'synced' && meta.sessionId) {
            return `<div class="small text-success">Session: <code>${escapeHtml(meta.sessionId)}</code></div>`;
        }
        if (status === 'failed' && meta.message) {
            return `<div class="small text-danger text-start">${escapeHtml(meta.message)}</div>`;
        }
        return `<span class="text-secondary small">Klik Pratinjau untuk cek kecocokan</span>`;
    }

    if (prev.success && prev.status === 'synced') {
        return `<div class="small text-success fw-semibold">Tersinkron ✓</div>
                <div class="small text-secondary">ID: <code>${escapeHtml(prev.sessionId || '')}</code> (${escapeHtml((prev.platforms || []).join(', '))})</div>`;
    }

    if (prev.success && prev.status === 'matched') {
        const badge = prev.matchType === 'flexible_time'
            ? `<span class="badge bg-info-subtle text-info border border-info mb-1">Cocok (Toleransi Jam)</span>`
            : `<span class="badge bg-success-subtle text-success border border-success mb-1">Cocok (Exact)</span>`;
        const alreadyNote = prev.alreadySynced
            ? ` <span class="badge bg-secondary-subtle text-secondary border border-secondary mb-1">Update in-place (sudah ada)</span>`
            : '';
        return `${badge}${alreadyNote}<div class="small text-secondary">Target: <code>${escapeHtml(prev.sessionId || '')}</code> (${escapeHtml((prev.platforms || []).join(', '))})</div>`;
    }

    return `<span class="badge bg-danger-subtle text-danger border border-danger mb-1">Ditolak</span>
            <div class="small text-danger text-start">${escapeHtml(prev.message || 'Tidak cocok')}</div>`;
}

function renderTable() {
    if (filteredLogs.length === 0) {
        tbody.innerHTML = `<tr><td colspan="13" class="text-center py-5 text-secondary">Tidak ada data sesi yang sesuai dengan filter.</td></tr>`;
        paginationInfoEl.textContent = 'Showing 0 of 0 entries';
        paginationUlEl.innerHTML = '';
        checkAllEl.checked = false;
        return;
    }

    const totalPages = Math.ceil(filteredLogs.length / itemsPerPage);
    if (currentPage > totalPages) currentPage = 1;

    const startIndex = (currentPage - 1) * itemsPerPage;
    const pageLogs = filteredLogs.slice(startIndex, startIndex + itemsPerPage);

    tbody.innerHTML = pageLogs.map((l) => {
        const checked = selectedIds.has(l.id) ? 'checked' : '';
        const dateStr = normalizeLogDate(l) || '-';
        const locationStr = l.branch || l.location || '-';
        const totalDur = formatNumber(l.total_duration_seconds);
        const speaking = formatNumber(l.speaking_seconds);
        const facing = formatNumber(l.facing_camera_seconds);

        return `
        <tr>
            <td><input class="form-check-input bg-transparent border-secondary row-checkbox" type="checkbox" data-id="${escapeHtml(l.id)}" ${checked}></td>
            <td class="text-nowrap">${escapeHtml(locationStr)}</td>
            <td class="text-nowrap fw-medium">${escapeHtml(dateStr)}</td>
            <td class="text-nowrap">${escapeHtml(l.lsTime || '-')}</td>
            <td class="text-nowrap">${escapeHtml(l.studio_id || '-')}</td>
            <td class="fw-medium text-white">${escapeHtml(l.brand || '-')}</td>
            <td>${escapeHtml(l.platform || '-')}</td>
            <td class="text-uppercase fw-semibold text-white">${escapeHtml(l.host_name || '-')}</td>
            <td class="fw-bold text-info font-monospace">${totalDur}</td>
            <td class="fw-bold text-info font-monospace">${speaking}</td>
            <td class="fw-bold text-info font-monospace">${facing}</td>
            <td class="text-nowrap">${renderStatusBadge(l)}</td>
            <td style="min-width: 220px;">${renderPreviewCell(l)}</td>
        </tr>`;
    }).join('');

    const allOnPageSelected = pageLogs.length > 0 && pageLogs.every((l) => selectedIds.has(l.id));
    checkAllEl.checked = allOnPageSelected;

    const endCount = Math.min(startIndex + itemsPerPage, filteredLogs.length);
    paginationInfoEl.textContent = `Showing ${startIndex + 1} to ${endCount} of ${filteredLogs.length} entries`;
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

// Selection checkboxes
tbody?.addEventListener('change', (e) => {
    const cb = e.target.closest('.row-checkbox');
    if (!cb) return;
    const id = cb.dataset.id;
    if (cb.checked) selectedIds.add(id);
    else selectedIds.delete(id);
    updateSummaryAndButtons();
});

checkAllEl?.addEventListener('change', () => {
    const startIndex = (currentPage - 1) * itemsPerPage;
    const pageLogs = filteredLogs.slice(startIndex, startIndex + itemsPerPage);
    pageLogs.forEach((l) => {
        if (checkAllEl.checked) selectedIds.add(l.id);
        else selectedIds.delete(l.id);
    });
    renderTable();
    updateSummaryAndButtons();
});

// Filter change listeners
[fBranch, fStudio, fBrand, fPlatform, fHost, fSyncStatus, fMonth].forEach((el) => {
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

// Fetch by Date Range (or selected Month when Date Range is empty)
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
        const monthRange = getMonthDateRange(fMonth.value);
        start = monthRange.start;
        end = monthRange.end;
    }

    btnFetchData.disabled = true;
    btnFetchData.innerHTML = '<span class="spinner-border spinner-border-sm"></span>';
    try {
        allLogs = await getAllSessionLogs(start, end);
        selectedIds.clear();
        previewMap.clear();
        hideSyncBanner();
        currentPage = 1;
        applyFilters();
    } catch (err) {
        showSyncBanner('danger', `Gagal memuat data dari Firebase: ${err.message}`);
    } finally {
        btnFetchData.disabled = false;
        btnFetchData.innerHTML = '<i data-lucide="database" style="width: 14px;"></i> Fetch';
        try { lucide.createIcons(); } catch {}
    }
});

btnResetFilters?.addEventListener('click', async () => {
    if (fBranch) fBranch.value = 'all';
    fPlatform.value = 'all';
    fBrand.value = 'all';
    fHost.value = 'all';
    fStudio.value = 'all';
    fSyncStatus.value = 'all';
    if (fMonth) fMonth.value = 'all';
    if (fpInstance) fpInstance.clear();

    btnResetFilters.disabled = true;
    try {
        allLogs = await getAllSessionLogs();
        selectedIds.clear();
        previewMap.clear();
        hideSyncBanner();
        currentPage = 1;
        applyFilters();
    } catch (err) {
        showSyncBanner('danger', `Gagal memuat ulang data: ${err.message}`);
    } finally {
        btnResetFilters.disabled = false;
    }
});

// Step 1: Preview Matching (no writes)
btnPreviewSync?.addEventListener('click', async () => {
    const webhookUrl = webhookUrlInput.value.trim();
    if (!isValidSheetsWebhook(webhookUrl)) {
        showSyncBanner('danger', 'URL Google Apps Script tidak valid.');
        return;
    }
    const targets = getTargetLogsForAction();
    if (targets.length === 0) return;

    isBusy = true;
    updateSummaryAndButtons();
    btnPreviewSync.innerHTML = '<span class="spinner-border spinner-border-sm"></span> Memeriksa...';
    showSyncBanner('info', `Memeriksa kecocokan ${targets.length} log ke Google Sheets (tanpa menulis data)...`);

    try {
        activeTargetKey = await getActiveTargetKey(webhookUrl);
        const allowFlexibleTime = toggleFlexibleTime.checked;
        const results = await previewOrcaLogs(webhookUrl, targets, {
            allowFlexibleTime,
            onProgress: (done, total) => {
                showSyncBanner('info', `Memeriksa pratinjau ${done} / ${total} log...`);
            },
        });

        let matched = 0;
        let rejected = 0;
        results.forEach((res) => {
            if (!res || !res.sourceId) return;
            previewMap.set(res.sourceId, res);
            if (res.success && res.status === 'matched') matched++;
            else rejected++;
        });

        showSyncBanner(
            matched > 0 ? 'success' : 'warning',
            `Pratinjau selesai: ${matched} log cocok & siap dikirim, ${rejected} log ditolak. Periksa kolom keterangan pada tabel.`
        );
    } catch (err) {
        showSyncBanner('danger', `Pratinjau gagal: ${err.message}`);
    } finally {
        isBusy = false;
        btnPreviewSync.innerHTML = '<i data-lucide="search-check" style="width: 15px;"></i> 1. Pratinjau Pencocokan';
        try { lucide.createIcons(); } catch {}
        updateSummaryAndButtons();
        renderTable();
    }
});

// Step 2: Commit Matched Logs to Google Sheets
btnCommitSync?.addEventListener('click', async () => {
    const webhookUrl = webhookUrlInput.value.trim();
    if (!isValidSheetsWebhook(webhookUrl)) {
        showSyncBanner('danger', 'URL Google Apps Script tidak valid.');
        return;
    }

    const targets = getTargetLogsForAction();
    const readyItems = [];
    const logById = new Map();

    targets.forEach((log) => {
        const prev = previewMap.get(log.id);
        if (prev && prev.success && prev.status === 'matched' && prev.sessionId) {
            logById.set(log.id, log);
            readyItems.push({
                ...mapFirestoreLogToOrcaItem(log),
                expectedSessionId: prev.sessionId,
            });
        }
    });

    if (readyItems.length === 0) {
        showSyncBanner('warning', 'Tidak ada baris cocok untuk dikirim. Jalankan Pratinjau terlebih dahulu.');
        return;
    }

    isBusy = true;
    updateSummaryAndButtons();
    btnCommitSync.innerHTML = '<span class="spinner-border spinner-border-sm"></span> Mengirim...';
    showSyncBanner('info', `Mengirim ${readyItems.length} log cocok ke Google Sheets...`);

    try {
        activeTargetKey = await getActiveTargetKey(webhookUrl);
        const allowFlexibleTime = toggleFlexibleTime.checked;
        const results = await syncOrcaLogs(webhookUrl, readyItems, {
            allowFlexibleTime,
            onProgress: (done, total) => {
                showSyncBanner('info', `Menyinkronkan ${done} / ${total} log ke Google Sheets...`);
            },
        });

        let syncedCount = 0;
        let failedCount = 0;

        results.forEach((res) => {
            if (!res || !res.sourceId) return;
            previewMap.set(res.sourceId, res);
            const log = logById.get(res.sourceId);

            if (res.success && res.status === 'synced') {
                syncedCount++;
                if (log) {
                    saveLocalLogSyncStatus(log.id, {
                        status: 'synced',
                        sessionId: res.sessionId,
                        platforms: res.platforms,
                        matchType: res.matchType,
                        message: res.message,
                    }, activeTargetKey);
                }
            } else {
                failedCount++;
                if (log) {
                    saveLocalLogSyncStatus(log.id, {
                        status: 'failed',
                        message: res.message,
                    }, activeTargetKey);
                }
            }
        });

        showSyncBanner(
            failedCount === 0 ? 'success' : 'warning',
            `Sinkronisasi selesai: ${syncedCount} berhasil ditulis ke Google Sheets, ${failedCount} gagal. Buka Orbiz Operator Management → Sheet Tracker & Performa → klik "Muat Hasil ORCA" untuk melihat angka terbaru.`
        );
    } catch (err) {
        showSyncBanner('danger', `Sinkronisasi gagal: ${err.message}`);
    } finally {
        isBusy = false;
        btnCommitSync.innerHTML = `<i data-lucide="upload-cloud" style="width: 15px;"></i> 2. Kirim ke Sheet Tracker (<span id="ready-sync-count">0</span>)`;
        try { lucide.createIcons(); } catch {}
        updateSummaryAndButtons();
        renderTable();
    }
});

// Initial load
async function init() {
    try {
        const [, logs] = await Promise.all([
            refreshConnectionTarget(initialConfig.webhookUrl, false, false),
            getAllSessionLogs(),
        ]);
        allLogs = logs;
        applyFilters();
    } catch (err) {
        tbody.innerHTML = `<tr><td colspan="13" class="text-danger text-center py-5">Gagal memuat data dari Firebase: ${escapeHtml(err.message)}</td></tr>`;
    }
}

init();
