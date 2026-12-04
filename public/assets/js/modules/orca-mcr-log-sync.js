/**
 * ================================================
 *  ORCA + MCR 7-Key Unified Sync & Normalization Engine
 *  Joins ORCA AI Monitoring sessions with MCR operational logs
 *  using the 7-key identity:
 *    (Brand, Location, Studio, Host, Tanggal, Jam, Platform)
 *  Pure module with zero Firebase/network dependencies.
 * ================================================
 */

function normText(v) {
    return String(v ?? '')
        .trim()
        .replace(/\s+/g, ' ')
        .toLowerCase();
}

export function normalizeLocationKey(raw) {
    const val = normText(raw);
    if (!val || val === '-' || val === 'unknown') return '';
    if (val === 'jkt' || val.includes('jakarta')) return 'jakarta';
    if (val === 'bdg' || val.includes('bandung')) return 'bandung';
    return val;
}

export function formatLocationLabel(raw) {
    const key = normalizeLocationKey(raw);
    if (key === 'jakarta') return 'Jakarta';
    if (key === 'bandung') return 'Bandung';
    const trimmed = String(raw ?? '').trim();
    return trimmed && trimmed !== '-' ? trimmed : 'Jakarta';
}

export function normalizeStudioKey(raw) {
    const val = normText(raw);
    if (!val || val === '-' || val === 'unknown') return '';
    const m = val.match(/(?:studio|std)[\s\-_]*0*(\d+)/i) || val.match(/^0*(\d+)$/);
    if (m) return `studio ${parseInt(m[1], 10)}`;
    return val;
}

export function formatStudioLabel(raw, locationRaw = '') {
    const val = String(raw ?? '').trim();
    if (!val || val === '-') return '-';
    const m = val.match(/^(?:studio|std)[\s\-_]*0*(\d+)(?:\s+([a-z]{2,5}))?$/i) || val.match(/^0*(\d+)$/);
    if (m) {
        const num = parseInt(m[1], 10);
        const locKey = normalizeLocationKey(locationRaw);
        const suffix = m[2]
            ? m[2].toUpperCase()
            : locKey === 'bandung'
                ? 'BDG'
                : 'JKT';
        return `Studio ${num} ${suffix}`;
    }
    return val;
}

export function normalizeBrandKey(raw) {
    const val = normText(raw);
    if (!val || val === '-' || val === 'unknown' || val === 'idle_mode') return '';
    return val;
}

export function normalizeHostKey(raw) {
    let val = normText(raw).replace(/^host\s*:\s*/i, '').trim();
    if (!val || val === '-' || val === 'unknown') return '';
    return val;
}

export function normalizeDateYmd(raw, timestampFallback = null) {
    const text = String(raw ?? '').trim();
    if (text) {
        // YYYY-MM-DD or "YYYY-MM-DD Friday"
        const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;

        // DD/MM/YYYY or DD/MM/YY or DD-MM-YYYY
        const dmy = text.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/);
        if (dmy) {
            const dd = dmy[1].padStart(2, '0');
            const mm = dmy[2].padStart(2, '0');
            let yyyy = dmy[3];
            if (yyyy.length === 2) yyyy = `20${yyyy}`;
            return `${yyyy}-${mm}-${dd}`;
        }
    }

    if (timestampFallback) {
        const dt = new Date(timestampFallback);
        if (!Number.isNaN(dt.getTime())) {
            return new Intl.DateTimeFormat('en-CA', {
                timeZone: 'Asia/Jakarta',
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
            }).format(dt);
        }
    }

    return '';
}

export function normalizeScheduleTimeRange(raw) {
    const str = String(raw ?? '').trim();
    if (!str || str === '-') return '';

    const range = str.match(/^(\d{1,2})[:.](\d{2})(?::\d{2})?\s*[-–]\s*(\d{1,2})[:.](\d{2})(?::\d{2})?$/);
    if (range) {
        const sh = String(Math.min(23, Math.max(0, parseInt(range[1], 10)))).padStart(2, '0');
        const sm = String(Math.min(59, Math.max(0, parseInt(range[2], 10)))).padStart(2, '0');
        let eh = Math.min(24, Math.max(0, parseInt(range[3], 10)));
        let em = String(Math.min(59, Math.max(0, parseInt(range[4], 10)))).padStart(2, '0');
        if (eh === 23 && em === '59') {
            eh = 24;
            em = '00';
        }
        return `${sh}:${sm} - ${String(eh).padStart(2, '0')}:${em}`;
    }

    return '';
}

