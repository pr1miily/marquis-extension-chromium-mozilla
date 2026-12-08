// Self-test for scripts/tool_registry.js (the one tool list of the popup and the Command Center dock):
//   node tests/tool_registry.selftest.js
// Checks the registry against what it drives: popup sections, dock widgets, icon fonts, notification sources,
// and that the Firefox event page and the dock injection load it before the files that read it.
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const ctx = vm.createContext({});
vm.runInContext(read('scripts/tool_registry.js') + read('scripts/notify_sources.js') + '\nthis.T = MarquisTools; this.N = MarquisNotifySources;', ctx);
const { T, N } = ctx;
let failed = 0;
const check = (name, ok, got) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  got: ${JSON.stringify(got)}`}`); if (!ok) failed++; };
const dupes = (a) => a.filter((x, i) => a.indexOf(x) !== i);

const ids = T.list.map(t => t.id);
const dockTools = T.list.filter(t => t.dock);
check('tool ids are unique', !dupes(ids).length, dupes(ids));
check('tool names are unique', !dupes(T.list.map(t => t.name)).length, dupes(T.list.map(t => t.name)));
check('dock ids are unique', !dupes(dockTools.map(t => t.dock.id)).length, dupes(dockTools.map(t => t.dock.id)));
check('every tool has name, icon, colour and description', T.list.every(t => t.name && t.icon && t.color && t.description), T.list.filter(t => !(t.name && t.icon && t.color && t.description)).map(t => t.id));

// Popup: every entry opens a section (template or pre-rendered div) in Marquis.html.
const html = read('Marquis.html');
const sectionId = (id) => (id === 'worldTime' ? 'worldTimeSection' : id); // script.js SECTION_ID_MAP
const missing = ids.filter(id => !html.includes(`id="tmpl_${sectionId(id)}"`) && !html.includes(`id="${sectionId(id)}"`));
check('every tool opens a popup section', !missing.length, missing);
check('#menuSelector has no hand-written options (built from the registry)', /id="menuSelector"[^>]*><\/select>/.test(html));
const order = (f) => [...html.matchAll(/<script src="([^"]+)"/g)].map(m => m[1]).indexOf(f);
check('registry loads before notify_sources.js, script.js and favorites.js',
    order('scripts/tool_registry.js') >= 0 && ['scripts/notify_sources.js', 'script.js', 'scripts/favorites.js'].every(f => order('scripts/tool_registry.js') < order(f)));

// Popup picker built from the registry.
const el = (tag) => ({ tag, children: [], dataset: {}, append(...c) { this.children.push(...c); }, ownerDocument: doc });
const doc = { createElement: el };
const select = el('select');
T.renderMenu(select);
const groups = select.children.filter(c => c.tag === 'optgroup').map(g => g.label);
const options = select.children.flatMap(c => (c.tag === 'optgroup' ? c.children : [c]));
check('picker lists every tool once, in registry order', JSON.stringify(options.map(o => o.value)) === JSON.stringify(ids), options.map(o => o.value));
check('picker groups by category', JSON.stringify(groups) === JSON.stringify(['Productivity', 'Web & Media Tools']), groups);
check('picker options carry icon, colour and description', options.every(o => o.dataset.icon.startsWith('bi bi-') && o.dataset.color && o.title));
check('header tools stay hidden in the picker', options.filter(o => o.hidden).map(o => o.value).join() === 'shieldSection,downloadsSection');
check('Home is selected first', select.value === 'homeSection', select.value);

// Dock: defaults cover every dock tool, each has a widget and a glyph in the dock's icon map.
const dock = read('scripts/inject_dock.js');
const defaults = T.dockDefaults();
check('dock defaults list every dock tool once', defaults.length === dockTools.length && !dupes(defaults.map(d => d.id)).length, defaults.map(d => d.id));
check('dock defaults keep the stored shape { id, icon, color, title, enabled }',
    defaults.every(d => JSON.stringify(Object.keys(d)) === JSON.stringify(['id', 'icon', 'color', 'title', 'enabled'])));
const widgets = (dock.match(/const widgetsById = \{([\s\S]*?)\};/) || [])[1] || '';
check('every dock tool has a widget', defaults.every(d => new RegExp(`\\b${d.id}:`).test(widgets)), defaults.map(d => d.id));
const glyphs = (dock.match(/const BI = \{([\s\S]*?)\};/) || [])[1] || '';
check('every dock icon has a glyph in the dock font map', defaults.every(d => glyphs.includes(`'${d.icon}'`)), defaults.filter(d => !glyphs.includes(`'${d.icon}'`)).map(d => d.icon));
check('the dock reads its defaults from the registry', /const defaultTools = MarquisTools\.dockDefaults\(\);/.test(dock));
check('dock "open in Marquis" maps through the registry', T.byDock('qa')?.id === 'qadevSection' && /MarquisTools\.byDock\(request\.tool\)/.test(read('background.js')));

// Icons exist in the popup's Bootstrap Icons font.
const css = read('styles/bootstrap-icons.css');
const noGlyph = T.list.filter(t => !css.includes(`.bi-${t.icon}::before`)).map(t => t.icon);
check('every popup icon exists in bootstrap-icons.css', !noGlyph.length, noGlyph);

// Notifications name tools as the registry does.
check('notification sources use registry names', N.kanban.label === T.get('kanbanSection').name && N.downloads.label === 'My Downloads' && N.tasks.icon === 'journal-text');

// Load order wherever the registry is read.
const bg = read('background.js');
check('service worker imports the registry before notify_sources.js', /importScripts\('\/scripts\/tool_registry\.js', '\/scripts\/notify_sources\.js'/.test(bg));
const dockFiles = JSON.parse((bg.match(/const DOCK_FILES = (\[[^\]]*\])/) || [])[1].replace(/'/g, '"'));
check('dock injection loads the registry before inject_dock.js', dockFiles.indexOf('scripts/tool_registry.js') >= 0 && dockFiles.indexOf('scripts/tool_registry.js') < dockFiles.indexOf('scripts/inject_dock.js'), dockFiles);
const ff = JSON.parse(read('platform/firefox/manifest.json')).background.scripts;
check('Firefox event page loads the registry before notify_sources.js', ff.indexOf('scripts/tool_registry.js') >= 0 && ff.indexOf('scripts/tool_registry.js') < ff.indexOf('scripts/notify_sources.js'), ff);

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exitCode = failed ? 1 : 0;
