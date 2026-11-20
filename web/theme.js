// Picks the visual theme before the page is drawn (loaded right after config.js).
//   - normally from web/config.js: theme: 'rujukan' | 'lapangan' | 'asal'
//   - for a one-off preview, add ?tema=lapangan (or rujukan, asal) to the address;
//     nothing is saved, so the next visit uses config.js again.
(function () {
  var THEMES = ['asal', 'rujukan', 'lapangan'];
  var theme = (window.NADIMU_CONFIG && window.NADIMU_CONFIG.theme) || 'asal';
  try {
    var preview = new URLSearchParams(window.location.search).get('tema');
    if (preview && THEMES.indexOf(preview) !== -1) theme = preview;
  } catch (e) { /* old browser: keep the configured theme */ }
  if (THEMES.indexOf(theme) === -1) theme = 'asal';
  document.documentElement.setAttribute('data-theme', theme);
})();