export function normalizePlatformKey(raw) {
    const val = normText(raw);
    if (!val || val === '-' || val === 'unknown') return '';
    const hasSp = val.includes('shopee');
    const hasTt = val.includes('tiktok');
    if ((hasSp && hasTt) || val.includes('mirror') || val.includes('multi')) {
        return 'shopee, tiktok';
    }
    if (hasSp) return 'shopee';
    if (hasTt) return 'tiktok';
    return val;
}

export function formatPlatformLabel(raw) {
    const key = normalizePlatformKey(raw);
    if (key === 'shopee, tiktok') return 'Shopee, Tiktok';
    if (key === 'shopee') return 'Shopee';
    if (key === 'tiktok') return 'Tiktok';
    const trimmed = String(raw ?? '').trim();
    return trimmed && trimmed !== '-' ? trimmed : '-';
}

function inferPlatformFromBrandOrLiveId(brand, liveId) {
    const b = String(brand ?? '').toUpperCase();
    const lid = String(liveId ?? '').toUpperCase();
    const hasSp = b.includes('SHOPEE') || /_SP[A-Z0-9]*$/.test(lid);
    const hasTt = b.includes('TIKTOK') || /_TT[A-Z0-9]*$/.test(lid);
    const isSt = /_ST[A-Z0-9]*$/.test(lid);
    if (isSt || (hasSp && hasTt)) return 'Shopee, Tiktok';
    if (hasSp) return 'Shopee';
    if (hasTt) return 'Tiktok';
    return '-';
}

function parseTimeRangeFromLiveId(liveId) {
    const match = String(liveId ?? '').match(/^\d+_(\d{2})(\d{2})_/);
    if (!match) return '';
    const sh = parseInt(match[1], 10);
    let eh = parseInt(match[2], 10);
    if (sh > 23 || eh > 24) return '';
    if (eh === 0 && sh > 0) eh = 24;
    return `${String(sh).padStart(2, '0')}:00 - ${String(eh).padStart(2, '0')}:00`;
}

function timeToMinutes(raw) {
    const m = String(raw ?? '').match(/(\d{1,2})[:.](\d{2})/);
    if (!m) return null;
    return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
}

function computeEndTimeFromStartAndDuration(startTime, durationMin) {
    const startMin = timeToMinutes(startTime);
    if (startMin === null) return '';
    const dur = Number.isFinite(Number(durationMin)) && Number(durationMin) > 0
        ? Math.round(Number(durationMin))
        : 60;
    const endTotal = Math.min(24 * 60, startMin + dur);
    const eh = Math.floor(endTotal / 60);
    const em = endTotal % 60;
    return `${String(eh).padStart(2, '0')}:${String(em).padStart(2, '0')}`;
}

/**
 * Parse MCR log message to extract activity type, duration (seconds), and studio token.
 */
export function parseMcrLogActivity(msg) {
    const rawMsg = String(msg ?? '');
    const msgUp = rawMsg.toUpperCase();

    let activityType = 'OTHER';
    let durationSec = 0;

    if (msgUp.includes('[MIC SILENCE]')) {
        activityType = 'MIC SILENCE';
        const m = msgUp.match(/SILENCE:\s*(\d+)/);
        if (m) durationSec = parseInt(m[1], 10);
    } else if (msgUp.includes('[MANUAL HELP]') && msgUp.includes('DURATION')) {
        activityType = 'MANUAL HELP';
        const m = msgUp.match(/DURATION\s*:\s*(\d+)/);
        if (m) durationSec = parseInt(m[1], 10);
    } else if (msgUp.includes('[MANUAL HELP]') && msgUp.includes('TRIGGERED')) {
        activityType = 'MANUAL HELP TRIGGER';
    } else if (msgUp.includes('[ACKNOWLEDGED]')) {
        activityType = 'ACKNOWLEDGE';
    } else if (msgUp.includes('[BACKUP]') && msgUp.includes('FINISHED')) {
        activityType = 'IZIN BACKUP';
        const m = msgUp.match(/DUR:\s*(\d{1,2}):(\d{2})/);
        if (m) durationSec = parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
    } else if (msgUp.includes('[BACKUP]') && msgUp.includes('STARTED')) {
        activityType = 'IZIN BACKUP START';
    } else if (msgUp.includes('[DIRECT MESSAGE]')) {
        activityType = 'PESAN OPERATOR';
    } else if (msgUp.includes('[SYSTEM') || msgUp.trim() === 'SYSTEM') {
        activityType = 'SYSTEM';
    }

    const studioMatch = rawMsg.match(/\b(STUDIO\s*\d+|STD[\s\-_]*\d+)\b/i);
    const studioToken = studioMatch ? studioMatch[1].toUpperCase().replace(/\s+/g, ' ') : '';

    const liveIdMatch = rawMsg.match(/^\[([0-9]+_[0-9]+_[A-Z0-9]+)\]/i);
    const liveIdFromMsg = liveIdMatch ? liveIdMatch[1] : '';

    return {
        activityType,
        durationSec,
        studioToken,
        liveIdFromMsg,
    };
}

