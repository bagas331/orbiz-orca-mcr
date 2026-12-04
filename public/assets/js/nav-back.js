/**
 * ================================================
 *  ORBIZ Unified Hub — Shared Back Navigation Helper
 *  Returns to the previous in-app page via history.back(),
 *  or safely falls back to the provided URL when opened directly.
 * ================================================
 */
(function () {
    window.orbizCanGoBack = function () {
        try {
            var ref = document.referrer || '';
            var sameOrigin = Boolean(ref) && ref.indexOf(window.location.origin) === 0;
            return window.history.length > 1 && sameOrigin && ref !== window.location.href;
        } catch (e) {
            return window.history.length > 1;
        }
    };

    window.orbizGoBack = function (fallbackUrl) {
        if (window.orbizCanGoBack()) {
            window.history.back();
            return;
        }
        if (fallbackUrl) {
            window.location.href = fallbackUrl;
        } else if (window.history.length > 1) {
            window.history.back();
        }
    };
})();
