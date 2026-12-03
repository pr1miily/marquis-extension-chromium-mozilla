// Old address of the Site Grabber (bookmarks and links from earlier versions): it is a section of the Download Manager.
const start = new URLSearchParams(location.search).get('url'), old = location.hash.slice(1);
location.replace(`download_manager.html#site-${start ? `crawl=${encodeURIComponent(start)}` : /^run=\w+$|^(files|projects)$/.test(old) ? old : 'crawl'}`);