/**
 * Enrich raw MCR `orbiz_help_logs` entries with studio registry, context inheritance
 * (for ACKNOWLEDGED / Duration follow-up events), and `fids_data` schedule context.
 */
export function enrichMcrLogs(rawLogs = [], fidsSchedules = [], studioRegistry = []) {
    const sorted = [...(Array.isArray(rawLogs) ? rawLogs : [])]
        .filter((l) => l && typeof l === 'object')
        .sort((a, b) => (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0));

    const regByKey = new Map();
    for (const reg of Array.isArray(studioRegistry) ? studioRegistry : []) {
        const sKey = normalizeStudioKey(reg?.id || reg?.fidsId || reg?.name);
        if (sKey) regByKey.set(sKey, reg);
    }

    const lastContextByStudioDate = new Map();
    const enriched = [];

    for (const log of sorted) {
        const parsed = parseMcrLogActivity(log.msg);
        const dateYmd = normalizeDateYmd(log.date, log.timestamp);
        const studioKey = normalizeStudioKey(log.studio || parsed.studioToken);
        const reg = studioKey ? regByKey.get(studioKey) : null;
        const ctxKey = `${dateYmd}|${studioKey}`;
        const prevCtx = studioKey ? lastContextByStudioDate.get(ctxKey) : null;

        let brand = String(log.brand ?? '').trim();
        if ((!brand || brand === '-' || brand.toUpperCase() === 'IDLE_MODE') && prevCtx?.brand) {
            brand = prevCtx.brand;
        }
        if (brand.toUpperCase() === 'IDLE_MODE') brand = '';

        let liveId = String(log.liveId ?? parsed.liveIdFromMsg ?? '').trim();
        if ((!liveId || liveId === '-') && prevCtx?.liveId) {
            liveId = prevCtx.liveId;
        }
        if (liveId === '-') liveId = '';

        let host = String(log.host ?? '').trim();
        if (host === '-' || host.toLowerCase().includes('administrator cleared')) {
            host = '';
        }

        // Match against fids_data schedule for exact Jam, Platform, Location, Group, Host fallback
        const logMinutes = timeToMinutes(log.time);
        const fidsMatch = findMatchingFidsSchedule(fidsSchedules, {
            dateYmd,
            studioKey,
            brand,
            logMinutes,
        });

        const location = formatLocationLabel(fidsMatch?.location || log.location || 'Jakarta');
        const organization = fidsMatch?.group || reg?.group || 'ORBIZ';

        let scheduleTime = '';
        if (fidsMatch?.time) {
            const start = normalizeScheduleTimeRange(`${fidsMatch.time} - ${computeEndTimeFromStartAndDuration(fidsMatch.time, fidsMatch.duration)}`);
            scheduleTime = start;
        }
        if (!scheduleTime && liveId) {
            scheduleTime = parseTimeRangeFromLiveId(liveId);
        }
        if (!scheduleTime && prevCtx?.scheduleTime) {
            scheduleTime = prevCtx.scheduleTime;
        }

        if (!brand && fidsMatch?.brand) brand = fidsMatch.brand;
        if (!host && fidsMatch?.host) host = fidsMatch.host;

        const platform = formatPlatformLabel(
            fidsMatch?.platform || inferPlatformFromBrandOrLiveId(brand, liveId)
        );
        const studioLabel = studioKey
            ? formatStudioLabel(reg?.fidsId || parsed.studioToken || studioKey, location)
            : '-';

        if (studioKey && (brand || liveId || scheduleTime)) {
            lastContextByStudioDate.set(ctxKey, {
                brand: brand || prevCtx?.brand || '',
                liveId: liveId || prevCtx?.liveId || '',
                scheduleTime: scheduleTime || prevCtx?.scheduleTime || '',
            });
        }

        enriched.push({
            id: String(log.id || `${dateYmd}_${log.time || ''}_${enriched.length}`),
            sourceType: 'mcr',
            date: dateYmd,
            rawDate: String(log.date || ''),
            eventTime: String(log.time || '-'),
            scheduleTime: scheduleTime || '-',
            location,
            organization,
            studio: studioLabel,
            studioKey,
            brand: brand || '-',
            platform,
            host: host || '-',
            liveId: liveId || '-',
            activityType: parsed.activityType,
            durationSec: parsed.durationSec,
            msg: String(log.msg || ''),
            timestamp: Number(log.timestamp) || 0,
        });
    }

    return enriched;
}

