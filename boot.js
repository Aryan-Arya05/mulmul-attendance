// Runs before the page paints: follows the phone's light/dark setting, and refuses to load inside another site.
if (window.top !== window.self) { document.documentElement.style.display = 'none'; }
document.documentElement.dataset.theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
