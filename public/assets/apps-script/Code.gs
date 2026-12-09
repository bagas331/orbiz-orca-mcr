/**
 * ============================================================================
 * ORCA + MCR LIVE STREAMING SYNC — GOOGLE APPS SCRIPT (orca-mcr-v2)
 * ============================================================================
 * 1 TAB TUNGGAL: `LIVE_STREAMING_SYNC`
 * Memuat gabungan data AI Monitoring ORCA + Data Log MCR khusus sesi
 * live streaming yang disinkronkan berdasarkan 7 kunci:
 *   (Brand, Location, Studio, Host, Tanggal, Jam, Platform)
 *
 * Anti-Duplikasi Berlapis:
 * 1. Upsert berdasarkan Content Fingerprint (7-Key + metrik AI ORCA) & 7-Key.
 * 2. Upgrade otomatis in-place bila baris MCR-only kemudian dilengkapi
 *    hasil AI Monitoring ORCA dengan 7-Key yang sama (0 duplikat).
 * 3. Deduplikasi dalam batch & pembersihan otomatis baris duplikat lama.
 * 4. Migrasi otomatis: menghapus kolom lama `Status Sync (7-Key)` & `Sync Key`
 *    jika masih ada pada tab `LIVE_STREAMING_SYNC` sebelumnya.
 *
 * Cara Pasang:
 * 1. Buka Google Spreadsheet tujuan -> Extensions -> Apps Script.
 * 2. Hapus kode lama, tempel seluruh kode ini, lalu Save.
 * 3. Deploy -> New deployment (atau Manage deployments -> Edit -> New version) -> Web app:
 *    - Execute as: Me
 *    - Who has access: Anyone
 * 4. Salin URL Web App (/exec) dan tempel di halaman ORCA Spreadsheet Sync.
 * ============================================================================
 */

var SCRIPT_VERSION = 'orca-mcr-v2';
var SHEET_LIVE_STREAMING = 'LIVE_STREAMING_SYNC';
var MAX_BATCH_ITEMS = 500;

var LIVE_HEADERS = [
  'Date',
  'Schedule (Jam)',
  'Location',
  'Organization',
  'Studio',
  'Brand',
  'Platform',
  'Host',
  'Live ID (MCR)',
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
  'MCR Acknowledge (Count)',
  'MCR Activities Summary',
  'Synced At',
];