function findMatchingFidsSchedule(schedules, { dateYmd, studioKey, brand, logMinutes }) {
    if (!Array.isArray(schedules) || schedules.length === 0 || !dateYmd || !studioKey) {
        return null;
    }

    const candidates = schedules.filter((s) => {
        if (!s || typeof s !== 'object') return false;
        return normalizeDateYmd(s.date) === dateYmd && normalizeStudioKey(s.studio) === studioKey;
    });

    if (candidates.length === 0) return null;

    // 1. Active time window + optional brand match
    if (logMinutes !== null) {
        const inWindow = candidates.filter((s) => {
            const start = timeToMinutes(s.time);
            if (start === null) return false;
            const dur = Number.isFinite(Number(s.duration)) && Number(s.duration) > 0 ? Number(s.duration) : 60;
            return logMinutes >= start && logMinutes < start + dur;
        });
        if (inWindow.length > 0) {
            const brandKey = normalizeBrandKey(brand);
            if (brandKey) {
                const exactBrand = inWindow.find((s) => normalizeBrandKey(s.brand) === brandKey);
                if (exactBrand) return exactBrand;
            }
            return inWindow[0];
        }
    }

    // 2. Fallback: same date + studio + brand
    const brandKey = normalizeBrandKey(brand);
    if (brandKey) {
        const byBrand = candidates.find((s) => normalizeBrandKey(s.brand) === brandKey);
        if (byBrand) return byBrand;
    }

    return null;
}

/**
 * Build canonical 7-key and 6-key (without Jam) strings for matching ORCA & MCR.
 * 7 Keys: (Brand, Location, Studio, Host, Tanggal, Jam, Platform)
 */
export function buildSevenKeyTuple(record) {
    const brand = normalizeBrandKey(record.brand);
    const location = normalizeLocationKey(record.location || record.branch);
    const studio = normalizeStudioKey(record.studio || record.studio_id);
    const host = normalizeHostKey(record.host || record.host_name);
    const date = normalizeDateYmd(record.date || record.dateDay, record.timestamp);
    const time = normalizeScheduleTimeRange(record.scheduleTime || record.lsTime);
    const platform = normalizePlatformKey(record.platform);

    const hasCore = Boolean(brand && location && studio && host && date);
    return {
        brand,
        location,
        studio,
        host,
        date,
        time,
        platform,
        hasSevenKeys: Boolean(hasCore && time && platform),
        hasSixKeys: Boolean(hasCore && platform),
        sevenKey: hasCore && time && platform
            ? `${brand}|${location}|${studio}|${host}|${date}|${time}|${platform}`
            : '',
        sixKey: hasCore && platform
            ? `${brand}|${location}|${studio}|${host}|${date}|${platform}`
            : '',
        fiveKeyNoHost: brand && location && studio && date && time
            ? `${brand}|${location}|${studio}|${date}|${time}`
            : '',
    };
}

/**
 * Normalizes a Firestore ORCA session document into a rich unified record.
 */
