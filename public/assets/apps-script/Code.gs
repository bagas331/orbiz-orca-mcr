/**
 * ============================================================================
 * ORCA AI MONITORING + MCR LOGS — STANDALONE GOOGLE APPS SCRIPT (orca-mcr-v1)
 * ============================================================================
 * Mengirim SEMUA data AI Monitoring ORCA dan SEMUA data Log MCR yang sudah
 * disinkronkan berdasarkan 7 kunci (Brand, Location, Studio, Host, Tanggal,
 * Jam, Platform) langsung ke Google Spreadsheet tanpa perlu Tracker.
 *
 * Cara Pasang:
 * 1. Buka Google Spreadsheet tujuan -> Extensions -> Apps Script.
 * 2. Hapus kode lama, tempel seluruh kode ini, lalu Save.
 * 3. Klik Deploy -> New deployment -> Web app:
 *    - Execute as: Me
 *    - Who has access: Anyone
 * 4. Salin URL Web App (/exec) dan tempel di halaman ORCA Sheet Sync.
 * ============================================================================
 */

var SCRIPT_VERSION = 'orca-mcr-v1';
var SHEET_AI_MONITORING = 'AI_MONITORING_SYNC';
var SHEET_MCR_LOGS = 'MCR_LOGS_SYNC';
var MAX_BATCH_ITEMS = 500;

var AI_HEADERS = [
  'Date',
  'Schedule (Jam)',
  'Location',
  'Organization',
  'Studio',
  'Brand',
  'Platform',
  'Host',
  'Sync Status (ORCA-MCR)',
  'Total Duration (s)',
  'Face Detected (s)',
  'Face Detected (%)',
  'Facing Camera (s)',
  'Facing Camera (%)',
  'Head Down (s)',
  'Head Down (%)',
  'Not Facing (s)',
  'Not Facing (%)',
  'Off Frame (s)',
  'Off Frame (%)',
  'Speaking (s)',
  'Speaking (%)',
  'MCR Log Count',
  'MCR Manual Help (Count)',
  'MCR Manual Help (s)',
  'MCR Mic Silence (Count)',
  'MCR Mic Silence (s)',
  'MCR Backup (Count)',
  'MCR Backup (s)',
  'MCR Live IDs',
  'MCR Activities Summary',
  'Synced At',
  'ORCA Session ID',
];

var MCR_HEADERS = [
  'Date',
  'Event Time',
  'Schedule (Jam)',
  'Location',
  'Organization',
  'Studio',
  'Brand',
  'Platform',
  'Host',
  'Live ID',
  'Activity Type',
  'Duration (s)',
  'Matched ORCA ID',
  'Sync Status (7-Key)',
  'Message',
  'Synced At',
  'MCR Log ID',
];

function getTargetSpreadsheet() {
  try {
    var target = PropertiesService.getScriptProperties().getProperty('TARGET_SPREADSHEET_ID');
    if (target && String(target).trim()) {
      var raw = String(target).trim();
      var urlMatch = raw.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
      var targetId = urlMatch ? urlMatch[1] : raw;
      if (targetId && typeof SpreadsheetApp.openById === 'function') {
        return SpreadsheetApp.openById(targetId);
      }
    }
  } catch (e) {}
  return SpreadsheetApp.getActiveSpreadsheet();
}

function getSpreadsheetMetadata(ss) {
  var id = '';
  var url = '';
  try { id = typeof ss.getId === 'function' ? String(ss.getId() || '') : ''; } catch (e) {}
  try { url = typeof ss.getUrl === 'function' ? String(ss.getUrl() || '') : ''; } catch (e) {}
  return {
    spreadsheetId: id,
    spreadsheetTitle: ss.getName(),
    spreadsheetUrl: url,
  };
}

function createJsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return createJsonResponse({
    status: 'ok',
    version: SCRIPT_VERSION,
    message: 'ORCA + MCR Spreadsheet Sync Webhook Aktif & Siap',
    timestamp: new Date().toISOString(),
  });
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(30000);
  } catch (lockErr) {
    return createJsonResponse({
      success: false,
      message: 'Server Google Apps Script sedang sibuk. Coba beberapa saat lagi.',
    });
  }

  try {
    if (!e || !e.postData || !e.postData.contents) {
      return createJsonResponse({ success: false, message: 'Payload data kosong.' });
    }

    var payload = JSON.parse(e.postData.contents);
    var action = payload.action || 'ping';
    var ss = getTargetSpreadsheet();
    var meta = getSpreadsheetMetadata(ss);

    if (action === 'ping') {
      return createJsonResponse({
        success: true,
        version: SCRIPT_VERSION,
        message: 'Koneksi ke Google Spreadsheet berhasil!',
        spreadsheetId: meta.spreadsheetId,
        spreadsheetTitle: meta.spreadsheetTitle,
        spreadsheetUrl: meta.spreadsheetUrl,
        sheets: ss.getSheets().map(function(s) { return s.getName(); }),
      });
    }

    if (action === 'sync_unified_sessions') {
      var resAi = upsertRowsById(ss, SHEET_AI_MONITORING, AI_HEADERS, payload.items || [], mapAiItemToRow, '#0F172A');
      return createJsonResponse({
        success: true,
        version: SCRIPT_VERSION,
        sheetName: SHEET_AI_MONITORING,
        spreadsheetId: meta.spreadsheetId,
        spreadsheetTitle: meta.spreadsheetTitle,
        inserted: resAi.inserted,
        updated: resAi.updated,
        totalProcessed: resAi.totalProcessed,
        results: resAi.results,
      });
    }

    if (action === 'sync_mcr_logs') {
      var resMcr = upsertRowsById(ss, SHEET_MCR_LOGS, MCR_HEADERS, payload.items || [], mapMcrItemToRow, '#1E293B');
      return createJsonResponse({
        success: true,
        version: SCRIPT_VERSION,
        sheetName: SHEET_MCR_LOGS,
        spreadsheetId: meta.spreadsheetId,
        spreadsheetTitle: meta.spreadsheetTitle,
        inserted: resMcr.inserted,
        updated: resMcr.updated,
        totalProcessed: resMcr.totalProcessed,
        results: resMcr.results,
      });
    }

    return createJsonResponse({
      success: false,
      message: 'Action tidak dikenal: ' + action,
    });
  } catch (err) {
    return createJsonResponse({
      success: false,
      message: err && err.message ? err.message : String(err),
    });
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

function getOrInitSheet(ss, sheetName, headers, headerBg) {
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
  }

  var lastCol = sheet.getLastColumn();
  var lastRow = sheet.getLastRow();
  var needsHeader = lastRow === 0 || lastCol < headers.length;

  if (!needsHeader && lastRow >= 1) {
    var existingHeader = sheet.getRange(1, 1, 1, headers.length).getValues()[0];
    if (String(existingHeader[0] || '').trim() !== headers[0] ||
        String(existingHeader[headers.length - 1] || '').trim() !== headers[headers.length - 1]) {
      needsHeader = true;
    }
  }

  if (needsHeader) {
    var headerRange = sheet.getRange(1, 1, 1, headers.length);
    headerRange.setValues([headers]);
    headerRange.setBackground(headerBg || '#0F172A');
    headerRange.setFontColor('#FFFFFF');
    headerRange.setFontWeight('bold');
    headerRange.setHorizontalAlignment('center');
    headerRange.setVerticalAlignment('middle');
    sheet.setRowHeight(1, 30);
    sheet.setFrozenRows(1);
  }

  return sheet;
}

