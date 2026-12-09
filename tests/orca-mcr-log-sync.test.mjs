import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import {
    enrichMcrLogs,
    isLiveStreamingMcrLog,
    syncOrcaAndMcrData,
    filterOrcaAndMcrUnifiedRows,
} from '../public/assets/js/modules/orca-mcr-log-sync.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const sampleStudioRegistry = [
    { id: 'STUDIO 1', fidsId: 'STD-1', group: 'RECKITT', name: '1' },
    { id: 'STUDIO 6', fidsId: 'STD-6', group: 'RECKITT', name: '6' },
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
    {
        id: 3,
        date: '2026-12-04',
        group: 'RECKITT',
        brand: 'DUREX SHOPEE',
        platform: 'Shopee',
        host: 'AGNES',
        time: '12:00',
        duration: 180,
        studio: 'STD-6',
        location: 'Jakarta',
    },
];

const sampleMcrLogs = [
    // Non-live SYSTEM logs (MUST be excluded!)
    {
        id: '-SYS1',
        date: '04/12/26',
        host: 'Administrator cleared all operational logs.',
        msg: 'SYSTEM',
        time: '11:38:40',
        timestamp: 1796359120632,
    },
    {
        id: '-SYS2',
        brand: 'IDLE_MODE',
        date: '04/12/26',
        host: '-',
        msg: 'STUDIO 6 [SYSTEM FATAL] Mic hardware terputus tiba-tiba.',
        time: '11:40:00',
        timestamp: 1796359200000,
    },
    // Live MCR logs for VEET SHOPEE (matches ORCA exact 7-key)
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
    // Live MCR log for GREENFIELDS (matches ORCA flexible 6-key)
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
    // Live MCR logs for DUREX SHOPEE (no ORCA AI Monitoring log -> grouped into 1 MCR-only live row)
    {
        id: '-MCR5',
        brand: 'DUREX SHOPEE',
        date: '04/12/26',
        host: 'AGNES',
        liveId: '41226_1215_SPDUR',
        msg: '[41226_1215_SPDUR] DUREX SHOPEE STUDIO 6 [MANUAL HELP] Triggered.',
        time: '14:41:24',
        timestamp: 1796370084171,
    },
    {
        id: '-MCR6',
        date: '04/12/26',
        host: 'AGNES',
        msg: 'STUDIO 6 [MANUAL HELP] Total Duration : 148 Secs.',
        time: '14:43:56',
        timestamp: 1796370236135,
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
        lsTime: '10:30 - 12:30',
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

test('enrichMcrLogs filters out SYSTEM/IDLE logs and keeps only live streaming logs', () => {
    const enriched = enrichMcrLogs(sampleMcrLogs, sampleFidsSchedules, sampleStudioRegistry);
    const liveOnly = enriched.filter(isLiveStreamingMcrLog);
    assert.equal(enriched.length, 8);
    assert.equal(liveOnly.length, 6);
    assert.ok(!liveOnly.some((x) => x.id === '-SYS1' || x.id === '-SYS2'));

    const mcr3 = liveOnly.find((x) => x.id === '-MCR3');
    assert.equal(mcr3.brand, 'VEET SHOPEE');
    assert.equal(mcr3.studio, 'Studio 1 JKT');
    assert.equal(mcr3.scheduleTime, '12:00 - 15:00');
    assert.equal(mcr3.durationSec, 56);
});

test('syncOrcaAndMcrData produces 1 unified live streaming table with 7-key sync', () => {
    const res = syncOrcaAndMcrData(
        sampleOrcaLogs,
        sampleMcrLogs,
        sampleFidsSchedules,
        sampleStudioRegistry,
        { allowFlexibleTime: true }
    );

    // 2 ORCA sessions (both matched with MCR) + 1 grouped MCR-only live session (DUREX SHOPEE) = 3 rows
    assert.equal(res.unifiedLiveSessions.length, 3);
    assert.equal(res.stats.excludedNonLiveMcrCount, 2);
    assert.equal(res.stats.matchedSessionCount, 2);
    assert.equal(res.stats.mcrOnlySessionCount, 1);

    const veet = res.unifiedLiveSessions.find((s) => s.brand === 'VEET SHOPEE');
    assert.equal(veet.syncMatchType, 'exact_7key');
    assert.equal(veet.hasAiData, true);
    assert.equal(veet.mcrLogCount, 3);
    assert.equal(veet.mcrManualHelpCount, 1);
    assert.equal(veet.mcrManualHelpSeconds, 56);
    assert.equal(veet.totalDurationSec, 3600);

    const durex = res.unifiedLiveSessions.find((s) => s.brand === 'DUREX SHOPEE');
    assert.equal(durex.syncMatchType, 'mcr_only');
    assert.equal(durex.hasAiData, false);
    assert.equal(durex.totalDurationSec, null);
    assert.equal(durex.mcrLogCount, 2);
    assert.equal(durex.mcrManualHelpSeconds, 148);
});

test('Code.gs (orca-mcr-v2) writes 1 sheet LIVE_STREAMING_SYNC with zero duplicates and MCR->ORCA upgrade', () => {
    const codePath = path.join(__dirname, '../google-apps-script/Code.gs');
    const code = fs.readFileSync(codePath, 'utf8');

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
            deleteColumn(colNum) {
                for (let r = 0; r < data.length; r++) {
                    if (Array.isArray(data[r]) && data[r].length >= colNum) {
                        data[r].splice(colNum - 1, 1);
                    }
                }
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
        getId: () => 'sheet_live_123',
        getName: () => 'ORCA_MCR_LIVE_SYNC',
        getUrl: () => 'https://docs.google.com/spreadsheets/d/sheet_live_123',
        getSheets: () => Array.from(sheets.values()),
        getSheetByName: (n) => sheets.get(n) || null,
        insertSheet: (n) => {
            const s = makeSheet(n);
            sheets.set(n, s);
            return s;
        },
    };

    const ctx = {
        SpreadsheetApp: { getActiveSpreadsheet: () => mockSpreadsheet, flush() {} },
        PropertiesService: { getScriptProperties: () => ({ getProperty: () => null }) },
        LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
        ContentService: {
            MimeType: { JSON: 'application/json' },
            createTextOutput: (txt) => ({ setMimeType: () => txt }),
        },
        Utilities: { formatDate: () => '2026-12-04 23:50:00' },
        console,
    };

    vm.runInNewContext(code, ctx);

    // 1. Ping confirms orca-mcr-v2 & single sheet LIVE_STREAMING_SYNC
    const pingRes = JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify({ action: 'ping' }) } }));
    assert.equal(pingRes.success, true);
    assert.equal(pingRes.version, 'orca-mcr-v2');
    assert.equal(pingRes.sheetName, 'LIVE_STREAMING_SYNC');

    // 2. Initial sync of all 3 unified live sessions
    const synced = syncOrcaAndMcrData(sampleOrcaLogs, sampleMcrLogs, sampleFidsSchedules, sampleStudioRegistry);
    const res1 = JSON.parse(ctx.doPost({
        postData: { contents: JSON.stringify({ action: 'sync_live_streaming', items: synced.unifiedLiveSessions }) },
    }));
    assert.equal(res1.success, true);
    assert.equal(res1.inserted, 3);
    assert.equal(sheets.size, 1); // ONLY 1 sheet created!
    assert.equal(sheets.get('LIVE_STREAMING_SYNC')._data.length, 4); // 1 header + 3 rows
    const headerRow = sheets.get('LIVE_STREAMING_SYNC')._data[0];
    assert.equal(headerRow.length, 32);
    assert.ok(!headerRow.includes('Status Sync (7-Key)'));
    assert.ok(!headerRow.includes('Sync Key'));
    assert.equal(headerRow[8], 'Live ID (MCR)');
    assert.equal(headerRow[31], 'Synced At');

    // 3. Re-sync identical dataset -> 0 inserts, 3 updates, 0 duplicates
    const res2 = JSON.parse(ctx.doPost({
        postData: { contents: JSON.stringify({ action: 'sync_live_streaming', items: synced.unifiedLiveSessions }) },
    }));
    assert.equal(res2.inserted, 0);
    assert.equal(res2.updated, 3);
    assert.equal(sheets.get('LIVE_STREAMING_SYNC')._data.length, 4);

    // 4. Upgrade DUREX SHOPEE from mcr_only -> ORCA+MCR on same 7-key -> upgrades in-place, 0 duplicates!
    const durexMcr = synced.unifiedLiveSessions.find((s) => s.brand === 'DUREX SHOPEE');
    const durexUpgraded = {
        ...durexMcr,
        id: 'orca:orca_sess_durex',
        syncKey: 'orca:orca_sess_durex',
        hasAiData: true,
        syncMatchType: 'exact_7key',
        totalDurationSec: 5400,
        facingCameraSec: 4800,
        speakingSec: 4200,
    };
    const resUpgrade = JSON.parse(ctx.doPost({
        postData: { contents: JSON.stringify({ action: 'sync_live_streaming', items: [durexUpgraded] }) },
    }));
    assert.equal(resUpgrade.inserted, 0);
    assert.equal(resUpgrade.upgraded, 1);
    assert.equal(sheets.get('LIVE_STREAMING_SYNC')._data.length, 4);

    // 5. Formula injection protection & manual duplicate cleanup
    const liveData = sheets.get('LIVE_STREAMING_SYNC')._data;
    liveData.push([...liveData[1]]); // inject duplicate row
    assert.equal(liveData.length, 5);
    const dedupeRes = JSON.parse(ctx.doPost({
        postData: { contents: JSON.stringify({ action: 'deduplicate_sheets' }) },
    }));
    assert.equal(dedupeRes.duplicatesRemoved, 1);
    assert.equal(liveData.length, 4);

    const injRes = JSON.parse(ctx.doPost({
        postData: {
            contents: JSON.stringify({
                action: 'sync_live_streaming',
                items: [
                    {
                        syncKey: 'orca:inj_1',
                        date: '2026-12-04',
                        scheduleTime: '08:00 - 10:00',
                        location: 'Jakarta',
                        studio: 'Studio 9 JKT',
                        brand: '=HYPERLINK("http://evil")',
                        platform: 'Shopee',
                        host: '+1+1',
                        mcrActivitiesSummary: '@SUM(A1)',
                        hasAiData: true,
                        totalDurationSec: 100,
                    },
                ],
            }),
        },
    }));
    assert.equal(injRes.inserted, 1);
    const lastRow = liveData.at(-1);
    assert.equal(lastRow[5], "'=HYPERLINK(\"http://evil\")");
    assert.equal(lastRow[7], "'+1+1");
    assert.equal(lastRow[30], "'@SUM(A1)");

    // 6. Auto-migration of legacy 34-column sheet removes Status Sync (7-Key) & Sync Key cleanly
    const legacySheet = sheets.get('LIVE_STREAMING_SYNC');
    const legacyHeader = [...legacySheet._data[0]];
    legacyHeader.splice(8, 0, 'Status Sync (7-Key)');
    legacyHeader.push('Sync Key');
    const legacyDataRow = [...legacySheet._data[1]];
    legacyDataRow.splice(8, 0, 'exact_7key');
    legacyDataRow.push('orca:legacy_1');
    legacySheet._data.splice(0, legacySheet._data.length, legacyHeader, legacyDataRow);
    assert.equal(legacySheet._data[0].length, 34);

    const migrateRes = JSON.parse(ctx.doPost({
        postData: { contents: JSON.stringify({ action: 'deduplicate_sheets' }) },
    }));
    assert.equal(migrateRes.success, true);
    assert.equal(legacySheet._data[0].length, 32);
    assert.ok(!legacySheet._data[0].includes('Status Sync (7-Key)'));
    assert.ok(!legacySheet._data[0].includes('Sync Key'));
    assert.equal(legacySheet._data[1].length, 32);
    assert.equal(legacySheet._data[1][5], liveData[1][5]); // Brand preserved aligned
});