export function normalizeOrcaSessionRecord(log) {
    const date = normalizeDateYmd(log?.dateDay || log?.date, log?.timestamp);
    const location = formatLocationLabel(log?.branch || log?.location || 'Jakarta');
    const studio = formatStudioLabel(log?.studio_id || log?.studio || '-', location);
    const scheduleTime = normalizeScheduleTimeRange(log?.lsTime) || String(log?.lsTime || '-').trim();
    const platform = formatPlatformLabel(log?.platform);

    const totalDurationSec = Math.max(0, Math.round(Number(log?.total_duration_seconds) || 0));
    const faceDetectedSec = Math.max(0, Math.round(Number(log?.face_detected_seconds) || 0));
    const facingCameraSec = Math.max(0, Math.round(Number(log?.facing_camera_seconds) || 0));
    const headDownSec = Math.max(0, Math.round(Number(log?.head_down_seconds) || 0));
    const notFacingSec = Math.max(0, Math.round(Number(log?.not_facing_seconds) || 0));
    const offFrameSec = Math.max(0, Math.round(Number(log?.off_frame_seconds) || 0));
    const speakingSec = Math.max(0, Math.round(Number(log?.speaking_seconds) || 0));

    return {
        id: String(log?.id || ''),
        sourceType: 'orca',
        location,
        organization: String(log?.organization || 'ORCA').trim(),
        date,
        scheduleTime: scheduleTime || '-',
        studio,
        brand: String(log?.brand || '-').trim(),
        platform,
        host: String(log?.host_name || log?.hostName || '-').trim(),
        programSchedule: String(log?.program_schedule || '-').trim(),
        timestamp: log?.timestamp || '',
        totalDurationSec,
        faceDetectedSec,
        faceDetectedPct: Math.round(Number(log?.face_detected_pct) || 0),
        facingCameraSec,
        facingCameraPct: Math.round(Number(log?.facing_camera_pct) || 0),
        headDownSec,
        headDownPct: Math.round(Number(log?.head_down_pct) || 0),
        notFacingSec,
        notFacingPct: Math.round(Number(log?.not_facing_pct) || 0),
        offFrameSec,
        offFramePct: Math.round(Number(log?.off_frame_pct) || 0),
        speakingSec,
        speakingPct: Math.round(Number(log?.speaking_pct) || 0),
    };
}

/**
 * Join ORCA AI Monitoring sessions and enriched MCR Logs using the 7-key identity:
 * (Brand, Location, Studio, Host, Tanggal, Jam, Platform).
 *
 * Returns:
 * - unifiedSessions: all ORCA sessions enriched with matched MCR log metrics
 * - mcrLogs: all MCR log rows annotated with matched ORCA session ID & sync status
 * - unmatchedMcrLogs: MCR logs that did not match any loaded ORCA session
 * - stats: summary counts
 */
