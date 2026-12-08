// Marquis notification sources, shared by background.js (importScripts) and the popup's Notifications panel.
// One entry per tool that can notify. Labels, icons and colours come from the tool registry
// (scripts/tool_registry.js, loaded first), so the in-app list, device pop-ups and the rest of Marquis name each tool the same way.
//   reminder: true  the tool sends due-date reminders (they may get through Do Not Disturb when allowed)
//   open:           extension page a click on its device notification opens
const MarquisNotifySources = (() => {
    const tool = (id, extra) => {
        const { name, icon, color } = MarquisTools.get(id);
        return { label: name, icon, color, ...extra };
    };
    return Object.freeze({
        kanban:    tool('kanbanSection', { reminder: true, open: 'kanban_fullscreen.html' }),
        tasks:     tool('stickyNotesSection', { reminder: true }),
        focus:     tool('focusSection'),
        keepawake: { label: 'Keep Awake', icon: 'cup-hot-fill', color: '#f59e0b' }, // header switch, not a tool
        capture:   tool('fpSection'),
        workspace: tool('workspaceSection'),
        bulk:      tool('buoSection'),
        seo:       tool('seoSection'),
        downloads: tool('downloadsSection', { open: 'download_manager.html' }),
        marquis:   { label: 'Marquis', icon: 'bell-fill', color: '#64748b' } // fallback for older or unknown entries
    });
})();