test('Bandung log formats parse accurately and isolate context from Jakarta Studio N', () => {
    const dualRegistry = [
        { id: 'STUDIO 7', fidsId: 'STD-7', group: 'ORCA', name: '7', branch: 'Jakarta', location: 'Jakarta' },
        { id: 'Studio 7', fidsId: 'STD-7', group: 'ORCA', name: '7', branch: 'Bandung', location: 'Bandung' },
    ];
    const dualFids = [
        { date: '2026-12-07', group: 'ORBIZ', brand: 'BRAND JKT', platform: 'Shopee', host: 'HOST_JKT', time: '15:00', duration: 120, studio: 'STD-7', location: 'Jakarta' },
        { date: '2026-12-07', group: 'ORCA', brand: 'UFS', platform: 'TIKTOK', host: 'MAURA', time: '15:00', duration: 120, studio: 'STD-7', location: 'Bandung' },
    ];
    const dualLogs = [
        { id: '-J1', branch: 'Jakarta', location: 'Jakarta', brand: 'BRAND JKT', date: '07/12/26', host: 'HOST_JKT', liveId: '71226_1517_SPJKT', msg: '[71226_1517_SPJKT] BRAND JKT STUDIO 7 [MANUAL HELP] Triggered.', time: '15:01:00', timestamp: 1796630460000 },
        { id: '-B1', branch: 'Bandung', location: 'Bandung', date: '07/12/26', host: 'MAURA', msg: 'Studio 7 - Acknowledged', time: '15:01:13', timestamp: 1796630473000 },
        { id: '-B2', branch: 'Bandung', location: 'Bandung', brand: 'UFS', date: '07/12/26', host: 'MAURA', liveId: '71226_1517_TTUFS', msg: '[71226_1517_TTUFS] UFS Studio 7 [MIC SILENCE] Restored. Total Silence: 19 Secs.', time: '15:01:14', timestamp: 1796630474000 },
        { id: '-B3', branch: 'Bandung', location: 'Bandung', date: '07/12/26', host: 'MAURA', msg: 'Studio 7 - Fixed (Dur: 01:25)', time: '15:02:38', timestamp: 1796630558000 },
    ];
    const dualOrca = [
        { id: 'orca_bdg_7', branch: 'Bandung', organization: 'ORCA', dateDay: '2026-12-07', lsTime: '15:00 - 17:00', studio_id: 'Studio 7 BDG', brand: 'UFS', platform: 'Tiktok', host_name: 'MAURA', total_duration_seconds: 7200, facing_camera_seconds: 6000, speaking_seconds: 5000 },
        { id: 'orca_jkt_7', branch: 'Jakarta', organization: 'ORCA', dateDay: '2026-12-07', lsTime: '15:00 - 17:00', studio_id: 'Studio 7 JKT', brand: 'BRAND JKT', platform: 'Shopee', host_name: 'HOST_JKT', total_duration_seconds: 7200, facing_camera_seconds: 6100, speaking_seconds: 5100 },
    ];

    const res = syncOrcaAndMcrData(dualOrca, dualLogs, dualFids, dualRegistry, { allowFlexibleTime: true });
    assert.equal(res.unifiedLiveSessions.length, 2);

    const bdg = res.unifiedLiveSessions.find(s => s.location === 'Bandung');
    assert.equal(bdg.syncMatchType, 'exact_7key');
    assert.equal(bdg.brand, 'UFS');
    assert.equal(bdg.mcrLogCount, 3);
    assert.equal(bdg.mcrAcknowledgeCount, 1);
    assert.equal(bdg.mcrMicSilenceCount, 1);
    assert.equal(bdg.mcrMicSilenceSeconds, 19);
    assert.equal(bdg.mcrManualHelpCount, 1);
    assert.equal(bdg.mcrManualHelpSeconds, 85);

    const jkt = res.unifiedLiveSessions.find(s => s.location === 'Jakarta');
    assert.equal(jkt.syncMatchType, 'exact_7key');
    assert.equal(jkt.brand, 'BRAND JKT');
    assert.equal(jkt.mcrLogCount, 1);
});

