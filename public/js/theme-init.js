// Setzt hell/dunkel vor dem ersten Zeichnen, damit die Seite nicht kurz in der falschen Darstellung erscheint.
(function () {
  var theme = null;
  try {
    theme = localStorage.getItem('uk.theme');
  } catch (e) {
    /* Speicher nicht verfügbar */
  }
  if (theme !== 'light' && theme !== 'dark') {
    theme = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  document.documentElement.setAttribute('data-theme', theme);
})();
