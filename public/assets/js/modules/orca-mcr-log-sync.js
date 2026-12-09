/**
 * ================================================
 *  ORCA + MCR 7-Key Unified Live Streaming Sync Engine
 *  Joins ORCA AI Monitoring sessions with live-streaming MCR
 *  operational logs into ONE unified table using the 7 keys:
 *    (Brand, Location, Studio, Host, Tanggal, Jam, Platform)
 *  Non-live-streaming MCR logs (SYSTEM, IDLE_MODE, etc.) are excluded.
 *  Pure module with zero Firebase/network dependencies.
 * ================================================
 */

const LIVE_MCR_ACTIVITY_TYPES = new Set([
    'MANUAL HELP',
    'MANUAL HELP TRIGGER',
    'MIC SILENCE',
    'ACKNOWLEDGE',
    'IZIN BACKUP',
    'IZIN BACKUP START',
    'PESAN OPERATOR',
    'SESSION_MONITORED',
]);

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
    if (!val || val === '-' || val === 'unknown' || val === 'idle_mode' || val === 'force idle' || val === 'no schedule') {
        return '';
    }
    return val;
}

export function normalizeHostKey(raw) {
    const val = normText(raw).replace(/^host\s*:\s*/i, '').trim();
    if (!val || val === '-' || val === 'unknown') return '';
    return val;
}

