/**
 * ============================================================================
 * ORBIZ MCR SYSTEM - MULTI-BRANCH FIREBASE CONFIGURATION
 * Supports Jakarta (`orbiz-ls-dash`) & Bandung (`orbizls-bdg-system`)
 * strictly without altering any existing database structure.
 * ============================================================================
 */

(function () {
    const STORAGE_KEY = 'orbiz_mcr_branch';
    const MCR_FIREBASE_CONFIGS = {
        Jakarta: {
            apiKey: "AIzaSyCcRkeK6_0aOM052_X1qtxJJQ5Hc3m4dq4",
            authDomain: "orbiz-ls-dash.firebaseapp.com",
            databaseURL: "https://orbiz-ls-dash-default-rtdb.firebaseio.com",
            projectId: "orbiz-ls-dash",
            storageBucket: "orbiz-ls-dash.firebasestorage.app"
        },
        Bandung: {
            apiKey: "AIzaSyB6JBuKsQ0QEwm7ltfM1v-R4KKLqNE24mw",
            authDomain: "orbizls-bdg-system.firebaseapp.com",
            databaseURL: "https://orbizls-bdg-system-default-rtdb.asia-southeast1.firebasedatabase.app",
            projectId: "orbizls-bdg-system",
            storageBucket: "orbizls-bdg-system.firebasestorage.app",
            messagingSenderId: "235806090214",
            appId: "1:235806090214:web:0b51a4420032f3e731ec27"
        }
    };

    function resolveBranch(raw) {
        const val = String(raw || '').trim().toLowerCase();
        if (val === 'bandung' || val === 'bdg') return 'Bandung';
        if (val === 'jakarta' || val === 'jkt') return 'Jakarta';
        return null;
    }

    const params = new URLSearchParams(window.location.search);
    const paramBranch = resolveBranch(params.get('branch'));
    const storedBranch = resolveBranch(localStorage.getItem(STORAGE_KEY));
    const activeBranch = paramBranch || storedBranch || 'Jakarta';

    try {
        localStorage.setItem(STORAGE_KEY, activeBranch);
    } catch (e) {
        // ignore storage restrictions
    }

    const activeConfig = MCR_FIREBASE_CONFIGS[activeBranch];
    if (!firebase.apps.length) {
        firebase.initializeApp(activeConfig);
    }

    window.MCR_BRANCH = activeBranch;
    window.MCR_BRANCH_SUFFIX = activeBranch === 'Bandung' ? 'BDG' : 'JKT';
    window.MCR_FIREBASE_CONFIGS = MCR_FIREBASE_CONFIGS;

    window.switchMcrBranch = function (nextBranch) {
        const resolved = resolveBranch(nextBranch) || 'Jakarta';
        try {
            localStorage.setItem(STORAGE_KEY, resolved);
            localStorage.setItem('mcr_orca_target_branch', resolved);
        } catch (e) {}
        const url = new URL(window.location.href);
        url.searchParams.set('branch', resolved);
        window.location.href = url.toString();
    };

    /**
     * Read-only fallback for databases like Bandung (`orbizls-bdg-system`) that do not
     * have a `studio_registry` node and store studios directly under `orbiz_help_system/Studio N`.
     */
    window.deriveStudioRegistryFromHelpSystem = function (helpSystemObj, branchName) {
        if (!helpSystemObj || typeof helpSystemObj !== 'object') return [];
        const defaultGroup = resolveBranch(branchName || activeBranch) === 'Bandung' ? 'ORCA' : 'ORBIZ';
        const derived = [];
        Object.keys(helpSystemObj).forEach(function (key) {
            if (key === 'global_config' || key === 'studio_registry') return;
            const m = key.match(/^studio[\s\-_]*0*(\d+)$/i);
            if (!m) return;
            const num = parseInt(m[1], 10);
            derived.push({
                id: key, // Preserve exact RTDB node key casing ("Studio 7" in BDG, "STUDIO 1" in JKT)
                fidsId: 'STD-' + num,
                name: String(num),
                group: defaultGroup
            });
        });
        return derived.sort(function (a, b) {
            return a.id.localeCompare(b.id, undefined, { numeric: true });
        });
    };

    window.db = firebase.database();
    if (typeof firebase.auth === 'function') {
        window.auth = firebase.auth();
        window.auth.signInAnonymously().catch(function (e) {
            console.warn('[MCR Auth] Anonymous auth skipped/unavailable for ' + activeBranch + ':', e && e.message ? e.message : e);
        });
    }
})();

// Global bindings for legacy MCR scripts (operator.js, host.js, index.html)
const db = window.db;
const auth = window.auth || null;
