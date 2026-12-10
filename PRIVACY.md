# Marquis of Meow'An: Privacy Policy

_Effective: December 10, 2026._ This is the same policy shown inside the extension (popup footer → Privacy Policy).

## 1. Marquis's Vow of Discretion

Your data is yours alone. Marquis works inside your browser and has no server of its own. It does not
collect your browsing history or your tool data. A few tools need an outside service to do their job; each is
listed below with exactly what it receives.

## 2. Where Your Data Lives

Workspaces, kanban boards, notes, tasks, favorites, palettes and settings are kept in your browser's extension
storage (`chrome.storage.local`). Screenshots and screen recordings are kept in the extension's own database on
this device (IndexedDB). Your theme, weather unit and license key are kept in `chrome.storage.sync`, so your
browser's sync (Chrome Sync with a Google account, or Firefox Sync with a Mozilla account) copies them when sync
for extensions or add-ons is on. Uninstalling the extension deletes its local data.

Marquis Shield's settings, your own filters and your filter-list subscriptions are kept the same way. Shield's
built-in filter lists ship inside the extension, and your browser applies them on this device: Shield does not
send the pages you visit or what it blocks anywhere. Shield's statistics are counts kept on this device for 90
days (by day, category, site name and blocked host name, never full page addresses); you can reset them. The
Inspector's list of blocked requests for a tab, and its count per host, live only until that tab loads another page
or the browser closes. The company or service behind a blocked host is looked up on this device, in a list that
ships with the extension; Shield does not resolve host names or ask any online service about them.

Shield's Privacy settings use the browser itself, and each one asks for its permission only when you turn it on:
page JavaScript and per-site cookie settings ("contentSettings", Chrome-based browsers), the browser's cookie
policy and Firefox's fingerprinting resistance ("privacy"), and "Forget me when I close this site"
("browsingData"). For a site you mark Forget me, Shield remembers only that site's host names until its data is
cleared, and asks the browser to delete that site's cookies and storage after its last tab closes (never while a
tab of the same domain is open, never after you turn Forget me off, and not while Shield is off); it never deletes
passwords, history, downloads, private-window data or other sites' data. Blocks in private windows are never added
to the statistics. The toolbar count lives only in the browser session. A contact address you save for broken-site
reports stays on this device; Shield never sends reports: it writes the text for you to read, copy and send
yourself.

My Downloads keeps its records in the extension's own database on this device: file names, addresses (with
sign-in tokens and signatures removed once a download ends), sizes, dates, site names, categories, queues, saved
website scans and download counts by day (90 days); if you set a download limit, also the number of bytes
downloaded per minute (one day). It never stores file contents, cookies or passwords. Files are
saved by your browser or, if you install it, by the Marquis Download Engine on this computer. Its permissions are
asked for only when you use it: "downloads" (manage downloads), "downloads.open" (open a finished file from
My Downloads) and "nativeMessaging" (talk to the engine on this computer). Pages are read for links, files or
media only when you ask (right-click, Find Website Files, Videos & Audio), and private-window downloads are never captured. The
video control (on by default, off in Settings) notices in the page itself when your pointer is on a video; nothing about
the page is stored or sent until you click it.
A site or proxy password, or a request header, you type for the engine (Basic or Digest sign-in, proxy sign-in) is handed to the engine and
kept only in its memory: neither the extension nor the engine writes it to disk, history or logs. The engine's own list
of downloads keeps addresses with secrets removed once a download ends. The optional virus scan uses Microsoft
Defender on this computer, and the optional FFmpeg is a program you install yourself; Marquis runs it only to join a
video and its audio, on this computer.

## 3. Third-Party Couriers

These services are contacted only when you use the tool named:

- **Weather**: *open-meteo.com* receives the city you search or, if you choose GPS, your coordinates. The radar
  map loads from *windy.com* with those coordinates.
- **Text Extractor**: *ocr.space* receives the image or PDF you choose to read.
- **Dictionary**: *dictionaryapi.dev* and *datamuse.com* receive the word you look up or type.
- **Device Simulator**: Google PageSpeed Insights receives the page address you analyze (with your own API key,
  if you add one).
- **SEO Audit**: Google's favicon service receives the domain of the page you audit.
- **License**: *gumroad.com* receives your license key when you activate or re-check it.
- **Feedback**: *web3forms.com* receives your message, your email if you give it, your browser's user agent and
  the extension version. In Firefox the user agent and version are sent only if you allow Marquis "technical and
  interaction data" (when you install it, or later in `about:addons`).
- **SEO Spider**: only the website you enter is crawled, by your browser, as a signed-out visitor (no cookies),
  and robots.txt is always followed; like any visit, the site sees your IP address.
- **Support**: the *ko-fi.com* page loads only when you open "A bowl of milk?".
- **Marquis Shield subscriptions**: only if you add a filter-list address yourself, Shield downloads that list
  from the address you entered, when you add it and once a day. The request carries no cookies and no data of
  yours; like any download, the site sees your IP address. Built-in lists are never downloaded.
- **My Downloads**: only the websites whose files you download, or that you scan for files, videos or audio, are
  contacted, by your browser or by the engine on this computer. Before a download starts, Marquis may ask that site
  for the file's size and type once, read the last part of a ZIP file to list its contents (when you ask), or read a
  stream's playlist to show its qualities (when you ask). Website scans (including an offline copy and a scan you
  scheduled) and these checks send no cookies, and scans follow robots.txt; like any download, the site sees
  your IP address. A proxy you set for the engine sees the engine's downloads.

Tools that read a web page (SEO, QA, highlighter) do that work inside your browser.
After uninstalling, the browser opens a short feedback page (pr1miily.github.io). It sends nothing by itself:
only if you fill in the form and press Send does web3forms.com receive what you typed.

## 4. Analytics & Tracking

Marquis uses no trackers, no analytics and no telemetry. Your workflow remains entirely undisturbed and
unmonitored.

## 5. What the Browser Stores Are Told

The stores ask every extension which kinds of data leave the browser. Marquis answers from the list above, and only
for data that leaves the browser because you used a tool; it never sells data, uses it for advertising or credit
decisions, or uses it for anything but the tool you used.

Firefox (shown when you install Marquis):

- Authentication information: your license key (Gumroad); a site or proxy password you type for the Download
  Engine goes only to the engine on this computer.
- Personally identifying information: the email address you may add to feedback.
- Personal communications: your feedback message.
- Location: the weather city or GPS coordinates.
- Browsing activity: the page address you analyze with PageSpeed, the domain whose icon the SEO Audit shows, and
  the download addresses handed to the Download Engine on this computer.
- Website content: the image or PDF you send to the Text Extractor (for example a capture of a page).
- Search terms: the word you look up in the Dictionary and the place you search in Weather.
- Technical and interaction data (optional, off unless you allow it): your browser's user agent and the
  extension version, with feedback.

Chrome Web Store: personally identifiable information (feedback email), authentication information (license key),
personal communications (feedback message), location (weather), web history (the page address for PageSpeed and the
domain for the SEO Audit icon) and website content (Text Extractor images and PDFs). Health, financial and payment
information and user activity are not collected. The Chrome Web Store has no category for search words; they are
listed above.

## Contact

Questions about this policy: use the feedback form in the extension (Suggestions).