test('Mirror platform subset matches ORCA Shopee,Tiktok while strictly rejecting Shopee vs Tiktok mismatch', () => {
    const reg = [
        { id: 'Studio 12', fidsId: 'STD-12', group: 'ORCA', name: '12', branch: 'Bandung', location: 'Bandung' },
        { id: 'Studio 21', fidsId: 'STD-21', group: 'ORCA', name: '21', branch: 'Bandung', location: 'Bandung' },
    ];
    const logs = [
        // Mirror subset: MCR liveId has TT (Tiktok) while ORCA is Shopee, Tiktok -> MUST match (mirror_platform)
        { id: '-M1', branch: 'Bandung', location: 'Bandung', brand: 'ASTRA OTOSHOP', date: '07/12/26', host: 'JO', liveId: '71226_2123_TTAST', msg: '[71226_2123_TTAST] ASTRA OTOSHOP Studio 12 [MIC SILENCE] Restored. Total Silence: 18 Secs.', time: '21:15:00', timestamp: 1796652900000 },
        // Conflicting single platform: MCR is Shopee while ORCA is Tiktok -> MUST NOT match!
        { id: '-M2', branch: 'Bandung', location: 'Bandung', brand: 'KISPRAY', date: '07/12/26', host: 'BILA', liveId: '71226_2123_SPKIS', msg: '[71226_2123_SPKIS] KISPRAY Studio 21 [MIC SILENCE] Restored. Total Silence: 15 Secs.', time: '21:20:00', timestamp: 1796653200000 },
    ];
    const orca = [
        { id: 'orca_mirror_1', branch: 'Bandung', organization: 'ORCA', dateDay: '2026-12-07', lsTime: '21:00 - 23:00', studio_id: 'Studio 12 BDG', brand: 'ASTRA OTOSHOP', platform: 'Shopee, Tiktok', host_name: 'JO', total_duration_seconds: 7200, facing_camera_seconds: 6000, speaking_seconds: 5000 },
        { id: 'orca_single_1', branch: 'Bandung', organization: 'ORCA', dateDay: '2026-12-07', lsTime: '21:00 - 23:00', studio_id: 'Studio 21 BDG', brand: 'KISPRAY', platform: 'Tiktok', host_name: 'BILA', total_duration_seconds: 7200, facing_camera_seconds: 6000, speaking_seconds: 5000 },
    ];

    const res = syncOrcaAndMcrData(orca, logs, [], reg, { allowFlexibleTime: true });
    const astra = res.unifiedLiveSessions.find(s => s.brand === 'ASTRA OTOSHOP');
    assert.equal(astra.syncMatchType, 'mirror_platform');
    assert.equal(astra.mcrMicSilenceSeconds, 18);

    const kisprayOrca = res.unifiedLiveSessions.find(s => s.brand === 'KISPRAY' && s.hasAiData);
    assert.equal(kisprayOrca.syncMatchType, 'orca_only');
    const kisprayMcr = res.unifiedLiveSessions.find(s => s.brand === 'KISPRAY' && !s.hasAiData);
    assert.equal(kisprayMcr.syncMatchType, 'mcr_only');
});

