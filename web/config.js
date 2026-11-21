// Public configuration for the browser. The publishable key is designed to be
// public: it only reaches what Row Level Security and the function grants allow.
// If you change the Supabase project, also update the Content-Security-Policy
// <meta> tag in index.html and portal.html.
window.NADIMU_CONFIG = {
  supabaseUrl: 'https://ixgsinijcbzwnahocupt.supabase.co',
  supabaseKey: 'sb_publishable_Ff4KIR-JwVsM2R8zhQgMVA_5tbtGv3Y',
  // Base URL printed in QR codes. Leave null to use the site this page is served from.
  portalBaseUrl: null,
  // Look of the app. To switch, change this one word, then commit (GitHub
  // checks and publishes it): 'lapangan' (field style), 'rujukan' (Musemind
  // style) or 'asal' (the original look). Preview without changing it: add
  // ?tema=rujukan to the app's address. See docs/DEPLOY.md, "Tukar tema".
  theme: 'lapangan',
  appVersion: '1.2.1'
};
