// Cookie choice for Google Analytics. Nothing is loaded from Google until the visitor accepts.
// <script src="/consent.js"></script>                     asks on first visit, loads Analytics after "Accept"
// <script src="/consent.js" data-settings-only></script>  only powers [data-cookie-choices] buttons
(function () {
    var GA_ID = 'G-3MHX2BZKQ9';
    var KEY = 'arrilan-cookie-choice';
    var ASK_AGAIN_AFTER = 365 * 24 * 60 * 60 * 1000;
    var settingsOnly = document.currentScript.hasAttribute('data-settings-only');
    var allowed = false, loaded = false, bar = null, pageChoice = null;

    window.dataLayer = window.dataLayer || [];
    // Pages call gtag() for events. Before consent the events are dropped, not saved up.
    window.gtag = function () { if (allowed) window.dataLayer.push(arguments); };

    function readChoice() {
        try {
            var saved = JSON.parse(localStorage.getItem(KEY));
            if (saved && (saved.choice === 'yes' || saved.choice === 'no') && Date.now() - saved.at < ASK_AGAIN_AFTER) return saved.choice;
        } catch (e) {}
        return pageChoice;
    }
    function saveChoice(choice) {
        pageChoice = choice;
        try { localStorage.setItem(KEY, JSON.stringify({ choice: choice, at: Date.now() })); } catch (e) {}
    }
    function startAnalytics() {
        if (settingsOnly) return;
        allowed = true;
        window['ga-disable-' + GA_ID] = false;
        if (loaded) return;
        loaded = true;
        gtag('js', new Date());
        gtag('config', GA_ID);
        var s = document.createElement('script');
        s.async = true;
        s.src = 'https://www.googletagmanager.com/gtag/js?id=' + GA_ID;
        document.head.appendChild(s);
    }
    function stopAnalytics() {
        allowed = false;
        window['ga-disable-' + GA_ID] = true;
        var host = location.hostname.split('.');
        document.cookie.split(';').forEach(function (c) {
            var name = c.split('=')[0].trim();
            if (!/^_ga(_|$)/.test(name)) return;
            var gone = name + '=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
            document.cookie = gone;
            for (var i = 0; i < host.length - 1; i++) document.cookie = gone + '; domain=.' + host.slice(i).join('.');
        });
    }

    var CSS = '.cookie-bar{position:fixed;left:0;right:0;bottom:0;z-index:900;box-sizing:border-box;padding:14px max(20px,env(safe-area-inset-right)) calc(14px + env(safe-area-inset-bottom)) max(20px,env(safe-area-inset-left));background:#fff;color:#000;border-top:2px solid #000;font-size:16px;line-height:1.45}' +
        '.cookie-bar *{box-sizing:border-box}' +
        '.cookie-in{max-width:1104px;margin:0 auto;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px 32px}' +
        '.cookie-in p{margin:0;flex:1 1 280px;min-width:0;max-width:44em;color:#000;font-size:16px}' +
        '.cookie-in a{color:#0A5BB5;text-decoration:underline;text-underline-offset:3px}' +
        '.cookie-btns{display:flex;gap:10px;flex:0 1 auto}' +
        '.cookie-btns button{min-height:44px;padding:9px 22px;font:inherit;font-weight:700;border:2px solid #000;border-radius:0;background:#fff;color:#000;cursor:pointer;white-space:nowrap}' +
        '.cookie-btns button:hover{background:#000;color:#fff}' +
        '.cookie-bar :focus-visible{outline:3px solid #0A5BB5;outline-offset:2px}' +
        '@media(max-width:560px){.cookie-btns{width:100%}.cookie-btns button{flex:1 1 0}}' +
        '@media print{.cookie-bar{display:none}}';

    // Keeps the end of the page, and anything reached with the keyboard, clear of the bar.
    function makeRoom() {
        var h = bar ? bar.offsetHeight + 'px' : '';
        document.body.style.paddingBottom = h;
        document.documentElement.style.scrollPaddingBottom = h;
    }
    function closeBar() {
        if (!bar) return;
        bar.remove(); bar = null; makeRoom();
        window.removeEventListener('resize', makeRoom);
    }
    function choose(choice, opener) {
        saveChoice(choice);
        if (choice === 'yes') startAnalytics(); else stopAnalytics();
        closeBar();
        showStatus();
        if (opener) opener.focus();
    }
    function openBar(opener) {
        if (!bar) {
            if (!document.getElementById('cookie-css')) {
                var st = document.createElement('style'); st.id = 'cookie-css'; st.textContent = CSS; document.head.appendChild(st);
            }
            bar = document.createElement('section');
            bar.className = 'cookie-bar';
            bar.setAttribute('aria-label', 'Cookie choice');
            bar.innerHTML = '<div class="cookie-in"><p>Can we use Google Analytics cookies to see how people use this site? <a href="/privacy.html#cookies">Privacy Policy</a></p>' +
                '<div class="cookie-btns"><button type="button" data-c="no">No thanks</button><button type="button" data-c="yes">Accept</button></div></div>';
            bar.addEventListener('click', function (e) {
                var c = e.target.getAttribute('data-c');
                if (c) choose(c, opener);
            });
            document.body.appendChild(bar);
            makeRoom();
            window.addEventListener('resize', makeRoom);
        }
        if (opener) bar.querySelector('button').focus();
    }
    function showStatus() {
        var c = readChoice();
        document.querySelectorAll('[data-cookie-status]').forEach(function (el) {
            el.textContent = c === 'yes' ? 'You have accepted analytics cookies.' : c === 'no' ? 'You have said no to analytics cookies.' : 'You have not chosen yet, so analytics cookies are off.';
        });
    }

    var choice = readChoice();
    if (choice === 'yes') startAnalytics();

    function ready() {
        document.querySelectorAll('[data-cookie-choices]').forEach(function (b) {
            b.hidden = false;
            b.addEventListener('click', function () { openBar(b); });
        });
        showStatus();
        if (!choice && !settingsOnly) openBar();
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready); else ready();
})();