export function syncOrcaAndMcrData(orcaRawLogs = [], mcrRawLogs = [], fidsSchedules = [], studioRegistry = [], options = {}) {
    const allowFlexibleTime = options.allowFlexibleTime !== false;

    const orcaSessions = (Array.isArray(orcaRawLogs) ? orcaRawLogs : [])
        .filter((l) => l && typeof l === 'object')
        .map(normalizeOrcaSessionRecord);

    const mcrEnriched = enrichMcrLogs(mcrRawLogs, fidsSchedules, studioRegistry);

    // Index ORCA sessions by 7-key and 6-key (without Jam)
    const orcaBySevenKey = new Map();
    const orcaBySixKey = new Map();
    const orcaMeta = new Map();

    for (const sess of orcaSessions) {
        const tuple = buildSevenKeyTuple(sess);
        orcaMeta.set(sess.id, tuple);
        if (tuple.sevenKey) {
            if (!orcaBySevenKey.has(tuple.sevenKey)) orcaBySevenKey.set(tuple.sevenKey, []);
            orcaBySevenKey.get(tuple.sevenKey).push(sess);
        }
        if (tuple.sixKey) {
            if (!orcaBySixKey.has(tuple.sixKey)) orcaBySixKey.set(tuple.sixKey, []);
            orcaBySixKey.get(tuple.sixKey).push(sess);
        }
    }

    // Track matched MCR logs per ORCA session
    const mcrMatchesByOrcaId = new Map();
    const annotatedMcrLogs = [];
    let matchedMcrCount = 0;

    for (const mLog of mcrEnriched) {
        const tuple = buildSevenKeyTuple(mLog);
        let matchedOrca = null;
        let matchType = 'unmatched';

        if (tuple.sevenKey && orcaBySevenKey.has(tuple.sevenKey)) {
            matchedOrca = orcaBySevenKey.get(tuple.sevenKey)[0];
            matchType = 'exact_7key';
        } else if (allowFlexibleTime && tuple.sixKey && orcaBySixKey.has(tuple.sixKey)) {
            const candidates = orcaBySixKey.get(tuple.sixKey);
            if (candidates.length === 1) {
                matchedOrca = candidates[0];
                matchType = 'flexible_6key';
            }
        }

        if (matchedOrca) {
            matchedMcrCount++;
            if (!mcrMatchesByOrcaId.has(matchedOrca.id)) {
                mcrMatchesByOrcaId.set(matchedOrca.id, []);
            }
            mcrMatchesByOrcaId.get(matchedOrca.id).push({ log: mLog, matchType });
        }

        annotatedMcrLogs.push({
            ...mLog,
            matchedOrcaId: matchedOrca ? matchedOrca.id : null,
            syncMatchType: matchType,
        });
    }

    // Build unified ORCA sessions enriched with aggregated MCR log metrics
    let matchedOrcaCount = 0;
    const unifiedSessions = orcaSessions.map((sess) => {
        const matches = mcrMatchesByOrcaId.get(sess.id) || [];
        if (matches.length > 0) matchedOrcaCount++;

        let manualHelpCount = 0;
        let manualHelpSeconds = 0;
        let micSilenceCount = 0;
        let micSilenceSeconds = 0;
        let backupCount = 0;
        let backupSeconds = 0;
        let acknowledgeCount = 0;
        let systemCount = 0;
        let hasExact = false;

        const summaries = [];
        const mcrLogIds = [];

        for (const { log, matchType } of matches) {
            mcrLogIds.push(log.id);
            if (matchType === 'exact_7key') hasExact = true;

            switch (log.activityType) {
                case 'MANUAL HELP':
                    manualHelpCount++;
                    manualHelpSeconds += log.durationSec || 0;
                    summaries.push(`MANUAL HELP (${log.durationSec}s @ ${log.eventTime})`);
                    break;
                case 'MANUAL HELP TRIGGER':
                    summaries.push(`MANUAL HELP TRIGGERED (@ ${log.eventTime})`);
                    break;
                case 'MIC SILENCE':
                    micSilenceCount++;
                    micSilenceSeconds += log.durationSec || 0;
                    summaries.push(`MIC SILENCE (${log.durationSec}s @ ${log.eventTime})`);
                    break;
                case 'IZIN BACKUP':
                    backupCount++;
                    backupSeconds += log.durationSec || 0;
                    summaries.push(`BACKUP (${log.durationSec}s @ ${log.eventTime})`);
                    break;
                case 'ACKNOWLEDGE':
                    acknowledgeCount++;
                    break;
                case 'SYSTEM':
                    systemCount++;
                    summaries.push(`SYSTEM (@ ${log.eventTime})`);
                    break;
                default:
                    summaries.push(`${log.activityType} (@ ${log.eventTime})`);
                    break;
            }
        }

        const syncMatchType = matches.length === 0
            ? 'orca_only'
            : (hasExact ? 'exact_7key' : 'flexible_6key');

        return {
            ...sess,
            syncMatchType,
            mcrLogCount: matches.length,
            mcrManualHelpCount: manualHelpCount,
            mcrManualHelpSeconds: manualHelpSeconds,
            mcrMicSilenceCount: micSilenceCount,
            mcrMicSilenceSeconds: micSilenceSeconds,
            mcrBackupCount: backupCount,
            mcrBackupSeconds: backupSeconds,
            mcrAcknowledgeCount: acknowledgeCount,
            mcrSystemCount: systemCount,
            mcrLiveIds: [...new Set(matches.map((m) => m.log.liveId).filter((v) => v && v !== '-'))].join(', ') || '-',
            mcrActivitiesSummary: summaries.join('; ') || '-',
            mcrLogIds,
        };
    });

    const unmatchedMcrLogs = annotatedMcrLogs.filter((l) => !l.matchedOrcaId);

    return {
        unifiedSessions,
        mcrLogs: annotatedMcrLogs,
        unmatchedMcrLogs,
        stats: {
            totalOrca: unifiedSessions.length,
            totalMcrLogs: annotatedMcrLogs.length,
            matchedOrcaCount,
            matchedMcrCount,
            orcaOnlyCount: unifiedSessions.length - matchedOrcaCount,
            mcrOnlyCount: unmatchedMcrLogs.length,
        },
    };
}
