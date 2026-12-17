// Runs before the page is drawn, so a chosen theme never flashes the other one first.
// 'light' or 'dark' is the person's own choice; nothing stored means "follow the system".
(function () {
  try {
    var t = localStorage.getItem('hi_theme');
    if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t);
  } catch (e) {}
})();
