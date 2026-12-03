// Runs before the page paints: uses Light or Dark if this person picked one with the Theme button, otherwise follows
// the phone's setting. Also refuses to load inside another site.
if (window.top !== window.self) { document.documentElement.style.display = 'none'; }
var themeChoice = null; try { themeChoice = localStorage.getItem('theme'); } catch (e) {}
if (themeChoice !== 'light' && themeChoice !== 'dark') themeChoice = 'auto';
document.documentElement.dataset.theme = themeChoice !== 'auto' ? themeChoice : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
