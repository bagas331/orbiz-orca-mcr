import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import {
    enrichMcrLogs,
    buildSevenKeyTuple,
    syncOrcaAndMcrData,
} from '../public/assets/js/modules/orca-mcr-log-sync.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const sampleStudioRegistry = [
    { id: 'STUDIO 1', fidsId: 'STD-1', group: 'RECKITT', name: '1' },
    { id: 'STUDIO 16', fidsId: 'STD-16', group: 'ORCA', name: '16' },
];

const sampleFidsSchedules = [
    {
        id: 1,
        date: '2026-12-04',
        group: 'RECKITT',
        brand: 'VEET SHOPEE',
        platform: 'Shopee',
        host: 'NOVA',
        time: '12:00',
        duration: 180,
        studio: 'STD-1',
        location: 'Jakarta',
    },
    {
        id: 2,
        date: '2026-12-04',
        group: 'ORCA',
        brand: 'GREENFIELDS',
        platform: 'Shopee, Tiktok',
        host: 'AFNI',
        time: '10:00',
        duration: 120,
        studio: 'STD-16',
        location: 'Jakarta',
    },
];

const sampleMcrLogs = [
    {
        id: '-MCR1',
        brand: 'VEET SHOPEE',
        date: '04/12/26',
        host: 'NOVA',
        liveId: '41226_1215_SPVEE',
        msg: '[41226_1215_SPVEE] VEET SHOPEE STUDIO 1 [MANUAL HELP] Triggered.',
        time: '14:36:03',
        timestamp: 1796369763245,
    },
    {
        id: '-MCR2',
        date: '04/12/26',
        host: 'NOVA',
        msg: 'STUDIO 1 [ACKNOWLEDGED] Operator is responding.',
        time: '14:36:07',
        timestamp: 1796369767822,
    },
    {
        id: '-MCR3',
        date: '04/12/26',
        host: 'NOVA',
        msg: 'STUDIO 1 [MANUAL HELP] Total Duration : 56 Secs.',
        time: '14:37:04',
        timestamp: 1796369824769,
    },
    {
        id: '-MCR4',
        brand: 'GREENFIELDS',
        date: '04/12/26',
        host: 'AFNI',
        liveId: '41226_1012_STGRE',
        msg: '[41226_1012_STGRE] GREENFIELDS STUDIO 16 [MIC SILENCE] Audio finally restored. Total Silence: 20 Secs.',
        time: '11:43:58',
        timestamp: 1796359438575,
    },
    {
        id: '-MCR_UNMATCHED',
        brand: 'DUREX SHOPEE',
        date: '04/12/26',
        host: 'AGNES',
        liveId: '41226_1215_SPDUR',
        msg: '[41226_1215_SPDUR] DUREX SHOPEE STUDIO 6 [MANUAL HELP] Triggered.',
        time: '14:41:24',
        timestamp: 1796370084171,
    },
];

const sampleOrcaLogs = [
    {
        id: 'orca_sess_1',
        branch: 'Jakarta',
        organization: 'Reckitt',
        dateDay: '2026-12-04 Friday',
        lsTime: '12:00 - 15:00',
        studio_id: 'Studio 1 JKT',
        brand: 'VEET SHOPEE',
        platform: 'Shopee',
        host_name: 'NOVA',
        total_duration_seconds: 3600,
        face_detected_seconds: 3400,
        face_detected_pct: 94,
        facing_camera_seconds: 3000,
        facing_camera_pct: 83,
        head_down_seconds: 200,
        head_down_pct: 6,
        not_facing_seconds: 200,
        not_facing_pct: 6,
        off_frame_seconds: 200,
        off_frame_pct: 6,
        speaking_seconds: 2800,
        speaking_pct: 78,
    },
    {
        id: 'orca_sess_2',
        branch: 'Jakarta',
        organization: 'ORCA',
        dateDay: '2026-12-04',
        lsTime: '10:30 - 12:30', // Slightly shifted jam to test 6-key flexible fallback
        studio_id: 'Studio 16 JKT',
        brand: 'GREENFIELDS',
        platform: 'Shopee, Tiktok',
        host_name: 'AFNI',
        total_duration_seconds: 1800,
        facing_camera_seconds: 1500,
        facing_camera_pct: 83,
        speaking_seconds: 1200,
        speaking_pct: 67,
    },
];

