import test from 'node:test';
import assert from 'node:assert/strict';

import {
    computeRollingWindowWib,
    isValidSheetsWebhookUrl,
    runDailySheetsSync,
} from '../api/_lib/daily-sheets-sync-core.mjs';
import { POST as schedulePostHandler } from '../api/daily-sheets-sync.mjs';

function makeResponse(status, payload) {
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
    return {
        ok: status >= 200 && status < 300,
        status,
        text: async () => text,
    };
}

test('computeRollingWindowWib calculates accurate Asia/Jakarta 3-day rolling window at 07:00 WIB', () => {
    // 2026-12-09 07:00:00 WIB == 2026-12-09 00:00:00 UTC
    const win = computeRollingWindowWib(new Date('2026-12-09T00:00:00.000Z'), 3);
    assert.equal(win.endDateYmd, '2026-12-09');
    assert.equal(win.startDateYmd, '2026-12-07');
    assert.equal(win.queryStartUtcIso, '2026-12-06T17:00:00.000Z');
    assert.equal(win.queryEndUtcIso, '2026-12-09T23:59:59.999Z');

    // Clamp lookback days safely to [1..31]
    assert.equal(computeRollingWindowWib(new Date('2026-12-09T00:00:00.000Z'), 0).lookbackDays, 1);
    assert.equal(computeRollingWindowWib(new Date('2026-12-09T00:00:00.000Z'), 999).lookbackDays, 31);
});

test('isValidSheetsWebhookUrl strictly allows only Google Apps Script /exec URLs', () => {
    assert.equal(isValidSheetsWebhookUrl('https://script.google.com/macros/s/AKfycbx123_abc-XYZ/exec'), true);
    assert.equal(isValidSheetsWebhookUrl('http://script.google.com/macros/s/AKfycbx123/exec'), false);
    assert.equal(isValidSheetsWebhookUrl('https://script.google.com/macros/s/AKfycbx123/dev'), false);
    assert.equal(isValidSheetsWebhookUrl('https://evil.example.com/macros/s/abc/exec'), false);
    assert.equal(isValidSheetsWebhookUrl(''), false);
});

