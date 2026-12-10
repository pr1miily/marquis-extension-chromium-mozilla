// GLOBAL CONFIGURATION
const CONFIG = {
    // Opened by the browser after uninstall (chrome.runtime.setUninstallURL needs an https page).
    // Source: uninstall-feedback/, published by .github/workflows/uninstall-feedback-pages.yml.
    // The earlier page (https://pr1miily.github.io/marquis-feedback/), used by 4.0.41927 and older, answers 404:
    // GitHub Pages is off for that repository (checked 2026-12-10).
    UNINSTALL_URL: "https://pr1miily.github.io/marquis-extension-chromium-mozilla/uninstall-feedback/"
};
