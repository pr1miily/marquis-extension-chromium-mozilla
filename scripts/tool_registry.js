// The one Marquis tool registry. Every list of tools is built from it:
//   popup (Marquis.html)      the #menuSelector picker, Home, search and the tools window (script.js reads the picker)
//   Command Center dock       the dock buttons and its "Manage tools" list (inject_dock.js), injected with this file
//   background.js             dock "open in Marquis" -> popup section; notification labels (notify_sources.js)
// Ids are the keys already in storage, so nothing is migrated:
//   id        option value of #menuSelector = local.toolHistory key; favorites store the section id (sectionId())
//   dock.id   widget id in local.dockToolsConfig and local.activeMarquisWidget
// Fields:
//   name         full name, used everywhere a tool is named (the dock may show dock.title, a shorter label)
//   category     picker group; '' = ungrouped
//   icon, color  Bootstrap Icons name and tool colour (popup tile, dock button, notifications)
//   description  one line; searched by Home and the tools window, shown as the tooltip
//   hidden       opened from the header, so the picker lists it only for search and favorites
//   page         extension page that shows the tool full-size
//   permissions  optional permissions it asks for when a feature needs them (the rest are in the manifest)
//   dock         { id, title, enabled, icon? } when the tool has a Command Center widget; enabled = on by default
// Licensing: tools are free. The Command Center dock as a whole needs Pro (scripts/command_center.js checks it).
// Assigned to globalThis instead of declared with const so that injecting it twice does not throw.
globalThis.MarquisTools = globalThis.MarquisTools || (() => {
    const PRODUCTIVITY = 'Productivity', WEB = 'Web & Media Tools';
    const list = [
        { id: 'homeSection', name: 'Home', category: '', icon: 'house-door-fill', color: 'var(--mq-accent)', description: 'Recent tools, favorites and search' },
        { id: 'favoritesSection', name: 'My Favorites', category: '', icon: 'star-fill', color: '#eab308', description: 'The tools you pinned with the star' },
        { id: 'shieldSection', name: 'Marquis Shield', category: '', hidden: true, icon: 'shield-check', color: '#10b981', page: 'shield.html',
            permissions: ['declarativeNetRequestFeedback', 'contentSettings', 'privacy', 'browsingData'],
            description: 'Blocks ads and trackers and shows which services each site contacts' },
        { id: 'downloadsSection', name: 'My Downloads', category: '', hidden: true, icon: 'download', color: '#0ea5e9', page: 'download_manager.html',
            permissions: ['downloads', 'downloads.open', 'nativeMessaging'],
            description: 'Download manager: queue, pause, resume and save page videos' },

        { id: 'kanbanSection', name: 'Kanban Board', category: PRODUCTIVITY, icon: 'trello', color: '#8b5cf6', page: 'kanban_fullscreen.html',
            description: 'Boards and cards with due dates and reminders', dock: { id: 'kanban', title: 'Task Inbox', enabled: true } },
        { id: 'workspaceSection', name: 'Workspace Manager', category: PRODUCTIVITY, icon: 'collection-fill', color: '#94a3b8', page: 'workspace_fullscreen.html',
            description: 'Save and reopen sets of tabs' },
        { id: 'focusSection', name: 'Focus Mode & Blocker', category: PRODUCTIVITY, icon: 'stopwatch', color: '#4f46e5',
            description: 'Focus timer that blocks distracting sites while it runs', dock: { id: 'focus', title: 'Focus Timer', enabled: false } },
        { id: 'stickyNotesSection', name: 'Notes & Tasks', category: PRODUCTIVITY, icon: 'journal-text', color: '#eab308',
            description: 'Quick notes and to-do lists', dock: { id: 'sticky', title: 'Smart Note', enabled: true } },
        { id: 'diffCheckerSection', name: 'Diff Checker', category: PRODUCTIVITY, icon: 'file-diff', color: '#f97316', page: 'diffWindow.html',
            description: 'Compare two texts side by side' },
        { id: 'weatherSection', name: 'Weather Center', category: PRODUCTIVITY, icon: 'cloud-sun-fill', color: '#38bdf8',
            description: 'Current weather and forecast for a city', dock: { id: 'weather', title: 'Weather', enabled: false } },
        { id: 'languageCodeSection', name: 'ISO Language Codes', category: PRODUCTIVITY, icon: 'translate', color: '#14b8a6',
            description: 'Look up language and locale codes', dock: { id: 'lang', title: 'Locale Tools', enabled: false } },
        { id: 'worldTime', name: 'World Time', category: PRODUCTIVITY, icon: 'clock-history', color: '#3b82f6',
            description: 'Clocks for other cities and time-zone conversion' },
        { id: 'dictionarySection', name: 'Dictionary & Thesaurus', category: PRODUCTIVITY, icon: 'book-half', color: '#a855f7',
            description: 'Definitions and synonyms', dock: { id: 'dict', title: 'Dictionary', enabled: true } },
        { id: 'fpSection', name: 'Screen Capture & Recorder', category: PRODUCTIVITY, icon: 'camera-reels-fill', color: '#ef4444',
            description: 'Screenshots of a page or an area, and screen recording', dock: { id: 'fp', title: 'Capture & Record', enabled: true } },

        { id: 'qadevSection', name: 'QA Testing Hub', category: WEB, icon: 'bug-fill', color: '#f43f5e',
            description: 'Testing tools for the page in the current tab', dock: { id: 'qa', title: 'QA Tool', enabled: true } },
        { id: 'cssInspectorSection', name: 'CSS Inspector', category: WEB, icon: 'filetype-css', color: '#d946ef',
            description: 'Inspect the styles of any element on a page' },
        { id: 'seoSection', name: 'SEO Spider & Audit', category: WEB, icon: 'search-heart', color: '#84cc16', page: 'seo_spider.html',
            description: 'Audit a page for search engines and crawl a site', dock: { id: 'seo', title: 'SEO Audit', enabled: true } },
        { id: 'buoSection', name: 'Bulk URL Opener', category: WEB, icon: 'rocket-takeoff-fill', color: '#06b6d4', page: 'bulk_url_tools.html',
            description: 'Open, clean and manage lists of links', dock: { id: 'bulk', title: 'Bulk URL', enabled: true } },
        { id: 'toolkitSection', name: 'Developer Toolkit (Converters, Calc)', category: WEB, icon: 'tools', color: '#8b5cf6',
            description: 'Converters, encoders and calculators', dock: { id: 'calc', title: 'Calculator', enabled: false, icon: 'calculator' } },
        { id: 'extractSection', name: 'Text Extractor (OCR/PDF)', category: WEB, icon: 'file-earmark-text', color: '#334155',
            description: 'Pull the text out of images and PDFs' },
        { id: 'highlighterSection', name: 'Multi-Highlighter', category: WEB, icon: 'pen-fill', color: '#eab308',
            description: 'Highlight several words on a page in different colours', dock: { id: 'hl', title: 'Highlighter', enabled: true } },
        { id: 'designSection', name: 'Design & Color Picker', category: WEB, icon: 'palette-fill', color: '#ec4899',
            description: 'Pick colours from a page and build palettes' },
        { id: 'webPaintSection', name: 'Web Paint & Draw', category: WEB, icon: 'brush-fill', color: '#e83e8c',
            description: 'Draw and write on top of a page' },
        { id: 'imageCompressorSection', name: 'Image Compressor', category: WEB, icon: 'file-zip-fill', color: '#8b5cf6',
            description: 'Make images smaller without leaving the browser' },
        { id: 'speedTestSection', name: 'Internet Speed Test', category: WEB, icon: 'speedometer2', color: '#8b5cf6',
            description: 'Measure the speed of your connection' },

        { id: 'suggestionsSection', name: 'Suggestions', category: '', icon: 'lightbulb', color: '#eab308', description: 'Send an idea or report a problem' },
    ].map(t => Object.freeze({ ...t, dock: t.dock && Object.freeze({ icon: t.icon, ...t.dock }) }));

    // Command Center buttons in their default order (the user's order is kept in local.dockToolsConfig).
    const DOCK_ORDER = ['sticky', 'bulk', 'fp', 'kanban', 'qa', 'seo', 'dict', 'hl', 'lang', 'focus', 'calc', 'weather'];
    const byDock = new Map(list.filter(t => t.dock).map(t => [t.dock.id, t]));

    // Fills the popup's <select id="menuSelector">: one <optgroup> per category, ungrouped tools as loose options.
    function renderMenu(select) {
        const doc = select.ownerDocument;
        let group = null;
        for (const t of list) {
            const o = doc.createElement('option');
            o.value = t.id;
            o.textContent = t.name;
            o.title = t.description;
            o.dataset.icon = `bi bi-${t.icon}`;
            o.dataset.color = t.color;
            o.hidden = !!t.hidden;
            if (!t.category) { group = null; select.append(o); continue; }
            if (!group || group.label !== t.category) {
                group = doc.createElement('optgroup');
                group.label = t.category;
                select.append(group);
            }
            group.append(o);
        }
        select.value = list[0].id;
    }

    // The popup builds its picker as soon as this runs (a deferred script before favorites.js and script.js).
    if (typeof document !== 'undefined' && /^(chrome|moz)-extension:$/.test(location.protocol)) {
        const select = document.getElementById('menuSelector');
        if (select && !select.options.length) renderMenu(select);
    }

    return Object.freeze({
        list: Object.freeze(list),
        get: (id) => list.find(t => t.id === id) || null,
        byDock: (dockId) => byDock.get(dockId) || null,
        // Command Center defaults in dock order, in the shape inject_dock.js stores: { id, icon, color, title, enabled }.
        dockDefaults: () => DOCK_ORDER.map(id => {
            const { dock, color } = byDock.get(id);
            return { id, icon: dock.icon, color, title: dock.title, enabled: dock.enabled };
        }),
        renderMenu,
    });
})();
