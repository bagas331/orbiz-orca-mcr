/**
 * ================================================
 *  MCR -> ORCA Pure Schedule Mapper & Upsert Planner
 *  Zero network / Firebase dependencies so it can be
 *  safely unit-tested without touching live databases.
 * ================================================
 */

import { BRANCHES, getBranch } from './config.js';

/**
 * Normalize time text ("9:00", "09.00", "17:00:00") into "HH:MM".
 */
export function normalizeTimeHHMM(raw) {
    if (raw === null || raw === undefined) return '00:00';
    const str = String(raw).trim().replace('.', ':');
    const match = str.match(/^(\d{1,2}):(\d{1,2})/);
    if (!match) return '00:00';
    const hh = Math.min(23, Math.max(0, parseInt(match[1], 10)));
    const mm = Math.min(59, Math.max(0, parseInt(match[2], 10)));
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/**
 * Compute endTime ("HH:MM") from startTime ("HH:MM") and duration in minutes.
 * Caps same-day overnight overflow at 23:59 so ORCA's startMs..endMs check stays valid.
 */
export function computeEndTimeHHMM(startTime, durationMinutes) {
    const cleanStart = normalizeTimeHHMM(startTime);
    const [hh, mm] = cleanStart.split(':').map(Number);
    const dur = Number.isFinite(Number(durationMinutes)) && Number(durationMinutes) > 0
        ? Math.round(Number(durationMinutes))
        : 60;
    const startTotal = hh * 60 + mm;
    const endTotal = Math.min(23 * 60 + 59, startTotal + dur);
    const endH = Math.floor(endTotal / 60);
    const endM = endTotal % 60;
    return `${String(endH).padStart(2, '0')}:${String(endM).padStart(2, '0')}`;
}

/**
 * Resolve ORCA organization name from MCR group ("ORBIZ" -> "ORCA", "RECKITT" -> "Reckitt").
 */
export function mapMcrGroupToOrganization(group) {
    const upper = String(group || '').trim().toUpperCase();
    if (upper === 'RECKITT') return 'Reckitt';
    return 'ORCA';
}

/**
 * Detect explicit branch from a row's branch/location/studio fields WITHOUT falling back.
 * Returns canonical branch name ("Jakarta" | "Bandung") or null if unspecified.
 */
export function detectExplicitBranch(item) {
    if (!item || typeof item !== 'object') return null;
    const explicit = String(item?.branch || item?.location || '').trim().toLowerCase();
    for (const b of BRANCHES) {
        if (
            explicit &&
            (explicit.includes(b.name.toLowerCase()) ||
                new RegExp(`\\b${b.suffix.toLowerCase()}\\b`).test(explicit))
        ) {
            return b.name;
        }
    }
    const studioText = String(item?.studio || '').trim().toUpperCase();
    for (const b of BRANCHES) {
        if (
            studioText &&
            (new RegExp(`\\b${b.suffix}\\b`).test(studioText) ||
                studioText.includes(b.name.toUpperCase()))
        ) {
            return b.name;
        }
    }
    return null;
}

/**
 * Detect explicit branch from a studio/location hint, falling back to selectedBranch.
 */
export function resolveBranchName(item, selectedBranch = 'Jakarta') {
    const detected = detectExplicitBranch(item);
    if (detected) return detected;
    const fallback = getBranch(selectedBranch);
    return fallback ? fallback.name : (BRANCHES[0]?.name || 'Jakarta');
}

/**
 * Convert MCR studio label ("STD-1", "STD-08", "Studio 8") to ORCA format ("Studio 1 JKT", "Studio 8 BDG").
 */
export function mapMcrStudioToOrca(rawStudio, branchName = 'Jakarta') {
    const branchCfg = getBranch(branchName);
    const suffix = branchCfg ? branchCfg.suffix : 'JKT';
    const trimmed = String(rawStudio || '').trim();
    if (!trimmed) return `Studio 1 ${suffix}`;

    // Already formatted like "Studio 8 JKT" or "Studio 8 BDG"
    const fullMatch = trimmed.match(/^studio\s*0*(\d+)\s+([a-zA-Z]{2,5})$/i);
    if (fullMatch) {
        return `Studio ${parseInt(fullMatch[1], 10)} ${fullMatch[2].toUpperCase()}`;
    }

    // Standard MCR format "STD-1", "STD 08", or "Studio 8", or plain number "8"
    const numMatch = trimmed.match(/^(?:std|studio)[\s\-_]*0*(\d+)$/i) || trimmed.match(/^0*(\d+)$/);
    if (numMatch) {
        return `Studio ${parseInt(numMatch[1], 10)} ${suffix}`;
    }

    return trimmed;
}

/**
 * Normalize platform naming to match ORCA conventions ("Shopee", "Tiktok", "Shopee, Tiktok").
 */
export function normalizePlatformForOrca(rawPlatform) {
    const trimmed = String(rawPlatform || '').trim();
    if (!trimmed) return 'Shopee';
    const upper = trimmed.toUpperCase();
    const hasShopee = upper.includes('SHOPEE');
    const hasTiktok = upper.includes('TIKTOK');
    if (hasShopee && hasTiktok) return 'Shopee, Tiktok';
    if (hasShopee) return 'Shopee';
    if (hasTiktok) return 'Tiktok';
    return trimmed;
}

/**
 * Validate YYYY-MM-DD date string.
 */
export function normalizeDateYYYYMMDD(rawDate) {
    const str = String(rawDate || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
    const dmy = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
    if (dmy) {
        let day = parseInt(dmy[1], 10);
        let month = parseInt(dmy[2], 10);
        let year = parseInt(dmy[3], 10);
        if (year < 100) year += 2000;
        if (month > 12) {
            const tmp = day;
            day = month;
            month = tmp;
        }
        return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
    return str;
}

/**
 * Map a single MCR fids_data item into an ORCA Firestore `schedules` document payload.
 * Returns null if the item lacks required identifying fields or is marked CANCELED.
 */
export function mapMcrItemToOrcaDoc(item, defaultBranch = 'Jakarta') {
    if (!item || typeof item !== 'object') return null;
    if (String(item.statusOverride || '').toUpperCase() === 'CANCELED') return null;

    const date = normalizeDateYYYYMMDD(item.date);
    const brand = String(item.brand || '').trim();
    if (!date || !brand) return null;

    const branch = resolveBranchName(item, defaultBranch);
    const organization = mapMcrGroupToOrganization(item.group);
    const startTime = normalizeTimeHHMM(item.time);
    const endTime = item.endTime
        ? normalizeTimeHHMM(item.endTime)
        : computeEndTimeHHMM(startTime, item.duration);
    const studio = mapMcrStudioToOrca(item.studio, branch);
    const hostName = String(item.host || item.hostName || '-').trim() || '-';
    const platform = normalizePlatformForOrca(item.platform);

    const payload = {
        date,
        studio,
        hostName,
        brand,
        platform,
        location: branch,
        startTime,
        endTime,
        branch,
        organization,
        source: 'mcr',
        mcrGroup: String(item.group || 'ORBIZ').toUpperCase(),
    };

    if (item.id !== undefined && item.id !== null && String(item.id).trim() !== '') {
        payload.mcrId = String(item.id);
    }

    return payload;
}

function normKey(v) {
    return String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Strict equality check on the 8 core ORCA schedule fields (case-insensitive for text).
 */
export function isExactScheduleMatch(existingData, incomingData) {
    return (
        normKey(existingData?.date) === normKey(incomingData?.date) &&
        normKey(existingData?.studio) === normKey(incomingData?.studio) &&
        normKey(existingData?.hostName) === normKey(incomingData?.hostName) &&
        normKey(existingData?.brand) === normKey(incomingData?.brand) &&
        normKey(existingData?.platform) === normKey(incomingData?.platform) &&
        normKey(existingData?.location) === normKey(incomingData?.location) &&
        normKey(existingData?.startTime) === normKey(incomingData?.startTime) &&
        normKey(existingData?.endTime) === normKey(incomingData?.endTime)
    );
}

/**
 * Natural slot identity key used to prevent duplicates when updating an existing schedule.
 */
export function buildScheduleSlotKey(doc) {
    return [
        normKey(doc?.date),
        normKey(doc?.studio),
        normKey(doc?.startTime),
        normKey(doc?.brand),
    ].join('|');
}

/**
 * Group mapped MCR items by (branch, organization) and deduplicate incoming duplicates.
 */
export function groupMcrItemsForOrca(mcrItems, defaultBranch = 'Jakarta') {
    const groups = new Map();
    let skipped = 0;

    for (const raw of Array.isArray(mcrItems) ? mcrItems : []) {
        const mapped = mapMcrItemToOrcaDoc(raw, defaultBranch);
        if (!mapped) {
            skipped++;
            continue;
        }
        const bucketKey = `${mapped.branch}::${mapped.organization}`;
        if (!groups.has(bucketKey)) {
            groups.set(bucketKey, {
                branch: mapped.branch,
                organization: mapped.organization,
                items: [],
                seenKeys: new Set(),
            });
        }
        const bucket = groups.get(bucketKey);
        const dedupeKey = [
            buildScheduleSlotKey(mapped),
            normKey(mapped.endTime),
            normKey(mapped.hostName),
            normKey(mapped.platform),
        ].join('|');
        if (bucket.seenKeys.has(dedupeKey)) {
            skipped++;
            continue;
        }
        bucket.seenKeys.add(dedupeKey);
        bucket.items.push(mapped);
    }

    return {
        buckets: Array.from(groups.values()).map(({ seenKeys: _seen, ...rest }) => rest),
        skipped,
    };
}

/**
 * Pure non-destructive upsert planner:
 * - Exact match -> unchanged (0 writes)
 * - Same mcrId (MCR-sourced) OR same (date, studio, startTime, brand) slot -> update in place
 * - New -> add
 * - NEVER deletes any existing documents!
 */
export function planNonDestructiveUpsert(existingDocs, incomingDocs) {
    const toAdd = [];
    const toUpdate = [];
    let unchanged = 0;

    const claimedIds = new Set();

    for (const incoming of incomingDocs) {
        // 1. Exact match check -> 0 writes
        const exactMatch = existingDocs.find(
            (e) => !claimedIds.has(e.id) && isExactScheduleMatch(e.data, incoming)
        );
        if (exactMatch) {
            claimedIds.add(exactMatch.id);
            unchanged++;
            continue;
        }

        // 2. Same mcrId match (edited MCR schedule)
        let updateTarget = null;
        if (incoming.mcrId) {
            updateTarget = existingDocs.find(
                (e) =>
                    !claimedIds.has(e.id) &&
                    e.data?.mcrId !== undefined &&
                    String(e.data.mcrId) === String(incoming.mcrId)
            );
        }

        // 3. Same natural slot key match (prevents duplicate slot upload)
        if (!updateTarget) {
            const incomingSlot = buildScheduleSlotKey(incoming);
            updateTarget = existingDocs.find(
                (e) => !claimedIds.has(e.id) && buildScheduleSlotKey(e.data) === incomingSlot
            );
        }

        if (updateTarget) {
            claimedIds.add(updateTarget.id);
            toUpdate.push({ existing: updateTarget, data: incoming });
        } else {
            toAdd.push(incoming);
        }
    }

    return {
        toAdd,
        toUpdate,
        unchanged,
        preservedExisting: existingDocs.length - claimedIds.size,
    };
}

// ================================================
//  REVERSE DIRECTION: ORCA -> MCR (fids_data RTDB)
// ================================================

/**
 * Compute duration in minutes from startTime ("HH:MM") and endTime ("HH:MM").
 */
export function computeDurationMinutes(startTime, endTime) {
    const s = normalizeTimeHHMM(startTime);
    const e = normalizeTimeHHMM(endTime);
    const [sh, sm] = s.split(':').map(Number);
    const [eh, em] = e.split(':').map(Number);
    const diff = (eh * 60 + em) - (sh * 60 + sm);
    return diff > 0 ? diff : 60;
}

/**
 * Map ORCA organization ("ORCA" / "Reckitt") back to MCR group:
 *  - Reckitt -> "RECKITT"
 *  - Bandung ORCA -> "ORCA" (Bandung's native fids_data convention)
 *  - Jakarta ORCA -> "ORBIZ" (Jakarta's native fids_data convention)
 */
export function mapOrcaOrganizationToMcrGroup(organization, branch = 'Jakarta') {
    const upper = String(organization || '').trim().toUpperCase();
    if (upper === 'RECKITT') return 'RECKITT';
    const branchLower = String(branch || '').trim().toLowerCase();
    if (branchLower === 'bandung' || branchLower === 'bdg') return 'ORCA';
    return 'ORBIZ';
}

/**
 * Canonical comparison key for MCR group so Bandung's "ORCA" and Jakarta's "ORBIZ"
 * are recognized as the same primary (non-Reckitt) group during merge/clear.
 */
function canonicalMcrGroupKey(group) {
    const upper = String(group || '').trim().toUpperCase();
    if (upper === 'RECKITT') return 'reckitt';
    return 'primary';
}

/**
 * Partition an array of ORCA schedules into branch buckets ("Jakarta" vs "Bandung")
 * based on each row's explicit Location/Studio hint, falling back to `defaultBranch`.
 * Prevents Bandung schedules from ever being synced to Jakarta MCR RTDB (and vice versa).
 */
export function groupOrcaItemsByMcrBranch(orcaArray, defaultBranch = 'Jakarta') {
    const fallbackCfg = getBranch(defaultBranch);
    const fallbackName = fallbackCfg ? fallbackCfg.name : (BRANCHES[0]?.name || 'Jakarta');
    const bucketMap = new Map();

    for (const item of Array.isArray(orcaArray) ? orcaArray : []) {
        if (!item || typeof item !== 'object') continue;
        const explicit = detectExplicitBranch(item);
        const resolved = explicit || fallbackName;
        if (!bucketMap.has(resolved)) {
            bucketMap.set(resolved, {
                branch: resolved,
                items: [],
                explicitCount: 0,
                fallbackCount: 0,
            });
        }
        const bucket = bucketMap.get(resolved);
        bucket.items.push(item);
        if (explicit) bucket.explicitCount++;
        else bucket.fallbackCount++;
    }

    // Preserve deterministic order following BRANCHES config
    const ordered = [];
    for (const b of BRANCHES) {
        if (bucketMap.has(b.name)) {
            ordered.push(bucketMap.get(b.name));
            bucketMap.delete(b.name);
        }
    }
    for (const rest of bucketMap.values()) {
        ordered.push(rest);
    }
    return ordered;
}

/**
 * Convert ORCA studio label ("Studio 8 JKT", "Studio 08 BDG", "Studio 8") to MCR format ("STD-8").
 */
export function mapOrcaStudioToMcr(rawStudio) {
    const trimmed = String(rawStudio || '').trim();
    if (!trimmed) return 'STD-1';
    const match =
        trimmed.match(/^(?:studio|std)[\s\-_]*0*(\d+)(?:\s+[a-zA-Z]{2,5})?$/i) ||
        trimmed.match(/^0*(\d+)$/);
    if (match) {
        return `STD-${parseInt(match[1], 10)}`;
    }
    return trimmed;
}

/**
 * Normalize platform naming to match MCR badge conventions ("SHOPEE", "TIKTOK", "SHOPEE, TIKTOK").
 */
export function normalizePlatformForMcr(rawPlatform) {
    const trimmed = String(rawPlatform || '').trim();
    if (!trimmed) return 'SHOPEE';
    const upper = trimmed.toUpperCase();
    const hasShopee = upper.includes('SHOPEE');
    const hasTiktok = upper.includes('TIKTOK');
    if (hasShopee && hasTiktok) return 'SHOPEE, TIKTOK';
    if (hasShopee) return 'SHOPEE';
    if (hasTiktok) return 'TIKTOK';
    return upper;
}

/**
 * Map a single ORCA schedule row into an MCR fids_data schedule object.
 */
export function mapOrcaItemToMcrItem(orcaItem, branch, organization, fallbackId) {
    if (!orcaItem || typeof orcaItem !== 'object') return null;
    const date = normalizeDateYYYYMMDD(orcaItem.date);
    const brand = String(orcaItem.brand || '').trim();
    const startTime = normalizeTimeHHMM(orcaItem.startTime);
    if (!date || !brand) return null;

    const resolvedOrg = organization || orcaItem.organization || 'ORCA';
    const resolvedBranch = resolveBranchName(orcaItem, branch || 'Jakarta');
    const numericMcrId =
        orcaItem.mcrId !== undefined && orcaItem.mcrId !== null && /^\d+$/.test(String(orcaItem.mcrId))
            ? Number(orcaItem.mcrId)
            : null;

    return {
        id: numericMcrId ?? fallbackId,
        date,
        group: mapOrcaOrganizationToMcrGroup(resolvedOrg, resolvedBranch),
        brand,
        platform: normalizePlatformForMcr(orcaItem.platform),
        host: String(orcaItem.hostName || orcaItem.host || '-').trim() || '-',
        time: startTime,
        duration: computeDurationMinutes(startTime, orcaItem.endTime),
        studio: mapOrcaStudioToMcr(orcaItem.studio),
        location: String(orcaItem.location || resolvedBranch).trim(),
        delay: 0,
        statusOverride: 'AUTO',
        note: '',
        streamLink: '',
        source: 'orca',
    };
}

function buildMcrSlotKey(mcrItem) {
    return [
        normKey(mcrItem?.date),
        canonicalMcrGroupKey(mcrItem?.group),
        normKey(mapOrcaStudioToMcr(mcrItem?.studio)),
        normKey(normalizeTimeHHMM(mcrItem?.time)),
        normKey(mcrItem?.brand),
    ].join('|');
}

function isExactMcrMatch(existing, incoming) {
    return (
        normKey(existing?.date) === normKey(incoming?.date) &&
        canonicalMcrGroupKey(existing?.group) === canonicalMcrGroupKey(incoming?.group) &&
        normKey(mapOrcaStudioToMcr(existing?.studio)) === normKey(incoming?.studio) &&
        normKey(normalizeTimeHHMM(existing?.time)) === normKey(incoming?.time) &&
        Number(existing?.duration || 60) === Number(incoming?.duration || 60) &&
        normKey(existing?.brand) === normKey(incoming?.brand) &&
        normKey(existing?.host) === normKey(incoming?.host) &&
        normKey(normalizePlatformForMcr(existing?.platform)) === normKey(incoming?.platform)
    );
}

/**
 * Pure non-destructive merge of ORCA schedules into an existing MCR fids_data array.
 * Preserves all unrelated MCR entries and preserves MCR-specific fields (id, delay, statusOverride, note, streamLink).
 */
export function mergeOrcaSchedulesIntoMcr(existingMcrArray, orcaArray, branch, organization, baseId = Date.now()) {
    const merged = (Array.isArray(existingMcrArray) ? existingMcrArray : []).map(item => ({ ...item }));
    const claimedIndices = new Set();
    let added = 0;
    let updated = 0;
    let unchanged = 0;
    let skipped = 0;
    let nextId = Number(baseId) || Date.now();

    const seenIncoming = new Set();

    for (const raw of Array.isArray(orcaArray) ? orcaArray : []) {
        const incoming = mapOrcaItemToMcrItem(raw, branch, organization, nextId);
        if (!incoming) {
            skipped++;
            continue;
        }
        const dedupeKey = `${buildMcrSlotKey(incoming)}|${incoming.duration}|${normKey(incoming.host)}|${normKey(incoming.platform)}`;
        if (seenIncoming.has(dedupeKey)) {
            skipped++;
            continue;
        }
        seenIncoming.add(dedupeKey);

        // 1. Match by explicit mcrId if present
        let targetIdx = -1;
        if (raw.mcrId !== undefined && raw.mcrId !== null && String(raw.mcrId).trim() !== '') {
            targetIdx = merged.findIndex(
                (item, idx) => !claimedIndices.has(idx) && String(item.id) === String(raw.mcrId)
            );
        }

        // 2. Match by normalized MCR natural slot key (date + group + studio + time + brand)
        if (targetIdx === -1) {
            const slotKey = buildMcrSlotKey(incoming);
            targetIdx = merged.findIndex(
                (item, idx) => !claimedIndices.has(idx) && buildMcrSlotKey(item) === slotKey
            );
        }

        if (targetIdx !== -1) {
            claimedIndices.add(targetIdx);
            const cur = merged[targetIdx];
            if (isExactMcrMatch(cur, incoming)) {
                unchanged++;
            } else {
                merged[targetIdx] = {
                    ...cur,
                    date: incoming.date,
                    group: incoming.group,
                    brand: incoming.brand,
                    platform: incoming.platform,
                    host: incoming.host,
                    time: incoming.time,
                    duration: incoming.duration,
                    studio: incoming.studio,
                    location: incoming.location,
                };
                updated++;
            }
        } else {
            // Ensure unique id not colliding with existing MCR IDs
            while (merged.some(item => String(item.id) === String(nextId))) {
                nextId++;
            }
            incoming.id = nextId++;
            merged.push(incoming);
            claimedIndices.add(merged.length - 1);
            added++;
        }
    }

    return {
        merged,
        added,
        updated,
        unchanged,
        skipped,
        preservedExisting: (Array.isArray(existingMcrArray) ? existingMcrArray.length : 0) -
            Array.from(claimedIndices).filter(idx => idx < (existingMcrArray?.length || 0)).length,
    };
}

/**
 * Safely removes ONLY ORCA-originated (`source === 'orca'`) entries for a given (branch, organization)
 * from an existing MCR fids_data array, preserving all native/manual MCR entries untouched.
 */
export function removeOrcaSyncedFromMcr(existingMcrArray, branch, organization) {
    const targetGroupKey = canonicalMcrGroupKey(mapOrcaOrganizationToMcrGroup(organization, branch));
    const targetBranchLower = String(branch || '').trim().toLowerCase();
    const list = Array.isArray(existingMcrArray) ? existingMcrArray : [];

    const remaining = [];
    let removed = 0;

    for (const item of list) {
        const isOrcaOriginated = item?.source === 'orca';
        const sameGroup = canonicalMcrGroupKey(item?.group) === targetGroupKey;
        const itemLoc = String(item?.location || '').trim().toLowerCase();
        const sameBranch = !targetBranchLower || !itemLoc || itemLoc === targetBranchLower;

        if (isOrcaOriginated && sameGroup && sameBranch) {
            removed++;
        } else {
            remaining.push(item);
        }
    }

    return { remaining, removed };
}
