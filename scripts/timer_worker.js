// Timers for Marquis pages that work in a background tab (Site Grabber): browsers slow down a hidden page's own
// timers to one a second, later one a minute, but not a worker's. { id, ms } -> { id } after ms.
onmessage = (e) => setTimeout(() => postMessage(e.data), e.data.ms);