test('runDailySheetsSync merges ORCA + Jakarta & Bandung MCR (including mirror & zero-incident sessions) and posts cleanly', async () => {
    const webhookUrl = 'https://script.google.com/macros/s/AKfycbxTestDailySync123/exec';
    const postedPayloads = [];

    const mockFetch = async (url, opts = {}) => {
        if (url.includes('firestore.googleapis.com')) {
            return makeResponse(200, [
                {
                    document: {
                        name: 'projects/ai-monitoring-orca-8cfb3/databases/(default)/documents/sessions/orca_jkt_1',
                        fields: {
                            branch: { stringValue: 'Jakarta' },
                            organization: { stringValue: 'ORCA' },
                            dateDay: { stringValue: '2026-12-08' },
                            lsTime: { stringValue: '19:00 - 21:00' },
                            studio_id: { stringValue: 'Studio 1 JKT' },
                            brand: { stringValue: 'VEET SHOPEE' },
                            platform: { stringValue: 'Shopee' },
                            host_name: { stringValue: 'NOVA' },
                            total_duration_seconds: { integerValue: '7200' },
                            facing_camera_seconds: { integerValue: '6000' },
                            speaking_seconds: { integerValue: '5000' },
                            timestamp: { stringValue: '2026-12-08T14:05:00.000Z' },
                        },
                    },
                },
                {
                    document: {
                        name: 'projects/ai-monitoring-orca-8cfb3/databases/(default)/documents/sessions/orca_bdg_mirror',
                        fields: {
                            branch: { stringValue: 'Bandung' },
                            organization: { stringValue: 'ORCA' },
                            dateDay: { stringValue: '2026-12-08' },
                            lsTime: { stringValue: '21:00 - 23:00' },
                            studio_id: { stringValue: 'Studio 12 BDG' },
                            brand: { stringValue: 'ASTRA OTOSHOP' },
                            platform: { stringValue: 'Shopee, Tiktok' },
                            host_name: { stringValue: 'JO' },
                            total_duration_seconds: { integerValue: '7200' },
                            facing_camera_seconds: { integerValue: '6100' },
                            speaking_seconds: { integerValue: '5200' },
                            timestamp: { stringValue: '2026-12-08T16:05:00.000Z' },
                        },
                    },
                },
                {
                    document: {
                        name: 'projects/ai-monitoring-orca-8cfb3/databases/(default)/documents/sessions/orca_bdg_clean',
                        fields: {
                            branch: { stringValue: 'Bandung' },
                            organization: { stringValue: 'ORCA' },
                            dateDay: { stringValue: '2026-12-08' },
                            lsTime: { stringValue: '15:00 - 17:00' },
                            studio_id: { stringValue: 'Studio 7 BDG' },
                            brand: { stringValue: 'INABA' },
                            platform: { stringValue: 'Tiktok' },
                            host_name: { stringValue: 'BELISA' },
                            total_duration_seconds: { integerValue: '7200' },
                            facing_camera_seconds: { integerValue: '6400' },
                            speaking_seconds: { integerValue: '5400' },
                            timestamp: { stringValue: '2026-12-08T10:05:00.000Z' },
                        },
                    },
                },
                {
                    // Older out-of-window session -> must be filtered out of the 3-day rolling window
                    document: {
                        name: 'projects/ai-monitoring-orca-8cfb3/databases/(default)/documents/sessions/orca_old',
                        fields: {
                            branch: { stringValue: 'Jakarta' },
                            organization: { stringValue: 'ORCA' },
                            dateDay: { stringValue: '2026-12-01' },
                            lsTime: { stringValue: '09:00 - 11:00' },
                            studio_id: { stringValue: 'Studio 1 JKT' },
                            brand: { stringValue: 'OLD BRAND' },
                            platform: { stringValue: 'Shopee' },
                            host_name: { stringValue: 'OLD' },
                            total_duration_seconds: { integerValue: '3600' },
                            timestamp: { stringValue: '2026-12-01T04:00:00.000Z' },
                        },
                    },
                },
            ]);
        }

        if (url.includes('orbiz-ls-dash-default-rtdb.firebaseio.com')) {
            if (url.includes('/orbiz_help_logs.json')) {
                return makeResponse(200, {
                    '-J1': {
                        date: '08/12/26',
                        time: '19:30:00',
                        host: 'NOVA',
                        brand: 'VEET SHOPEE',
                        liveId: '81226_1921_SPVEE',
                        msg: '[81226_1921_SPVEE] VEET SHOPEE STUDIO 1 [MIC SILENCE] Restored. Total Silence: 25 Secs.',
                        timestamp: 1796733000000,
                    },
                    '-JOrphan': {
                        date: '08/12/26',
                        time: '10:15:00',
                        host: 'ORPHAN_HOST',
                        brand: 'ORPHAN BRAND',
                        liveId: '81226_1012_SPORP',
                        msg: '[81226_1012_SPORP] ORPHAN BRAND STUDIO 2 [MANUAL HELP] Total Duration : 30 Secs.',
                        timestamp: 1796700000000,
                    },
                });
            }
            if (url.includes('/fids_data.json')) return makeResponse(200, JSON.stringify([]));
            if (url.includes('/studio_registry.json')) {
                return makeResponse(200, {
                    'STUDIO 1': { id: 'STUDIO 1', fidsId: 'STD-1', name: '1', group: 'ORBIZ' },
                    'STUDIO 2': { id: 'STUDIO 2', fidsId: 'STD-2', name: '2', group: 'ORBIZ' },
                });
            }
            if (url.includes('/orbiz_mcr_sessions.json')) return makeResponse(200, null);
        }

        if (url.includes('orbizls-bdg-system-default-rtdb')) {
            if (url.includes('/orbiz_help_logs.json')) {
                return makeResponse(200, {
                    '-B1': {
                        date: '08/12/26',
                        time: '21:15:00',
                        host: 'JO',
                        brand: 'ASTRA OTOSHOP',
                        liveId: '81226_2123_TTAST',
                        msg: '[81226_2123_TTAST] ASTRA OTOSHOP Studio 12 [MIC SILENCE] Restored. Total Silence: 14 Secs.',
                        timestamp: 1796739300000,
                    },
                });
            }
            if (url.includes('/fids_data.json')) return makeResponse(200, JSON.stringify([]));
            if (url.includes('/orbiz_help_system.json')) {
                return makeResponse(200, { 'Studio 7': { online: true }, 'Studio 12': { online: true } });
            }
            if (url.includes('/orbiz_mcr_sessions.json')) {
                return makeResponse(200, {
                    '2026-12-08': {
                        'STD-7__1500-1700__INABA': {
                            date: '2026-12-08',
                            scheduleTime: '15:00 - 17:00',
                            studio: 'Studio 7',
                            studioFidsId: 'STD-7',
                            brand: 'INABA',
                            platform: 'Tiktok',
                            host: 'BELISA',
                            liveId: '81226_1517_TTINA',
                            branch: 'Bandung',
                            location: 'Bandung',
                            group: 'ORCA',
                            status: 'MONITORED_OK',
                            source: 'mcr_session',
                            timestamp: 1796716800000,
                        },
                    },
                });
            }
        }

        if (url === webhookUrl) {
            const body = JSON.parse(opts.body);
            postedPayloads.push(body);
            return makeResponse(200, {
                success: true,
                inserted: body.items.length,
                updated: 0,
                upgraded: 0,
                skipped: 0,
                duplicatesRemoved: 0,
            });
        }

        throw new Error(`Unexpected URL in mockFetch: ${url}`);
    };

    const res = await runDailySheetsSync({
        webhookUrl,
        now: new Date('2026-12-09T00:00:00.000Z'),
        lookbackDays: 3,
        executionId: 'exec-test-1',
        fetchImpl: mockFetch,
        logger: { info() {}, warn() {}, error() {} },
    });

    assert.equal(res.branchErrors.length, 0);
    assert.equal(res.counts.targetRows, 3); // 1 JKT + 2 BDG (orphan mcr_only & old 12-01 excluded!)
    assert.equal(res.counts.jakartaRows, 1);
    assert.equal(res.counts.bandungRows, 2);
    assert.equal(res.counts.matchedRows, 3); // exact_7key + mirror_platform + zero-incident SESSION_MONITORED!
    assert.equal(res.sheetsResult.inserted, 3);
    assert.equal(postedPayloads.length, 1);
    assert.equal(postedPayloads[0].action, 'sync_live_streaming');
    assert.equal(postedPayloads[0].items.length, 3);

    const inaba = postedPayloads[0].items.find((x) => x.brand === 'INABA');
    assert.equal(inaba.mcrLogCount, 0);
    assert.equal(inaba.mcrActivitiesSummary, 'Sesi Normal (Tanpa Insiden MCR)');

    const astra = postedPayloads[0].items.find((x) => x.brand === 'ASTRA OTOSHOP');
    assert.equal(astra.syncMatchType, 'mirror_platform');
    assert.equal(astra.mcrMicSilenceSeconds, 14);
});

