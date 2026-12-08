// Uninstall feedback form: after a successful send, Web3Forms redirects to the "redirect" field.
// Over HTTPS (GitHub Pages) that is this site's thanks.html; a local preview keeps Web3Forms' own success page,
// because Web3Forms only redirects to absolute http(s) URLs.
(() => {
    const form = document.getElementById('feedback-form');
    if (!form) return;
    if (location.protocol === 'https:') form.elements.redirect.value = new URL('thanks.html', location.href).href;
    form.addEventListener('submit', () => {
        const button = form.querySelector('button[type="submit"]');
        button.disabled = true;
        button.textContent = 'Sending...';
    });
    // Back/forward cache can restore the page with the button still disabled.
    window.addEventListener('pageshow', () => {
        const button = form.querySelector('button[type="submit"]');
        button.disabled = false;
        button.textContent = 'Send Feedback';
    });
})();