test('Zero-incident orbiz_mcr_sessions records sync with ORCA cleanly without inflating incident counts', () => {
    const reg = [
        { id: 'Studio 12', fidsId: 'STD-12', group: 'ORCA', name: '12', branch: 'Bandung', location: 'Bandung' },
        { id: 'STUDIO 1', fidsId: 'STD-1', group: 'ORBIZ', name: '1', branch: 'Jakarta', location: 'Jakarta' },
    ];
    const orca = [
        // Smooth session with 0 MCR incidents in Bandung
        { id: 'orca_clean_bdg', branch: 'Bandung', organization: 'ORCA', dateDay: '2026-12-09', lsTime: '21:00 - 23:00', studio_id: 'Studio 12 BDG', brand: 'ASTRA OTOSHOP', platform: 'Shopee, Tiktok', host_name: 'JO', total_duration_seconds: 7200, facing_camera_seconds: 6500, speaking_seconds: 5500 },
        // Session in Jakarta with BOTH a session record AND 1 real Mic Silence incident
        { id: 'orca_inc_jkt', branch: 'Jakarta', organization: 'ORBIZ', dateDay: '2026-12-09', lsTime: '19:00 - 21:00', studio_id: 'Studio 1 JKT', brand: 'VEET SHOPEE', platform: 'Shopee', host_name: 'NOVA', total_duration_seconds: 7200, facing_camera_seconds: 6200, speaking_seconds: 5100 },
    ];
    const incidentLogs = [
        { id: '-J1', branch: 'Jakarta', location: 'Jakarta', brand: 'VEET SHOPEE', date: '09/12/26', host: 'NOVA', liveId: '91226_1921_SPVEE', msg: '[91226_1921_SPVEE] VEET SHOPEE STUDIO 1 [MIC SILENCE] Restored. Total Silence: 22 Secs.', time: '19:30:00', timestamp: 1796819400000 },
    ];
    const sessionRecords = [
        { id: 'sess:Bandung:2026-12-09:STD-12__2100-2300__ASTRA_OTOSHOP', source: 'mcr_session', activityType: 'SESSION_MONITORED', branch: 'Bandung', location: 'Bandung', group: 'ORCA', date: '2026-12-09', scheduleTime: '21:00 - 23:00', studio: 'Studio 12', studioFidsId: 'STD-12', brand: 'ASTRA OTOSHOP', platform: 'Shopee, Tiktok', host: 'JO', liveId: '91226_2123_STAST', timestamp: 1796824800000 },
        { id: 'sess:Jakarta:2026-12-09:STD-1__1900-2100__VEET_SHOPEE', source: 'mcr_session', activityType: 'SESSION_MONITORED', branch: 'Jakarta', location: 'Jakarta', group: 'ORBIZ', date: '2026-12-09', scheduleTime: '19:00 - 21:00', studio: 'STUDIO 1', studioFidsId: 'STD-1', brand: 'VEET SHOPEE', platform: 'Shopee', host: 'NOVA', liveId: '91226_1921_SPVEE', timestamp: 1796817600000 },
    ];

    const res = syncOrcaAndMcrData(orca, incidentLogs, [], reg, { allowFlexibleTime: true, sessionRecords });
    assert.equal(res.stats.matchedSessionCount, 2);
    assert.equal(res.stats.monitoredSessionCount, 2);
    assert.equal(res.stats.orcaOnlyCount, 0);
    assert.equal(res.stats.mcrOnlySessionCount, 0);

    const bdg = res.unifiedLiveSessions.find(s => s.brand === 'ASTRA OTOSHOP');
    assert.equal(bdg.syncMatchType, 'exact_7key');
    assert.equal(bdg.hasMcrData, true);
    assert.equal(bdg.mcrSessionMonitored, true);
    assert.equal(bdg.mcrLogCount, 0);
    assert.equal(bdg.mcrManualHelpCount, 0);
    assert.equal(bdg.mcrMicSilenceCount, 0);
    assert.equal(bdg.mcrBackupCount, 0);
    assert.equal(bdg.mcrLiveIds, '91226_2123_STAST');
    assert.equal(bdg.mcrActivitiesSummary, 'Sesi Normal (Tanpa Insiden MCR)');

    const jkt = res.unifiedLiveSessions.find(s => s.brand === 'VEET SHOPEE');
    assert.equal(jkt.syncMatchType, 'exact_7key');
    assert.equal(jkt.mcrSessionMonitored, true);
    assert.equal(jkt.mcrLogCount, 1); // ONLY real incident counted, not double-counted
    assert.equal(jkt.mcrMicSilenceCount, 1);
    assert.equal(jkt.mcrMicSilenceSeconds, 22);
    assert.ok(jkt.mcrActivitiesSummary.includes('MIC SILENCE (22s'));
    assert.ok(!jkt.mcrActivitiesSummary.includes('Sesi Normal'));
});

