import test from 'node:test';
import assert from 'node:assert/strict';

import {
    detectExplicitBranch,
    resolveBranchName,
    groupOrcaItemsByMcrBranch,
    mapOrcaOrganizationToMcrGroup,
    mergeOrcaSchedulesIntoMcr,
    removeOrcaSyncedFromMcr,
} from '../public/assets/js/modules/mcr-schedule-mapper.js';

test('detectExplicitBranch and resolveBranchName accurately separate Jakarta vs Bandung', () => {
    assert.equal(detectExplicitBranch({ location: 'Bandung', studio: 'Studio 7' }), 'Bandung');
    assert.equal(detectExplicitBranch({ location: 'Cabang BDG', studio: 'STD-12' }), 'Bandung');
    assert.equal(detectExplicitBranch({ location: '', studio: 'Studio 14 BDG' }), 'Bandung');
    assert.equal(detectExplicitBranch({ location: 'Jakarta Selatan', studio: 'STD-3' }), 'Jakarta');
    assert.equal(detectExplicitBranch({ location: '', studio: 'Studio 2 JKT' }), 'Jakarta');
    assert.equal(detectExplicitBranch({ location: '', studio: 'Studio 5' }), null);

    // Fallback when row has no explicit branch hint
    assert.equal(resolveBranchName({ location: '', studio: 'Studio 5' }, 'Bandung'), 'Bandung');
    assert.equal(resolveBranchName({ location: '', studio: 'Studio 5' }, 'Jakarta'), 'Jakarta');
    // Explicit row hint overrides mismatched dropdown fallback
    assert.equal(resolveBranchName({ location: 'Bandung', studio: 'Studio 12 BDG' }, 'Jakarta'), 'Bandung');
    assert.equal(resolveBranchName({ location: 'Jakarta', studio: 'Studio 1 JKT' }, 'Bandung'), 'Jakarta');
});

test('groupOrcaItemsByMcrBranch isolates Jakarta and Bandung rows so branches never cross-pollute', () => {
    const mixedRows = [
        { studio: 'Studio 1 JKT', location: 'Jakarta', brand: 'VEET SHOPEE', date: '2026-12-09', startTime: '09:00', endTime: '11:00', hostName: 'NOVA' },
        { studio: 'Studio 12 BDG', location: 'Bandung', brand: 'ASTRA OTOSHOP', date: '2026-12-09', startTime: '21:00', endTime: '23:00', hostName: 'JO' },
        { studio: 'Studio 14', location: '', brand: 'INABA', date: '2026-12-09', startTime: '19:00', endTime: '21:00', hostName: 'BELISA' },
    ];

    // With fallback = Jakarta: Studio 14 (no hint) joins Jakarta, Studio 12 BDG still routes to Bandung
    const bucketsJktDefault = groupOrcaItemsByMcrBranch(mixedRows, 'Jakarta');
    assert.equal(bucketsJktDefault.length, 2);
    assert.equal(bucketsJktDefault[0].branch, 'Jakarta');
    assert.equal(bucketsJktDefault[0].items.length, 2);
    assert.equal(bucketsJktDefault[0].explicitCount, 1);
    assert.equal(bucketsJktDefault[0].fallbackCount, 1);
    assert.equal(bucketsJktDefault[1].branch, 'Bandung');
    assert.equal(bucketsJktDefault[1].items.length, 1);
    assert.equal(bucketsJktDefault[1].explicitCount, 1);

    // All-Bandung Excel uploaded while dropdown was accidentally left on Jakarta -> 100% routed to Bandung
    const bandungOnly = [
        { studio: 'Studio 7 BDG', location: 'Bandung', brand: 'BRAND A', date: '2026-12-09', startTime: '10:00', endTime: '12:00', hostName: 'HANA' },
        { studio: 'Studio 18 BDG', location: 'BDG', brand: 'BRAND B', date: '2026-12-09', startTime: '13:00', endTime: '15:00', hostName: 'RINA' },
    ];
    const routed = groupOrcaItemsByMcrBranch(bandungOnly, 'Jakarta');
    assert.equal(routed.length, 1);
    assert.equal(routed[0].branch, 'Bandung');
    assert.equal(routed[0].items.length, 2);
});

test('Bandung native group ORCA and Jakarta group ORBIZ merge and clear non-destructively', () => {
    assert.equal(mapOrcaOrganizationToMcrGroup('ORCA', 'Bandung'), 'ORCA');
    assert.equal(mapOrcaOrganizationToMcrGroup('ORCA', 'Jakarta'), 'ORBIZ');
    assert.equal(mapOrcaOrganizationToMcrGroup('Reckitt', 'Bandung'), 'RECKITT');
    assert.equal(mapOrcaOrganizationToMcrGroup('Reckitt', 'Jakarta'), 'RECKITT');

    const existingBandungFids = [
        {
            id: 1796683534590,
            date: '2026-12-09',
            group: 'ORCA',
            brand: 'ASTRA OTOSHOP',
            platform: 'Shopee, Tiktok',
            host: 'JO',
            time: '21:00',
            duration: 120,
            studio: 'STD-12',
            delay: 5,
            statusOverride: 'AUTO',
            note: 'manual note',
            streamLink: 'https://example.com',
        },
        {
            id: 1796683534591,
            date: '2026-12-09',
            group: 'ORCA',
            brand: 'MANUAL BDG ONLY',
            platform: 'Tiktok',
            host: 'BELISA',
            time: '19:00',
            duration: 120,
            studio: 'STD-14',
            delay: 0,
            statusOverride: 'AUTO',
            note: '',
            streamLink: '',
        },
    ];

    const incomingBandung = [
        // Exact same slot & values -> unchanged (0 overwrite, preserves delay/note/streamLink)
        {
            date: '2026-12-09',
            studio: 'Studio 12 BDG',
            brand: 'ASTRA OTOSHOP',
            platform: 'Shopee, Tiktok',
            hostName: 'JO',
            location: 'Bandung',
            startTime: '21:00',
            endTime: '23:00',
        },
        // Brand-new Bandung session -> added with group "ORCA" and source "orca"
        {
            date: '2026-12-09',
            studio: 'Studio 21 BDG',
            brand: 'NEW BDG BRAND',
            platform: 'Tiktok',
            hostName: 'SITI',
            location: 'Bandung',
            startTime: '15:00',
            endTime: '17:00',
        },
    ];

    const mergedRes = mergeOrcaSchedulesIntoMcr(existingBandungFids, incomingBandung, 'Bandung', 'ORCA', 2000000);
    assert.equal(mergedRes.unchanged, 1);
    assert.equal(mergedRes.added, 1);
    assert.equal(mergedRes.updated, 0);
    assert.equal(mergedRes.preservedExisting, 1);
    assert.equal(mergedRes.merged.length, 3);

    const addedItem = mergedRes.merged.find((x) => x.brand === 'NEW BDG BRAND');
    assert.equal(addedItem.group, 'ORCA');
    assert.equal(addedItem.studio, 'STD-21');
    assert.equal(addedItem.location, 'Bandung');
    assert.equal(addedItem.source, 'orca');

    // Clear removes ONLY source === 'orca' Bandung rows, preserving native MCR rows 100%
    const cleared = removeOrcaSyncedFromMcr(mergedRes.merged, 'Bandung', 'ORCA');
    assert.equal(cleared.removed, 1);
    assert.equal(cleared.remaining.length, 2);
    assert.ok(cleared.remaining.some((x) => x.brand === 'ASTRA OTOSHOP' && x.delay === 5));
    assert.ok(cleared.remaining.some((x) => x.brand === 'MANUAL BDG ONLY'));
});