export function normalizeDateYmd(raw, timestampFallback = null) {
    const text = String(raw ?? '').trim();
    if (text) {
        const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;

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
    } else if (/\-\s*FIXED\b/.test(msgUp)) {
        // Bandung MCR format: "Studio 7 - Fixed (Dur: 01:25)"
        activityType = 'MANUAL HELP';
        const m = msgUp.match(/DUR:\s*(\d{1,2}):(\d{2})/);
        if (m) durationSec = parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
    } else if (msgUp.includes('[MANUAL HELP]') && msgUp.includes('TRIGGERED')) {
        activityType = 'MANUAL HELP TRIGGER';
    } else if (msgUp.includes('[ACKNOWLEDGED]') || /\-\s*ACKNOWLEDGED\b/.test(msgUp)) {
        // Supports Jakarta "[ACKNOWLEDGED]" & Bandung "Studio 7 - Acknowledged"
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
 * Returns true ONLY if an enriched MCR log belongs to an actual live streaming session
 * (excludes SYSTEM, SYSTEM FATAL, IDLE_MODE, and non-live administrative logs).
 */
export function isLiveStreamingMcrLog(enrichedLog) {
    if (!enrichedLog || typeof enrichedLog !== 'object') return false;
    if (!LIVE_MCR_ACTIVITY_TYPES.has(enrichedLog.activityType)) return false;
    if (!normalizeBrandKey(enrichedLog.brand)) return false;
    if (!normalizeStudioKey(enrichedLog.studio)) return false;
    if (!enrichedLog.date) return false;
    return true;
}

/**
 * Enrich raw MCR `orbiz_help_logs` entries with studio registry, context inheritance
 * (for ACKNOWLEDGED / Duration follow-up events), and `fids_data` schedule context.
 */
export function enrichMcrLogs(rawLogs = [], fidsSchedules = [], studioRegistry = []) {
    const sorted = [...(Array.isArray(rawLogs) ? rawLogs : [])]
        .filter((l) => l && typeof l === 'object')
        .sort((a, b) => (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0));

    const regByLocStudio = new Map();
    const regByStudioFallback = new Map();
    for (const reg of Array.isArray(studioRegistry) ? studioRegistry : []) {
        const sKey = normalizeStudioKey(reg?.id || reg?.fidsId || reg?.name);
        if (!sKey) continue;
        const rLoc = normalizeLocationKey(reg?.location || reg?.branch);
        if (rLoc) {
            regByLocStudio.set(`${rLoc}|${sKey}`, reg);
        }
        if (!regByStudioFallback.has(sKey)) {
            regByStudioFallback.set(sKey, reg);
        }
    }

    const lastContextByStudioDate = new Map();
    const enriched = [];

    for (const log of sorted) {
        const isSessionRecord = log.source === 'mcr_session' || log.activityType === 'SESSION_MONITORED';
        const parsed = isSessionRecord
            ? { activityType: 'SESSION_MONITORED', durationSec: 0, studioToken: '', liveIdFromMsg: '' }
            : parseMcrLogActivity(log.msg);
        const dateYmd = normalizeDateYmd(log.date, log.timestamp);
        const studioKey = normalizeStudioKey(log.studio || log.studioFidsId || parsed.studioToken);
        const logLocKey = normalizeLocationKey(log.location || log.branch);
        const reg = studioKey
            ? ((logLocKey && regByLocStudio.get(`${logLocKey}|${studioKey}`)) || regByStudioFallback.get(studioKey) || null)
            : null;
        const effectiveLocKey = logLocKey || normalizeLocationKey(reg?.location || reg?.branch) || 'jakarta';
        const ctxKey = `${effectiveLocKey}|${dateYmd}|${studioKey}`;
        const prevCtx = studioKey ? lastContextByStudioDate.get(ctxKey) : null;

        let brand = String(log.brand ?? '').trim();
        if (!normalizeBrandKey(brand) && prevCtx?.brand) {
            brand = prevCtx.brand;
        }
        if (!normalizeBrandKey(brand)) brand = '';

        let liveId = String(log.liveId ?? parsed.liveIdFromMsg ?? '').trim();
        if ((!liveId || liveId === '-') && prevCtx?.liveId) {
            liveId = prevCtx.liveId;
        }
        if (liveId === '-') liveId = '';

        let host = String(log.host ?? '').trim();
        if (host === '-' || host.toLowerCase().includes('administrator cleared')) {
            host = '';
        }

        const logMinutes = timeToMinutes(log.time);
        const fidsMatch = findMatchingFidsSchedule(fidsSchedules, {
            dateYmd,
            studioKey,
            locationKey: logLocKey || '',
            brand,
            logMinutes,
        });

        const location = formatLocationLabel(log.location || log.branch || fidsMatch?.location || 'Jakarta');
        const organization = log.group || fidsMatch?.group || reg?.group || (effectiveLocKey === 'bandung' ? 'ORCA' : 'ORBIZ');

        let scheduleTime = normalizeScheduleTimeRange(log.scheduleTime);
        if (!scheduleTime && fidsMatch?.time) {
            scheduleTime = normalizeScheduleTimeRange(
                `${fidsMatch.time} - ${computeEndTimeFromStartAndDuration(fidsMatch.time, fidsMatch.duration)}`
            );
        }
        if (!scheduleTime && liveId) {
            scheduleTime = parseTimeRangeFromLiveId(liveId);
        }
        if (!scheduleTime && prevCtx?.scheduleTime) {
            scheduleTime = prevCtx.scheduleTime;
        }

        if (!brand && fidsMatch?.brand) brand = fidsMatch.brand;
        if (!host && fidsMatch?.host) host = fidsMatch.host;

        const explicitPlat = normalizePlatformKey(log.platform) ? log.platform : '';
        const platform = formatPlatformLabel(
            explicitPlat || fidsMatch?.platform || inferPlatformFromBrandOrLiveId(brand, liveId)
        );
        const studioLabel = studioKey
            ? formatStudioLabel(reg?.fidsId || log.studioFidsId || parsed.studioToken || studioKey, location)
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

function findMatchingFidsSchedule(schedules, { dateYmd, studioKey, locationKey, brand, logMinutes }) {
    if (!Array.isArray(schedules) || schedules.length === 0 || !dateYmd || !studioKey) {
        return null;
    }

    const candidates = schedules.filter((s) => {
        if (!s || typeof s !== 'object') return false;
        if (normalizeDateYmd(s.date) !== dateYmd || normalizeStudioKey(s.studio) !== studioKey) {
            return false;
        }
        if (locationKey) {
            const sLoc = normalizeLocationKey(s.location || s.branch);
            if (sLoc && sLoc !== locationKey) return false;
        }
        return true;
    });

    if (candidates.length === 0) return null;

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
        sixKeyWithTime: hasCore && time
            ? `${brand}|${location}|${studio}|${host}|${date}|${time}`
            : '',
        sixKey: hasCore && platform
            ? `${brand}|${location}|${studio}|${host}|${date}|${platform}`
            : '',
        fiveKeyDateCore: hasCore
            ? `${brand}|${location}|${studio}|${host}|${date}`
            : '',
    };
}

/**
 * Checks whether MCR platform is compatible with ORCA platform via Mirror/subset rules:
 * - Mirror ("shopee, tiktok") matches single-platform subset ("shopee" or "tiktok")
 * - Missing MCR platform ("") is allowed when the other 6 keys uniquely identify 1 session
 * - Never matches "shopee" against "tiktok" (strict single-platform isolation)
 */
export function isPlatformMirrorCompatible(mcrPlatKey, orcaPlatKey) {
    const m = String(mcrPlatKey || '').trim().toLowerCase();
    const o = String(orcaPlatKey || '').trim().toLowerCase();
    if (m && o && m === o) return true;
    if (!m && Boolean(o)) return true; // Missing platform on MCR (old rotated fids_data)
    if (o === 'shopee, tiktok' && (m === 'shopee' || m === 'tiktok')) return true;
    if (m === 'shopee, tiktok' && (o === 'shopee' || o === 'tiktok')) return true;
    return false;
}

/**
 * Normalizes a Firestore ORCA session document into a live-streaming record.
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
        syncKey: `orca:${String(log?.id || '').trim()}`,
        hasAiData: true,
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

function summarizeMcrGroup(entries) {
    let manualHelpCount = 0;
    let manualHelpSeconds = 0;
    let micSilenceCount = 0;
    let micSilenceSeconds = 0;
    let backupCount = 0;
    let backupSeconds = 0;
    let acknowledgeCount = 0;
    let directMessageCount = 0;
    let incidentLogCount = 0;
    let hasSessionMonitored = false;
    const summaries = [];
    const mcrLogIds = [];
    const liveIdsSet = new Set();

    for (const log of entries) {
        mcrLogIds.push(log.id);
        if (log.liveId && log.liveId !== '-') liveIdsSet.add(log.liveId);

        if (log.activityType === 'SESSION_MONITORED') {
            hasSessionMonitored = true;
            continue;
        }

        incidentLogCount++;
        switch (log.activityType) {
            case 'MANUAL HELP':
                manualHelpCount++;
                manualHelpSeconds += log.durationSec || 0;
                summaries.push(`MANUAL HELP (${log.durationSec}s @ ${log.eventTime})`);
                break;
            case 'MANUAL HELP TRIGGER':
                summaries.push(`MANUAL HELP TRIGGER (@ ${log.eventTime})`);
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
            case 'IZIN BACKUP START':
                summaries.push(`BACKUP START (@ ${log.eventTime})`);
                break;
            case 'ACKNOWLEDGE':
                acknowledgeCount++;
                break;
            case 'PESAN OPERATOR':
                directMessageCount++;
                summaries.push(`DM (@ ${log.eventTime})`);
                break;
            default:
                break;
        }
    }

    return {
        mcrLogCount: incidentLogCount,
        mcrSessionMonitored: hasSessionMonitored,
        mcrManualHelpCount: manualHelpCount,
        mcrManualHelpSeconds: manualHelpSeconds,
        mcrMicSilenceCount: micSilenceCount,
        mcrMicSilenceSeconds: micSilenceSeconds,
        mcrBackupCount: backupCount,
        mcrBackupSeconds: backupSeconds,
        mcrAcknowledgeCount: acknowledgeCount,
        mcrDirectMessageCount: directMessageCount,
        mcrLiveIds: Array.from(liveIdsSet).join(', ') || '-',
        mcrActivitiesSummary: summaries.join('; ') || (hasSessionMonitored ? 'Sesi Normal (Tanpa Insiden MCR)' : '-'),
        mcrLogIds,
    };
}

/**
 * Join ORCA AI Monitoring live sessions and live-streaming MCR logs into ONE unified table
 * based on the 7 keys: (Brand, Location, Studio, Host, Tanggal, Jam, Platform).
 *
 * Non-live MCR events (SYSTEM, IDLE_MODE, etc.) are excluded.
 */
export function syncOrcaAndMcrData(orcaRawLogs = [], mcrRawLogs = [], fidsSchedules = [], studioRegistry = [], options = {}) {
    const allowFlexibleTime = options.allowFlexibleTime !== false;
    const extraSessionRecords = Array.isArray(options.sessionRecords) ? options.sessionRecords : [];
    const combinedRawMcr = [
        ...(Array.isArray(mcrRawLogs) ? mcrRawLogs : []),
        ...extraSessionRecords,
    ];

    const orcaSessions = (Array.isArray(orcaRawLogs) ? orcaRawLogs : [])
        .filter((l) => l && typeof l === 'object' && normalizeBrandKey(l.brand))
        .map(normalizeOrcaSessionRecord);

    const allEnrichedMcr = enrichMcrLogs(combinedRawMcr, fidsSchedules, studioRegistry);
    const liveMcrLogs = allEnrichedMcr.filter(isLiveStreamingMcrLog);
    const excludedNonLiveMcrCount = allEnrichedMcr.length - liveMcrLogs.length;
    const monitoredSessionCount = liveMcrLogs.filter((l) => l.activityType === 'SESSION_MONITORED').length;

    const orcaBySevenKey = new Map();
    const orcaBySixKeyWithTime = new Map();
    const orcaBySixKey = new Map();
    const orcaByFiveKeyDateCore = new Map();

    for (const sess of orcaSessions) {
        const tuple = buildSevenKeyTuple(sess);
        if (tuple.sevenKey) {
            if (!orcaBySevenKey.has(tuple.sevenKey)) orcaBySevenKey.set(tuple.sevenKey, []);
            orcaBySevenKey.get(tuple.sevenKey).push({ sess, tuple });
        }
        if (tuple.sixKeyWithTime) {
            if (!orcaBySixKeyWithTime.has(tuple.sixKeyWithTime)) orcaBySixKeyWithTime.set(tuple.sixKeyWithTime, []);
            orcaBySixKeyWithTime.get(tuple.sixKeyWithTime).push({ sess, tuple });
        }
        if (tuple.sixKey) {
            if (!orcaBySixKey.has(tuple.sixKey)) orcaBySixKey.set(tuple.sixKey, []);
            orcaBySixKey.get(tuple.sixKey).push({ sess, tuple });
        }
        if (tuple.fiveKeyDateCore) {
            if (!orcaByFiveKeyDateCore.has(tuple.fiveKeyDateCore)) orcaByFiveKeyDateCore.set(tuple.fiveKeyDateCore, []);
            orcaByFiveKeyDateCore.get(tuple.fiveKeyDateCore).push({ sess, tuple });
        }
    }

    const mcrMatchesByOrcaId = new Map();
    const unmatchedLiveMcr = [];
    let matchedMcrLogCount = 0;

    for (const mLog of liveMcrLogs) {
        const tuple = buildSevenKeyTuple(mLog);
        let matchedOrca = null;
        let matchType = 'mcr_only';

        if (tuple.sevenKey && orcaBySevenKey.has(tuple.sevenKey)) {
            matchedOrca = orcaBySevenKey.get(tuple.sevenKey)[0].sess;
            matchType = 'exact_7key';
        } else if (tuple.sixKeyWithTime && orcaBySixKeyWithTime.has(tuple.sixKeyWithTime)) {
            // Exact 6 keys (Brand, Location, Studio, Host, Tanggal, Jam) + Mirror/subset Platform
            const compatible = orcaBySixKeyWithTime
                .get(tuple.sixKeyWithTime)
                .filter((c) => isPlatformMirrorCompatible(tuple.platform, c.tuple.platform));
            if (compatible.length === 1) {
                matchedOrca = compatible[0].sess;
                matchType = 'mirror_platform';
            }
        }

        if (!matchedOrca && allowFlexibleTime) {
            if (tuple.sixKey && orcaBySixKey.has(tuple.sixKey)) {
                const candidates = orcaBySixKey.get(tuple.sixKey);
                if (candidates.length === 1) {
                    matchedOrca = candidates[0].sess;
                    matchType = 'flexible_6key';
                }
            } else if (tuple.fiveKeyDateCore && orcaByFiveKeyDateCore.has(tuple.fiveKeyDateCore)) {
                const compatible = orcaByFiveKeyDateCore
                    .get(tuple.fiveKeyDateCore)
                    .filter((c) => isPlatformMirrorCompatible(tuple.platform, c.tuple.platform));
                if (compatible.length === 1) {
                    matchedOrca = compatible[0].sess;
                    matchType = 'flexible_6key';
                }
            }
        }

        if (matchedOrca) {
            matchedMcrLogCount++;
            if (!mcrMatchesByOrcaId.has(matchedOrca.id)) {
                mcrMatchesByOrcaId.set(matchedOrca.id, []);
            }
            mcrMatchesByOrcaId.get(matchedOrca.id).push({ log: mLog, matchType });
        } else {
            unmatchedLiveMcr.push(mLog);
        }
    }

    // 1. Unified rows anchored on ORCA live sessions (matched ORCA+MCR + ORCA-only)
    let matchedSessionCount = 0;
    const unifiedLiveSessions = orcaSessions.map((sess) => {
        const matches = mcrMatchesByOrcaId.get(sess.id) || [];
        const hasExact = matches.some((m) => m.matchType === 'exact_7key');
        const hasMirror = matches.some((m) => m.matchType === 'mirror_platform');
        if (matches.length > 0) matchedSessionCount++;

        const summary = summarizeMcrGroup(matches.map((m) => m.log));
        const tuple = buildSevenKeyTuple(sess);

        return {
            ...sess,
            id: sess.syncKey,
            orcaSessionId: sess.id,
            sevenKey: tuple.sevenKey,
            hasAiData: true,
            hasMcrData: matches.length > 0,
            syncMatchType: matches.length === 0
                ? 'orca_only'
                : (hasExact ? 'exact_7key' : (hasMirror ? 'mirror_platform' : 'flexible_6key')),
            ...summary,
        };
    });

    // 2. Group remaining live-streaming MCR logs by 7-key session into unified rows (MCR Live Saja)
    const mcrGroups = new Map();
    for (const mLog of unmatchedLiveMcr) {
        const tuple = buildSevenKeyTuple(mLog);
        const groupKey = tuple.sevenKey || [
            normalizeBrandKey(mLog.brand),
            normalizeLocationKey(mLog.location),
            normalizeStudioKey(mLog.studio),
            normalizeHostKey(mLog.host) || '-',
            mLog.date,
            normalizeScheduleTimeRange(mLog.scheduleTime) || mLog.liveId || '-',
            normalizePlatformKey(mLog.platform) || '-',
        ].join('|');

        if (!mcrGroups.has(groupKey)) {
            mcrGroups.set(groupKey, { first: mLog, groupKey, sevenKey: tuple.sevenKey, logs: [] });
        }
        mcrGroups.get(groupKey).logs.push(mLog);
    }

    let mcrOnlySessionCount = 0;
    for (const grp of mcrGroups.values()) {
        mcrOnlySessionCount++;
        const first = grp.first;
        const summary = summarizeMcrGroup(grp.logs);
        const syncKey = `mcr:${grp.groupKey}`;

        unifiedLiveSessions.push({
            id: syncKey,
            syncKey,
            orcaSessionId: '-',
            sevenKey: grp.sevenKey,
            hasAiData: false,
            hasMcrData: true,
            syncMatchType: 'mcr_only',
            location: first.location,
            organization: first.organization,
            date: first.date,
            scheduleTime: first.scheduleTime,
            studio: first.studio,
            brand: first.brand,
            platform: first.platform,
            host: first.host,
            programSchedule: '-',
            timestamp: first.timestamp ? new Date(first.timestamp).toISOString() : '',
            totalDurationSec: null,
            faceDetectedSec: null,
            faceDetectedPct: null,
            facingCameraSec: null,
            facingCameraPct: null,
            headDownSec: null,
            headDownPct: null,
            notFacingSec: null,
            notFacingPct: null,
            offFrameSec: null,
            offFramePct: null,
            speakingSec: null,
            speakingPct: null,
            ...summary,
        });
    }

    // Sort newest live streaming sessions first
    unifiedLiveSessions.sort((a, b) => {
        const dCmp = String(b.date || '').localeCompare(String(a.date || ''));
        if (dCmp !== 0) return dCmp;
        const tCmp = String(b.scheduleTime || '').localeCompare(String(a.scheduleTime || ''));
        if (tCmp !== 0) return tCmp;
        return String(a.studio || '').localeCompare(String(b.studio || ''), undefined, { numeric: true });
    });

    return {
        unifiedLiveSessions,
        stats: {
            totalLiveSessions: unifiedLiveSessions.length,
            matchedSessionCount,
            orcaOnlyCount: orcaSessions.length - matchedSessionCount,
            mcrOnlySessionCount,
            totalLiveMcrLogs: liveMcrLogs.length,
            monitoredSessionCount,
            matchedMcrLogCount,
            excludedNonLiveMcrCount,
        },
    };
}

/**
 * Consolidates unified sessions into the single operational Sheet Sync scope:
 * ALL ORCA AI Monitoring sessions across Jakarta & Bandung — both synced with MCR
 * (`exact_7key`, `mirror_platform`, `flexible_6key`) AND unsynced due to having no
 * MCR incident log (`orca_only`) — while excluding orphan `mcr_only` logs without ORCA data.
 */
export function filterOrcaAndMcrUnifiedRows(unifiedSessions = []) {
    return (Array.isArray(unifiedSessions) ? unifiedSessions : []).filter(
        (row) => row && row.hasAiData !== false && row.syncMatchType !== 'mcr_only'
    );
}