test('filterOrcaAndMcrUnifiedRows consolidates synced ORCA+MCR and no-log ORCA across Jakarta & Bandung while excluding orphan mcr_only', () => {
    const rows = [
        { id: 'orca:1', location: 'Jakarta', hasAiData: true, syncMatchType: 'exact_7key' },
        { id: 'orca:2', location: 'Bandung', hasAiData: true, syncMatchType: 'mirror_platform' },
        { id: 'orca:3', location: 'Bandung', hasAiData: true, syncMatchType: 'flexible_6key' },
        { id: 'orca:4', location: 'Jakarta', hasAiData: true, syncMatchType: 'orca_only' },
        { id: 'orca:5', location: 'Bandung', hasAiData: true, syncMatchType: 'orca_only' },
        { id: 'mcr:orphan1', location: 'Jakarta', hasAiData: false, syncMatchType: 'mcr_only' },
        { id: 'mcr:orphan2', location: 'Bandung', hasAiData: false, syncMatchType: 'mcr_only' },
    ];
    const kept = filterOrcaAndMcrUnifiedRows(rows);
    assert.equal(kept.length, 5);
    assert.deepEqual(kept.map(r => r.id), ['orca:1', 'orca:2', 'orca:3', 'orca:4', 'orca:5']);
    assert.ok(kept.every(r => r.syncMatchType !== 'mcr_only'));
});
