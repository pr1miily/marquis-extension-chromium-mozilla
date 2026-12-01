// site_blocked.html: shown in place of a site on the Website Blocklist. The worker tells this page which site its
// tab tried to open and does the unblocking itself; the page never names a site, and it does nothing inside a
// frame (it is web-accessible, so another site could try to frame it).
(async () => {
    if (window.top !== window) return;
    const $ = (id) => document.getElementById(id);
    const ask = (action) => chrome.runtime.sendMessage({ action }).catch(err => ({ ok: false, error: err.message }));

    const info = await ask('siteBlockedInfo');
    if (info && info.host) {
        $('blockedHost').textContent = info.host;
        $('blockedScope').textContent = info.scope === 'host'
            ? 'Only this exact address is blocked; other addresses on the same domain are not.'
            : 'Its subdomains are blocked too. Marquis Shield settings do not change this.';
    } else {
        $('blockedUnblock').hidden = true;
    }
    if (history.length <= 1) $('blockedBack').textContent = 'Close tab';
    $('blockedCard').hidden = false;

    $('blockedBack').addEventListener('click', async () => {
        if (history.length > 1) return history.back();
        const tab = await chrome.tabs.getCurrent();
        if (tab) chrome.tabs.remove(tab.id);
    });

    $('blockedUnblock').addEventListener('click', async () => {
        $('blockedUnblock').disabled = true;
        const res = await ask('siteUnblock');
        if (res && res.ok) return location.replace(res.url);
        $('blockedError').textContent = (res && res.error) || 'The site could not be unblocked.';
        $('blockedError').hidden = false;
        $('blockedUnblock').disabled = false;
    });
})();