test('runDailySheetsSync remains resilient when one MCR branch fails and rejects invalid webhook', async () => {
    await assert.rejects(
        () => runDailySheetsSync({ webhookUrl: 'https://invalid.example.com/hook', logger: { info() {}, warn() {}, error() {} } }),
        /SHEETS_WEBHOOK_URL/
    );

    const webhookUrl = 'https://script.google.com/macros/s/AKfycbxFallback123/exec';
    const mockFetch = async (url) => {
        if (url.includes('firestore.googleapis.com')) {
            return makeResponse(200, [
                {
                    document: {
                        name: 'projects/ai-monitoring-orca-8cfb3/databases/(default)/documents/sessions/orca_1',
                        fields: {
                            branch: { stringValue: 'Bandung' },
                            organization: { stringValue: 'ORCA' },
                            dateDay: { stringValue: '2026-12-08' },
                            lsTime: { stringValue: '19:00 - 21:00' },
                            studio_id: { stringValue: 'Studio 7 BDG' },
                            brand: { stringValue: 'UFS' },
                            platform: { stringValue: 'Tiktok' },
                            host_name: { stringValue: 'MAURA' },
                            total_duration_seconds: { integerValue: '3600' },
                            timestamp: { stringValue: '2026-12-08T14:00:00.000Z' },
                        },
                    },
                },
            ]);
        }
        if (url.includes('orbiz-ls-dash-default-rtdb.firebaseio.com')) {
            throw new Error('ENOTFOUND orbiz-ls-dash-default-rtdb.firebaseio.com');
        }
        if (url.includes('orbizls-bdg-system-default-rtdb')) {
            return makeResponse(200, null);
        }
        if (url === webhookUrl) {
            return makeResponse(200, { success: true, inserted: 1, updated: 0, upgraded: 0, skipped: 0, duplicatesRemoved: 0 });
        }
        throw new Error(`Unexpected URL: ${url}`);
    };

    const res = await runDailySheetsSync({
        webhookUrl,
        now: new Date('2026-12-09T00:00:00.000Z'),
        fetchImpl: mockFetch,
        logger: { info() {}, warn() {}, error() {} },
    });

    assert.equal(res.branchErrors.length, 1);
    assert.equal(res.branchErrors[0].branch, 'Jakarta');
    assert.equal(res.counts.targetRows, 1);
    assert.equal(res.counts.orcaNoLogRows, 1);
    assert.equal(res.sheetsResult.inserted, 1);
});

test('api/daily-sheets-sync.mjs exports a valid Vercel handleSchedule POST handler', async () => {
    assert.equal(typeof schedulePostHandler, 'function');
    // Non-schedule HTTP request must be rejected cleanly by handleSchedule (4xx)
    const badRes = await schedulePostHandler(new Request('https://localhost/api/daily-sheets-sync', { method: 'POST' }));
    assert.ok(badRes.status >= 400 && badRes.status < 500);
});