function sanitizeCellText(value) {
  var str = String(value == null || value === '' ? '-' : value);
  if (str === '-') return str;
  if (/^[=+@\t\r]/.test(str) || /^-[A-Za-z(=+@]/.test(str)) {
    return "'" + str;
  }
  return str;
}

function mapAiItemToRow(item, nowIso) {
  return [
    sanitizeCellText(item.date),
    sanitizeCellText(item.scheduleTime),
    sanitizeCellText(item.location),
    sanitizeCellText(item.organization),
    sanitizeCellText(item.studio),
    sanitizeCellText(item.brand),
    sanitizeCellText(item.platform),
    sanitizeCellText(item.host),
    sanitizeCellText(item.syncMatchType || 'orca_only'),
    Number(item.totalDurationSec || 0),
    Number(item.faceDetectedSec || 0),
    Number(item.faceDetectedPct || 0),
    Number(item.facingCameraSec || 0),
    Number(item.facingCameraPct || 0),
    Number(item.headDownSec || 0),
    Number(item.headDownPct || 0),
    Number(item.notFacingSec || 0),
    Number(item.notFacingPct || 0),
    Number(item.offFrameSec || 0),
    Number(item.offFramePct || 0),
    Number(item.speakingSec || 0),
    Number(item.speakingPct || 0),
    Number(item.mcrLogCount || 0),
    Number(item.mcrManualHelpCount || 0),
    Number(item.mcrManualHelpSeconds || 0),
    Number(item.mcrMicSilenceCount || 0),
    Number(item.mcrMicSilenceSeconds || 0),
    Number(item.mcrBackupCount || 0),
    Number(item.mcrBackupSeconds || 0),
    sanitizeCellText(item.mcrLiveIds),
    sanitizeCellText(item.mcrActivitiesSummary),
    nowIso,
    sanitizeCellText(item.id || ''),
  ];
}

function mapMcrItemToRow(item, nowIso) {
  return [
    sanitizeCellText(item.date),
    sanitizeCellText(item.eventTime),
    sanitizeCellText(item.scheduleTime),
    sanitizeCellText(item.location),
    sanitizeCellText(item.organization),
    sanitizeCellText(item.studio),
    sanitizeCellText(item.brand),
    sanitizeCellText(item.platform),
    sanitizeCellText(item.host),
    sanitizeCellText(item.liveId),
    sanitizeCellText(item.activityType),
    Number(item.durationSec || 0),
    sanitizeCellText(item.matchedOrcaId),
    sanitizeCellText(item.syncMatchType || 'unmatched'),
    sanitizeCellText(item.msg),
    nowIso,
    sanitizeCellText(item.id || ''),
  ];
}

function upsertRowsById(ss, sheetName, headers, items, rowMapper, headerBg) {
  if (!Array.isArray(items)) {
    throw new Error('Payload items harus berupa array.');
  }
  if (items.length > MAX_BATCH_ITEMS) {
    throw new Error('Ukuran batch melebihi batas maksimum (' + MAX_BATCH_ITEMS + ').');
  }

  var sheet = getOrInitSheet(ss, sheetName, headers, headerBg);
  var idColIdx = headers.length - 1;
  var nowIso = Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM-dd HH:mm:ss');

  var existingRowById = Object.create(null);
  var lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    var idValues = sheet.getRange(2, idColIdx + 1, lastRow - 1, 1).getValues();
    for (var i = 0; i < idValues.length; i++) {
      var key = String(idValues[i][0] || '').trim();
      if (key) {
        existingRowById[key] = i + 2;
      }
    }
  }

  var toAppend = [];
  var pendingAppendIdxById = Object.create(null);
  var updated = 0;
  var inserted = 0;
  var results = [];

  for (var j = 0; j < items.length; j++) {
    var item = items[j];
    if (!item || !item.id) continue;
    var itemId = String(item.id).trim();
    if (!itemId) continue;
    var rowValues = rowMapper(item, nowIso);
    var targetRow = existingRowById[itemId];

    if (targetRow) {
      sheet.getRange(targetRow, 1, 1, headers.length).setValues([rowValues]);
      updated++;
      results.push({ id: itemId, success: true, status: 'updated', row: targetRow });
    } else if (Object.prototype.hasOwnProperty.call(pendingAppendIdxById, itemId)) {
      toAppend[pendingAppendIdxById[itemId]].rowValues = rowValues;
    } else {
      pendingAppendIdxById[itemId] = toAppend.length;
      toAppend.push({ id: itemId, rowValues: rowValues });
    }
  }

  if (toAppend.length > 0) {
    var startRow = sheet.getLastRow() + 1;
    var matrix = toAppend.map(function(x) { return x.rowValues; });
    sheet.getRange(startRow, 1, matrix.length, headers.length).setValues(matrix);
    for (var k = 0; k < toAppend.length; k++) {
      inserted++;
      results.push({ id: toAppend[k].id, success: true, status: 'inserted', row: startRow + k });
    }
  }

  return {
    inserted: inserted,
    updated: updated,
    totalProcessed: inserted + updated,
    results: results,
  };
}
