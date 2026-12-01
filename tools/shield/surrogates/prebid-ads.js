// Marquis Shield stand-in for "prebid-ads.js", the bait file some sites load to detect ad blockers (despite the name,
// it is not Prebid.js). Written for Marquis: where a filter list redirects that file, it sets the flags such a bait
// file sets when it loads normally, so the site's check sees what it would see without Shield.
(function () {
    'use strict';
    window.canRunAds = true;
    window.isAdBlockActive = false;
})();