test('enrichMcrLogs inherits context and resolves 7-key schedule attributes', () => {
    const enriched = enrichMcrLogs(sampleMcrLogs, sampleFidsSchedules, sampleStudioRegistry);
    assert.equal(enriched.length, 5);
    const mcr3 = enriched.find((x) => x.id === '-MCR3');
    assert.equal(mcr3.brand, 'VEET SHOPEE');
    assert.equal(mcr3.studio, 'Studio 1 JKT');
    assert.equal(mcr3.scheduleTime, '12:00 - 15:00');
    assert.equal(mcr3.platform, 'Shopee');
    assert.equal(mcr3.activityType, 'MANUAL HELP');
    assert.equal(mcr3.durationSec, 56);
});

test('syncOrcaAndMcrData joins ORCA and MCR logs by 7-key and flexible 6-key', () => {
    const res = syncOrcaAndMcrData(
        sampleOrcaLogs,
        sampleMcrLogs,
        sampleFidsSchedules,
        sampleStudioRegistry,
        { allowFlexibleTime: true }
    );

    assert.equal(res.stats.totalOrca, 2);
    assert.equal(res.stats.totalMcrLogs, 5);
    assert.equal(res.stats.matchedOrcaCount, 2);
    assert.equal(res.stats.matchedMcrCount, 4);
    assert.equal(res.stats.mcrOnlyCount, 1);

    const veet = res.unifiedSessions.find((s) => s.id === 'orca_sess_1');
    assert.equal(veet.syncMatchType, 'exact_7key');
    assert.equal(veet.mcrLogCount, 3);
    assert.equal(veet.mcrManualHelpCount, 1);
    assert.equal(veet.mcrManualHelpSeconds, 56);
    assert.equal(veet.mcrAcknowledgeCount, 1);
    assert.equal(veet.totalDurationSec, 3600);
    assert.equal(veet.speakingSec, 2800);

    const greenfields = res.unifiedSessions.find((s) => s.id === 'orca_sess_2');
    assert.equal(greenfields.syncMatchType, 'flexible_6key');
    assert.equal(greenfields.mcrMicSilenceCount, 1);
    assert.equal(greenfields.mcrMicSilenceSeconds, 20);
});