var REMOVED_LEGACY_HEADERS = ['Sync Key', 'Status Sync (7-Key)'];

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
    sheetName: SHEET_LIVE_STREAMING,
    message: 'ORCA + MCR Live Streaming Sync Webhook Aktif & Siap',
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
        sheetName: SHEET_LIVE_STREAMING,
        message: 'Koneksi ke Google Spreadsheet berhasil!',
        spreadsheetId: meta.spreadsheetId,
        spreadsheetTitle: meta.spreadsheetTitle,
        spreadsheetUrl: meta.spreadsheetUrl,
        sheets: ss.getSheets().map(function(s) { return s.getName(); }),
      });
    }

    if (action === 'deduplicate_sheets') {
      var sheet = ss.getSheetByName(SHEET_LIVE_STREAMING);
      var removed = 0;
      if (sheet && sheet.getLastRow() > 0) {
        migrateLegacyColumns(sheet);
        if (sheet.getLastRow() > 1) {
          removed = scanAndCleanLiveSheet(sheet).duplicatesRemoved;
        }
      }
      if (typeof SpreadsheetApp.flush === 'function') SpreadsheetApp.flush();
      return createJsonResponse({
        success: true,
        version: SCRIPT_VERSION,
        sheetName: SHEET_LIVE_STREAMING,
        spreadsheetId: meta.spreadsheetId,
        spreadsheetTitle: meta.spreadsheetTitle,
        duplicatesRemoved: removed,
        message: removed > 0
          ? 'Berhasil menghapus ' + removed + ' baris duplikat pada tab ' + SHEET_LIVE_STREAMING + '.'
          : 'Tab ' + SHEET_LIVE_STREAMING + ' sudah bersih (0 baris duplikat).',
      });
    }

    if (action === 'sync_live_streaming') {
      var res = upsertLiveStreamingRows(ss, payload.items || []);
      if (typeof SpreadsheetApp.flush === 'function') SpreadsheetApp.flush();
      return createJsonResponse({
        success: true,
        version: SCRIPT_VERSION,
        sheetName: SHEET_LIVE_STREAMING,
        spreadsheetId: meta.spreadsheetId,
        spreadsheetTitle: meta.spreadsheetTitle,
        inserted: res.inserted,
        updated: res.updated,
        upgraded: res.upgraded,
        skipped: res.skipped,
        duplicatesRemoved: res.duplicatesRemoved,
        totalProcessed: res.totalProcessed,
        results: res.results,
      });
    }

    return createJsonResponse({
      success: false,
      message: 'Action tidak dikenal: ' + action + '. Pastikan aplikasi & Code.gs memakai versi ' + SCRIPT_VERSION + '.',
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

function migrateLegacyColumns(sheet) {
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow < 1 || lastCol < 1 || typeof sheet.deleteColumn !== 'function') return;

  var headerRow = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  var colsToDelete = [];
  for (var c = 0; c < headerRow.length; c++) {
    var name = String(headerRow[c] || '').trim();
    if (REMOVED_LEGACY_HEADERS.indexOf(name) !== -1) {
      colsToDelete.push(c + 1);
    }
  }
  // Delete right-to-left so lower column indices stay intact
  for (var i = colsToDelete.length - 1; i >= 0; i--) {
    sheet.deleteColumn(colsToDelete[i]);
  }
}

function getOrInitLiveSheet(ss) {
  var sheet = ss.getSheetByName(SHEET_LIVE_STREAMING);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_LIVE_STREAMING);
  }

  migrateLegacyColumns(sheet);

  var lastCol = sheet.getLastColumn();
  var lastRow = sheet.getLastRow();
  var needsHeader = lastRow === 0 || lastCol < LIVE_HEADERS.length;

  if (!needsHeader && lastRow >= 1) {
    var existingHeader = sheet.getRange(1, 1, 1, LIVE_HEADERS.length).getValues()[0];
    if (String(existingHeader[0] || '').trim() !== LIVE_HEADERS[0] ||
        String(existingHeader[8] || '').trim() !== LIVE_HEADERS[8] ||
        String(existingHeader[LIVE_HEADERS.length - 1] || '').trim() !== LIVE_HEADERS[LIVE_HEADERS.length - 1]) {
      needsHeader = true;
    }
  }

  if (needsHeader) {
    var headerRange = sheet.getRange(1, 1, 1, LIVE_HEADERS.length);
    headerRange.setValues([LIVE_HEADERS]);
    headerRange.setBackground('#0F172A');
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

function normalizeIdKey(value) {
  var str = String(value == null ? '' : value).trim();
  if (str.charAt(0) === "'") {
    str = str.substring(1).trim();
  }
  if (!str || str === '-') return '';
  return str;
}

function normalizeCellKey(value) {
  var str = String(value == null ? '' : value).trim();
  if (str.charAt(0) === "'") {
    str = str.substring(1).trim();
  }
  return str.replace(/\s+/g, ' ').toLowerCase();
}

function formatSheetDateKey(value) {
  if (Object.prototype.toString.call(value) === '[object Date]') {
    return Utilities.formatDate(value, 'Asia/Jakarta', 'yyyy-MM-dd');
  }
  return normalizeCellKey(value);
}

function buildSevenKeyIdentityFromValues(dateVal, scheduleVal, locVal, studioVal, brandVal, platformVal, hostVal) {
  var date = formatSheetDateKey(dateVal);
  var schedule = normalizeCellKey(scheduleVal);
  var loc = normalizeCellKey(locVal);
  var studio = normalizeCellKey(studioVal);
  var brand = normalizeCellKey(brandVal);
  var platform = normalizeCellKey(platformVal);
  var host = normalizeCellKey(hostVal);
  if (!date || !brand || !studio || !loc) return '';
  return [date, schedule, loc, studio, brand, platform, host].join('|');
}

function buildItemSevenKey(item) {
  return buildSevenKeyIdentityFromValues(
    item.date, item.scheduleTime, item.location, item.studio, item.brand, item.platform, item.host
  );
}

function buildRowSevenKey(row) {
  return buildSevenKeyIdentityFromValues(
    row[0], row[1], row[2], row[4], row[5], row[6], row[7]
  );
}

function buildAiFingerprintFromItem(item) {
  if (item.hasAiData === false || item.totalDurationSec === null || item.totalDurationSec === undefined) return '';
  var sevenKey = buildItemSevenKey(item);
  if (!sevenKey) return '';
  return [
    sevenKey,
    String(Math.round(Number(item.totalDurationSec || 0))),
    String(Math.round(Number(item.facingCameraSec || 0))),
    String(Math.round(Number(item.speakingSec || 0))),
  ].join('|');
}

function buildAiFingerprintFromRow(row) {
  if (row[9] === '' || row[9] === null || row[9] === undefined || row[9] === '-') return '';
  var sevenKey = buildRowSevenKey(row);
  if (!sevenKey) return '';
  return [
    sevenKey,
    String(Math.round(Number(row[9] || 0))),
    String(Math.round(Number(row[12] || 0))),
    String(Math.round(Number(row[20] || 0))),
  ].join('|');
}

function numOrBlank(val, hasAi) {
  if (!hasAi || val === null || val === undefined || val === '') return '';
  return Number(val || 0);
}

function mapLiveItemToRow(item, nowIso) {
  var hasAi = item.hasAiData !== false && item.totalDurationSec !== null && item.totalDurationSec !== undefined;
  return [
    sanitizeCellText(item.date),
    sanitizeCellText(item.scheduleTime),
    sanitizeCellText(item.location),
    sanitizeCellText(item.organization),
    sanitizeCellText(item.studio),
    sanitizeCellText(item.brand),
    sanitizeCellText(item.platform),
    sanitizeCellText(item.host),
    sanitizeCellText(item.mcrLiveIds),
    numOrBlank(item.totalDurationSec, hasAi),
    numOrBlank(item.faceDetectedSec, hasAi),
    numOrBlank(item.faceDetectedPct, hasAi),
    numOrBlank(item.facingCameraSec, hasAi),
    numOrBlank(item.facingCameraPct, hasAi),
    numOrBlank(item.headDownSec, hasAi),
    numOrBlank(item.headDownPct, hasAi),
    numOrBlank(item.notFacingSec, hasAi),
    numOrBlank(item.notFacingPct, hasAi),
    numOrBlank(item.offFrameSec, hasAi),
    numOrBlank(item.offFramePct, hasAi),
    numOrBlank(item.speakingSec, hasAi),
    numOrBlank(item.speakingPct, hasAi),
    Number(item.mcrLogCount || 0),
    Number(item.mcrManualHelpCount || 0),
    Number(item.mcrManualHelpSeconds || 0),
    Number(item.mcrMicSilenceCount || 0),
    Number(item.mcrMicSilenceSeconds || 0),
    Number(item.mcrBackupCount || 0),
    Number(item.mcrBackupSeconds || 0),
    Number(item.mcrAcknowledgeCount || 0),
    sanitizeCellText(item.mcrActivitiesSummary),
    nowIso,
  ];
}

function applyPlainTextFormat(sheet, startRow, numRows) {
  if (numRows <= 0) return;
  var textCols = [1, 2, 9];
  for (var i = 0; i < textCols.length; i++) {
    var range = sheet.getRange(startRow, textCols[i], numRows, 1);
    if (typeof range.setNumberFormat === 'function') {
      range.setNumberFormat('@');
    }
  }
}

function scanAndCleanLiveSheet(sheet) {
  var rowByAiFp = Object.create(null);
  var mcrRowBySevenKey = Object.create(null);
  var orcaRowBySevenKey = Object.create(null);
  var duplicateRows = [];

  var lastRow = sheet.getLastRow();
  if (lastRow <= 1) {
    return {
      rowByAiFp: rowByAiFp,
      mcrRowBySevenKey: mcrRowBySevenKey,
      orcaRowBySevenKey: orcaRowBySevenKey,
      duplicatesRemoved: 0,
    };
  }

  var allRows = sheet.getRange(2, 1, lastRow - 1, LIVE_HEADERS.length).getValues();
  for (var i = 0; i < allRows.length; i++) {
    var rowNum = i + 2;
    var row = allRows[i];
    var sevenKey = buildRowSevenKey(row);
    var aiFp = buildAiFingerprintFromRow(row);
    var isMcrOnlyRow = !aiFp;

    var isDup = (aiFp && Object.prototype.hasOwnProperty.call(rowByAiFp, aiFp)) ||
      (isMcrOnlyRow && sevenKey && (
        Object.prototype.hasOwnProperty.call(mcrRowBySevenKey, sevenKey) ||
        Object.prototype.hasOwnProperty.call(orcaRowBySevenKey, sevenKey)
      ));

    if (isDup) {
      duplicateRows.push(rowNum);
    } else {
      if (aiFp) rowByAiFp[aiFp] = rowNum;
      if (sevenKey) {
        if (isMcrOnlyRow) mcrRowBySevenKey[sevenKey] = rowNum;
        else orcaRowBySevenKey[sevenKey] = rowNum;
      }
    }
  }

  if (duplicateRows.length > 0 && typeof sheet.deleteRow === 'function') {
    for (var d = duplicateRows.length - 1; d >= 0; d--) {
      sheet.deleteRow(duplicateRows[d]);
    }
    // Re-index cleanly after deletion
    rowByAiFp = Object.create(null);
    mcrRowBySevenKey = Object.create(null);
    orcaRowBySevenKey = Object.create(null);
    var newLastRow = sheet.getLastRow();
    if (newLastRow > 1) {
      var cleanRows = sheet.getRange(2, 1, newLastRow - 1, LIVE_HEADERS.length).getValues();
      for (var c = 0; c < cleanRows.length; c++) {
        var rNum = c + 2;
        var r = cleanRows[c];
        var cSeven = buildRowSevenKey(r);
        var cFp = buildAiFingerprintFromRow(r);
        if (cFp) rowByAiFp[cFp] = rNum;
        if (cSeven) {
          if (!cFp) mcrRowBySevenKey[cSeven] = rNum;
          else orcaRowBySevenKey[cSeven] = rNum;
        }
      }
    }
  }

  return {
    rowByAiFp: rowByAiFp,
    mcrRowBySevenKey: mcrRowBySevenKey,
    orcaRowBySevenKey: orcaRowBySevenKey,
    duplicatesRemoved: duplicateRows.length,
  };
}

function upsertLiveStreamingRows(ss, items) {
  if (!Array.isArray(items)) {
    throw new Error('Payload items harus berupa array.');
  }
  if (items.length > MAX_BATCH_ITEMS) {
    throw new Error('Ukuran batch melebihi batas maksimum (' + MAX_BATCH_ITEMS + ').');
  }

  var sheet = getOrInitLiveSheet(ss);
  var nowIso = Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM-dd HH:mm:ss');

  var scan = scanAndCleanLiveSheet(sheet);
  var rowByAiFp = scan.rowByAiFp;
  var mcrRowBySevenKey = scan.mcrRowBySevenKey;
  var orcaRowBySevenKey = scan.orcaRowBySevenKey;

  var toAppend = [];
  var pendingIdxByKey = Object.create(null);
  var pendingIdxByAiFp = Object.create(null);
  var pendingMcrIdxBySeven = Object.create(null);
  var pendingOrcaIdxBySeven = Object.create(null);

  var inserted = 0;
  var updated = 0;
  var upgraded = 0;
  var skipped = 0;
  var results = [];

  for (var j = 0; j < items.length; j++) {
    var item = items[j];
    if (!item) continue;
    var syncKey = normalizeIdKey(item.syncKey || item.id);
    var sevenKey = buildItemSevenKey(item);
    var aiFp = buildAiFingerprintFromItem(item);
    if (!syncKey && !sevenKey && !aiFp) continue;

    var isMcrOnly = (syncKey && syncKey.indexOf('mcr:') === 0) || item.hasAiData === false || !aiFp;
    var rowValues = mapLiveItemToRow(item, nowIso);

    // If an MCR-only row arrives for a 7-key session that ALREADY has an ORCA row, do not create a duplicate!
    if (isMcrOnly && sevenKey && (
      Object.prototype.hasOwnProperty.call(orcaRowBySevenKey, sevenKey) ||
      Object.prototype.hasOwnProperty.call(pendingOrcaIdxBySeven, sevenKey)
    )) {
      skipped++;
      results.push({ id: syncKey || sevenKey, success: true, status: 'skipped_existing_orca' });
      continue;
    }

    var targetRow = (aiFp ? rowByAiFp[aiFp] : 0) ||
      (isMcrOnly && sevenKey ? mcrRowBySevenKey[sevenKey] : 0) || 0;
    var isUpgrade = false;

    // Upgrade existing MCR-only row in-place when ORCA AI Monitoring data arrives for the same 7-key!
    if (!targetRow && !isMcrOnly && sevenKey && mcrRowBySevenKey[sevenKey]) {
      targetRow = mcrRowBySevenKey[sevenKey];
      delete mcrRowBySevenKey[sevenKey];
      isUpgrade = true;
    }

    if (targetRow) {
      applyPlainTextFormat(sheet, targetRow, 1);
      sheet.getRange(targetRow, 1, 1, LIVE_HEADERS.length).setValues([rowValues]);
      if (aiFp) rowByAiFp[aiFp] = targetRow;
      if (sevenKey) {
        if (isMcrOnly) mcrRowBySevenKey[sevenKey] = targetRow;
        else orcaRowBySevenKey[sevenKey] = targetRow;
      }
      if (isUpgrade) upgraded++;
      else updated++;
      results.push({ id: syncKey || sevenKey, success: true, status: isUpgrade ? 'upgraded' : 'updated', row: targetRow });
      continue;
    }

    // Same-batch deduplication & MCR->ORCA in-batch upgrade
    if (syncKey && Object.prototype.hasOwnProperty.call(pendingIdxByKey, syncKey)) {
      toAppend[pendingIdxByKey[syncKey]].rowValues = rowValues;
      continue;
    }
    if (aiFp && Object.prototype.hasOwnProperty.call(pendingIdxByAiFp, aiFp)) {
      toAppend[pendingIdxByAiFp[aiFp]].rowValues = rowValues;
      continue;
    }
    if (!isMcrOnly && sevenKey && Object.prototype.hasOwnProperty.call(pendingMcrIdxBySeven, sevenKey)) {
      var upIdx = pendingMcrIdxBySeven[sevenKey];
      delete pendingMcrIdxBySeven[sevenKey];
      toAppend[upIdx] = { id: syncKey || sevenKey, rowValues: rowValues };
      if (syncKey) pendingIdxByKey[syncKey] = upIdx;
      if (aiFp) pendingIdxByAiFp[aiFp] = upIdx;
      pendingOrcaIdxBySeven[sevenKey] = upIdx;
      continue;
    }
    if (isMcrOnly && sevenKey && Object.prototype.hasOwnProperty.call(pendingMcrIdxBySeven, sevenKey)) {
      toAppend[pendingMcrIdxBySeven[sevenKey]].rowValues = rowValues;
      continue;
    }

    var nextIdx = toAppend.length;
    if (syncKey) pendingIdxByKey[syncKey] = nextIdx;
    if (aiFp) pendingIdxByAiFp[aiFp] = nextIdx;
    if (sevenKey) {
      if (isMcrOnly) pendingMcrIdxBySeven[sevenKey] = nextIdx;
      else pendingOrcaIdxBySeven[sevenKey] = nextIdx;
    }
    toAppend.push({ id: syncKey || sevenKey, rowValues: rowValues });
  }

  if (toAppend.length > 0) {
    var startRow = sheet.getLastRow() + 1;
    var matrix = toAppend.map(function(x) { return x.rowValues; });
    applyPlainTextFormat(sheet, startRow, matrix.length);
    sheet.getRange(startRow, 1, matrix.length, LIVE_HEADERS.length).setValues(matrix);
    for (var k = 0; k < toAppend.length; k++) {
      inserted++;
      results.push({ id: toAppend[k].id, success: true, status: 'inserted', row: startRow + k });
    }
  }

  return {
    inserted: inserted,
    updated: updated,
    upgraded: upgraded,
    skipped: skipped,
    duplicatesRemoved: scan.duplicatesRemoved,
    totalProcessed: inserted + updated + upgraded,
    results: results,
  };
}
