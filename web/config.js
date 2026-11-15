// Public configuration for the browser. The publishable key is designed to be
// public: it only reaches what Row Level Security and the function grants allow.
// If you change the Supabase project, also update the Content-Security-Policy
// <meta> tag in index.html and portal.html.
window.NADIMU_CONFIG = {
  supabaseUrl: 'https://qldevnjpedrjicqihzcu.supabase.co',
  supabaseKey: 'sb_publishable_vWytI_-A6GGx3eYIDu9eFA__I1NSUBV',
  // Base URL printed in QR codes. Leave null to use the site this page is served from.
  portalBaseUrl: null,
  appVersion: '1.0.0'
};