test('standalone Code.gs handles ping, sync_unified_sessions, sync_mcr_logs idempotently', () => {
    const codePath = path.join(__dirname, '../google-apps-script/Code.gs');
    const code = fs.readFileSync(codePath, 'utf8');

    // In-memory SpreadsheetApp mock
    const sheets = new Map();
    function makeSheet(name) {
        const data = [];
        return {
            getName: () => name,
            getLastRow: () => data.length,
            getLastColumn: () => (data[0] ? data[0].length : 0),
            setRowHeight() {},
            setFrozenRows() {},
            deleteRow(rowNum) {
                data.splice(rowNum - 1, 1);
            },
            getRange(row, col, numRows, numCols) {
                return {
                    getValues() {
                        const out = [];
                        for (let r = 0; r < numRows; r++) {
                            const rowArr = data[row - 1 + r] || [];
                            const slice = [];
                            for (let c = 0; c < numCols; c++) {
                                slice.push(rowArr[col - 1 + c] ?? '');
                            }
                            out.push(slice);
                        }
                        return out;
                    },
                    setValues(matrix) {
                        for (let r = 0; r < matrix.length; r++) {
                            const rIdx = row - 1 + r;
                            if (!data[rIdx]) data[rIdx] = [];
                            for (let c = 0; c < matrix[r].length; c++) {
                                data[rIdx][col - 1 + c] = matrix[r][c];
                            }
                        }
                    },
                    setBackground() {},
                    setFontColor() {},
                    setFontWeight() {},
                    setHorizontalAlignment() {},
                    setVerticalAlignment() {},
                    setNumberFormat() {},
                };
            },
            _data: data,
        };
    }

    const mockSpreadsheet = {
        getId: () => 'sheet_test_123',
        getName: () => 'ORCA_MCR_MASTER',
        getUrl: () => 'https://docs.google.com/spreadsheets/d/sheet_test_123',
        getSheets: () => Array.from(sheets.values()),
        getSheetByName: (n) => sheets.get(n) || null,
        insertSheet: (n) => {
            const s = makeSheet(n);
            sheets.set(n, s);
            return s;
        },
    };

    const ctx = {
        SpreadsheetApp: { getActiveSpreadsheet: () => mockSpreadsheet },
        PropertiesService: { getScriptProperties: () => ({ getProperty: () => null }) },
        LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
        ContentService: {
            MimeType: { JSON: 'application/json' },
            createTextOutput: (txt) => ({ setMimeType: () => txt }),
        },
        Utilities: { formatDate: () => '2026-12-04 15:00:00' },
        console,
    };

    vm.runInNewContext(code, ctx);

    const pingRes = JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify({ action: 'ping' }) } }));
    assert.equal(pingRes.success, true);
    assert.equal(pingRes.version, 'orca-mcr-v1');

    const synced = syncOrcaAndMcrData(sampleOrcaLogs, sampleMcrLogs, sampleFidsSchedules, sampleStudioRegistry);
    const aiRes1 = JSON.parse(ctx.doPost({
        postData: { contents: JSON.stringify({ action: 'sync_unified_sessions', items: synced.unifiedSessions }) },
    }));
    assert.equal(aiRes1.success, true);
    assert.equal(aiRes1.inserted, 2);
    assert.equal(aiRes1.updated, 0);

    // Re-sync same sessions -> updates in-place with 0 duplicates!
    const aiRes2 = JSON.parse(ctx.doPost({
        postData: { contents: JSON.stringify({ action: 'sync_unified_sessions', items: synced.unifiedSessions }) },
    }));
    assert.equal(aiRes2.inserted, 0);
    assert.equal(aiRes2.updated, 2);
    assert.equal(sheets.get('AI_MONITORING_SYNC')._data.length, 3); // 1 header + 2 rows

    const mcrRes = JSON.parse(ctx.doPost({
        postData: { contents: JSON.stringify({ action: 'sync_mcr_logs', items: synced.mcrLogs }) },
    }));
    assert.equal(mcrRes.success, true);
    assert.equal(mcrRes.inserted, 5);
    assert.equal(sheets.get('MCR_LOGS_SYNC')._data.length, 6); // 1 header + 5 rows

    // Re-sync MCR logs with Firebase '-MCR...' IDs -> MUST update in-place with 0 duplicates!
    const mcrRes2 = JSON.parse(ctx.doPost({
        postData: { contents: JSON.stringify({ action: 'sync_mcr_logs', items: synced.mcrLogs }) },
    }));
    assert.equal(mcrRes2.success, true);
    assert.equal(mcrRes2.inserted, 0);
    assert.equal(mcrRes2.updated, 5);
    assert.equal(sheets.get('MCR_LOGS_SYNC')._data.length, 6);

    // Double-saved ORCA session (different doc ID, identical 7-key + metrics) -> updates in-place, 0 duplicates!
    const duplicateOrcaDifferentId = { ...synced.unifiedSessions[0], id: 'orca_sess_1_double_save' };
    const aiResDup = JSON.parse(ctx.doPost({
        postData: { contents: JSON.stringify({ action: 'sync_unified_sessions', items: [duplicateOrcaDifferentId] }) },
    }));
    assert.equal(aiResDup.inserted, 0);
    assert.equal(aiResDup.updated, 1);
    assert.equal(sheets.get('AI_MONITORING_SYNC')._data.length, 3);

    // Pre-existing duplicate rows sitting in sheet -> cleaned up via deduplicate_sheets!
    const aiSheetData = sheets.get('AI_MONITORING_SYNC')._data;
    aiSheetData.push([...aiSheetData[1]]); // manually inject a duplicate row
    assert.equal(aiSheetData.length, 4);
    const dedupeRes = JSON.parse(ctx.doPost({
        postData: { contents: JSON.stringify({ action: 'deduplicate_sheets' }) },
    }));
    assert.equal(dedupeRes.success, true);
    assert.equal(dedupeRes.aiDuplicatesRemoved, 1);
    assert.equal(aiSheetData.length, 3);

    // Security: formula injection sanitization + same-batch deduplication
    const secRes = JSON.parse(ctx.doPost({
        postData: {
            contents: JSON.stringify({
                action: 'sync_mcr_logs',
                items: [
                    { id: 'inj_1', brand: '=HYPERLINK("http://evil")', host: '+1+1', msg: '@SUM(A1)', durationSec: 0 },
                    { id: 'inj_1', brand: '=HYPERLINK("http://evil")', host: '+1+1', msg: '@SUM(A1)', durationSec: 0 },
                ],
            }),
        },
    }));
    assert.equal(secRes.inserted, 1);
    const lastMcrRow = sheets.get('MCR_LOGS_SYNC')._data.at(-1);
    assert.equal(lastMcrRow[6], "'=HYPERLINK(\"http://evil\")");
    assert.equal(lastMcrRow[8], "'+1+1");
    assert.equal(lastMcrRow[14], "'@SUM(A1)");
});
