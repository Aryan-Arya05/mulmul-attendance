// Mulmul Attendance service worker. It only makes the app installable on the home screen; nothing is cached,
// so the app always loads the latest version and attendance always needs a live connection.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
