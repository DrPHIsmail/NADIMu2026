// Builds src/themes.generated.css: one set of CSS variables per visual theme.
//
//   asal      the original look (Tailwind's own colours, system font)
//   rujukan   "Musemind" style: warm canvas, white cards, serif headings
//   lapangan  field style: paper and ink, signal yellow, Atkinson Hyperlegible
//
// The markup keeps using ordinary Tailwind classes (bg-teal-700, text-rose-600 …).
// tailwind.config.js points those colour names at the variables below, so a theme
// changes every colour without touching the HTML. The theme in use comes from
// web/config.js (`theme`), see web/theme.js.
//
// Run by `npm run build:css`. Fails if a theme breaks the contrast rules below.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const tw = require('tailwindcss/colors');

const FAMILIES = ['slate', 'stone', 'teal', 'emerald', 'rose', 'amber', 'sky', 'blue', 'indigo', 'purple'];
const SHADES = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];

// ---- colour maths (OKLCH <-> sRGB) -------------------------------------------
const hexToRgb = (h) => { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const toLin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const fromLin = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
function hexToOklch(hex) {
  const [r, g, b] = hexToRgb(hex).map(toLin);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(A, B), ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360];
}
function oklchToLinear(L, C, H) {
  const h = (H * Math.PI) / 180; const a = C * Math.cos(h); const b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}
function oklchToHex(L, C, H) {
  let c = C;
  for (let i = 0; i < 60; i++) {
    const lin = oklchToLinear(L, c, H);
    if (lin.every((v) => v >= -0.0001 && v <= 1.0001)) {
      return '#' + lin.map((v) => Math.round(Math.min(1, Math.max(0, fromLin(v))) * 255).toString(16).padStart(2, '0')).join('');
    }
    c *= 0.93; // pull chroma in until the colour fits in sRGB
  }
  throw new Error(`cannot fit oklch(${L} ${C} ${H}) in sRGB`);
}
const lum = (hex) => { const [r, g, b] = hexToRgb(hex).map(toLin); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

// A full 50–950 ramp from one brand colour: hue and chroma from the brand
// colour, lightness from a fixed ladder (similar to Tailwind's). `exact` pins
// chosen shades to exact brand colours.
const L_LADDER = { 50: 0.975, 100: 0.945, 200: 0.895, 300: 0.83, 400: 0.745, 500: 0.66, 600: 0.565, 700: 0.49, 800: 0.42, 900: 0.365, 950: 0.27 };
const C_SHAPE = { 50: 0.14, 100: 0.28, 200: 0.5, 300: 0.75, 400: 0.92, 500: 1, 600: 0.95, 700: 0.85, 800: 0.72, 900: 0.6, 950: 0.45 };
function ramp(brand, exact = {}) {
  const [, C, H] = hexToOklch(brand);
  const make = (s, L) => exact[s] || oklchToHex(L, Math.min(C, 0.2) * C_SHAPE[s], H);
  const out = {};
  for (const s of SHADES) out[s] = make(s, L_LADDER[s]);
  // Shade 600 carries white text (buttons, badges). Greenish and cyan hues are
  // brighter at the same lightness, so darken 600 until white reaches 4.6:1.
  for (let L = L_LADDER[600]; !exact[600] && contrast('#ffffff', out[600]) < 4.6 && L > 0.5; L -= 0.005) out[600] = make(600, L);
  return out;
}
const fixed = (list) => Object.fromEntries(SHADES.map((s, i) => [s, list[i]]));

// ---- themes --------------------------------------------------------------------
const SYSTEM = "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";
const MONO = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace";
const THEMES = {
  asal: {
    colors: Object.fromEntries(FAMILIES.map((f) => [f, tw[f]])),
    fonts: { sans: SYSTEM, display: SYSTEM, mono: MONO },
    radius: { DEFAULT: '0.25rem', md: '0.375rem', lg: '0.5rem', xl: '0.75rem', '2xl': '1rem', '3xl': '1.5rem' },
    shadow: {
      sm: '0 1px 2px 0 rgb(0 0 0 / 0.05)', DEFAULT: '0 1px 3px 0 rgb(0 0 0 / 0.1), 0 1px 2px -1px rgb(0 0 0 / 0.1)',
      md: '0 4px 6px -1px rgb(0 0 0 / 0.1), 0 2px 4px -2px rgb(0 0 0 / 0.1)', lg: '0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1)',
      xl: '0 20px 25px -5px rgb(0 0 0 / 0.1), 0 8px 10px -6px rgb(0 0 0 / 0.1)', '2xl': '0 25px 50px -12px rgb(0 0 0 / 0.25)'
    },
    border: tw.gray[200],
    chart: { lokaliti: '#94a3b8', dilawati: '#0f766e', tidak: '#f59e0b', s_dilawati: '#10b981', s_berkunci: '#f59e0b', s_kosong: '#94a3b8', s_enggan: '#e11d48', s_belum: '#cbd5e1', s_lot: '#78716c', text: '#666666', grid: 'rgba(0, 0, 0, 0.1)' }
  },
  rujukan: {
    colors: {
      slate: fixed(['#FAF8F5', '#F5F2EE', '#ECE7E0', '#DDD7CE', '#A9A49C', '#64615B', '#55534E', '#45433F', '#2D2B28', '#1E1D1B', '#141412']),
      // primary actions are ink (as in the reference); light shades are its teal tints
      teal: fixed(['#E8F7F4', '#D2F0EA', '#A9E3D9', '#74D3C4', '#3FC6B3', '#27A898', '#2E2D2A', '#141412', '#2E2D2A', '#0A5C52', '#073F38']),
      emerald: ramp('#27C5B1', { 400: '#27C5B1' }),
      rose: ramp('#F94D56', { 500: '#F94D56' }),
      // amber buttons carry dark text in this app, so 400–600 stay light
      amber: ramp('#FFA530', { 300: '#FFC46B', 400: '#FFB347', 500: '#FFA530', 600: '#F08F14' }),
      sky: ramp('#54C3E1', { 400: '#54C3E1' }),
      blue: ramp('#5956F1', { 600: '#5956F1' }),
      indigo: ramp('#5956F1', { 600: '#5956F1' }),
      purple: ramp('#B9A2FF', { 400: '#B9A2FF' })
    },
    fonts: { sans: `'Plus Jakarta Sans', ${SYSTEM}`, display: `'Instrument Serif', Georgia, 'Times New Roman', serif`, mono: MONO },
    radius: { DEFAULT: '0.375rem', md: '0.5rem', lg: '0.75rem', xl: '1rem', '2xl': '1.25rem', '3xl': '1.75rem' },
    shadow: {
      sm: '0 1px 2px 0 rgb(20 20 18 / 0.04)', DEFAULT: '0 1px 3px 0 rgb(20 20 18 / 0.06)',
      md: '0 4px 12px -4px rgb(20 20 18 / 0.08)', lg: '0 12px 24px -8px rgb(20 20 18 / 0.12)',
      xl: '0 20px 40px -12px rgb(20 20 18 / 0.16)', '2xl': '0 28px 56px -16px rgb(20 20 18 / 0.22)'
    },
    border: '#ECE7E0',
    chart: { lokaliti: '#D9D4CC', dilawati: '#27C5B1', tidak: '#FFA530', s_dilawati: '#27C5B1', s_berkunci: '#FFA530', s_kosong: '#B8B3AC', s_enggan: '#5956F1', s_belum: '#E2DED7', s_lot: '#8A857D', text: '#5C5A55', grid: 'rgba(20, 20, 18, 0.08)' }
  },
  lapangan: {
    colors: {
      slate: fixed(['#F8F6F1', '#F2EFE8', '#E6E1D6', '#D9D4C8', '#A39D8F', '#5A6664', '#4A5654', '#3A4846', '#26312F', '#1A2423', '#121C1B']),
      // primary actions are ink; the signal yellow lives in amber
      teal: fixed(['#EEF1EF', '#E1E7E4', '#C5D0CC', '#9EAEA9', '#70847F', '#4D625D', '#2A3836', '#121C1B', '#2A3836', '#0C1514', '#050A09']),
      emerald: ramp('#2F7D4F', { 600: '#2F7D4F' }),
      rose: ramp('#C2261E', { 600: '#C2261E' }),
      amber: ramp('#F2C230', { 400: '#F5CF55', 500: '#F2C230', 600: '#DDAA14' }),
      sky: ramp('#2C6E8A'),
      blue: ramp('#2C5A87', { 600: '#2C5A87' }),
      indigo: ramp('#2C5A87', { 600: '#2C5A87' }),
      purple: ramp('#7B4B7E', { 600: '#7B4B7E' })
    },
    fonts: { sans: `'Atkinson Hyperlegible Next', ${SYSTEM}`, display: `'Atkinson Hyperlegible Next', ${SYSTEM}`, mono: `'Atkinson Hyperlegible Mono', ${MONO}` },
    radius: { DEFAULT: '0.25rem', md: '0.375rem', lg: '0.5rem', xl: '0.625rem', '2xl': '0.75rem', '3xl': '1rem' },
    shadow: {
      sm: '0 0 #0000', DEFAULT: '0 0 #0000', md: '0 0 #0000',
      lg: '0 8px 24px -12px rgb(18 28 27 / 0.28)', xl: '0 12px 32px -14px rgb(18 28 27 / 0.3)', '2xl': '0 24px 48px -16px rgb(18 28 27 / 0.32)'
    },
    border: '#D9D4C8',
    chart: { lokaliti: '#B4AC9B', dilawati: '#2F7D4F', tidak: '#C98A12', s_dilawati: '#2F7D4F', s_berkunci: '#C98A12', s_kosong: '#8C918E', s_enggan: '#7B4B7E', s_belum: '#DCD6C9', s_lot: '#5E6A68', text: '#3A4846', grid: 'rgba(18, 28, 27, 0.1)' }
  }
};
THEMES.rujukan.colors.stone = THEMES.rujukan.colors.slate;
THEMES.lapangan.colors.stone = THEMES.lapangan.colors.slate;

// ---- contrast rules every theme must pass -----------------------------------------
// White text on 600+ buttons/badges, dark text (700/800/900) on 50/100 tints,
// secondary text (slate-500/600) on white and on the page background.
const problems = [];
for (const [name, t] of Object.entries(THEMES)) {
  if (name === 'asal') continue; // Tailwind's own palette, kept exactly as before
  const check = (fg, bg, min, what) => { const r = contrast(fg, bg); if (r < min) problems.push(`${name}: ${what} ${r.toFixed(2)}:1 < ${min}:1`); };
  for (const f of FAMILIES) {
    const c = t.colors[f];
    if (!['slate', 'stone', 'teal', 'amber'].includes(f)) check('#ffffff', c[600], 4.5, `white on ${f}-600`);
    check(c[700], c[50], 4.5, `${f}-700 on ${f}-50`);
    check(c[800], c[100], 4.5, `${f}-800 on ${f}-100`);
    check(c[900], c[100], 4.5, `${f}-900 on ${f}-100`);
  }
  check(t.colors.slate[500], '#ffffff', 4.5, 'slate-500 on white');
  // secondary text also sits on tinted panels (symptom list, priority cards …)
  for (const f of ['rose', 'amber', 'emerald', 'sky', 'indigo', 'purple', 'teal']) check(t.colors.slate[500], t.colors[f][100], 4.5, `slate-500 on ${f}-100`);
  check(t.colors.slate[600], t.colors.slate[100], 4.5, 'slate-600 on page background');
  check(t.colors.slate[950], t.colors.amber[500], 4.5, 'ink on amber-500 button');
  check(t.colors.slate[950], t.colors.amber[600], 4.5, 'ink on amber-600 (button hover)');
  check(t.colors.slate[950], t.colors.amber[400], 4.5, 'ink on amber-400 (demo banner)');
  check('#ffffff', t.colors.teal[700], 4.5, 'white on primary (teal-700)');
}
if (problems.length) { console.error('Theme contrast problems:\n  ' + problems.join('\n  ')); process.exit(1); }

// ---- output -----------------------------------------------------------------------
const ch = (hex) => hexToRgb(hex).join(' ');
function block(t) {
  const lines = [];
  for (const f of FAMILIES) for (const s of SHADES) lines.push(`--c-${f}-${s}: ${ch(t.colors[f][s])};`);
  lines.push(`--c-border: ${ch(t.border)};`);
  for (const [k, v] of Object.entries(t.fonts)) lines.push(`--font-${k}: ${v};`);
  for (const [k, v] of Object.entries(t.radius)) lines.push(`--r-${k}: ${v};`);
  for (const [k, v] of Object.entries(t.shadow)) lines.push(`--sh-${k}: ${v};`);
  for (const [k, v] of Object.entries(t.chart)) lines.push(`--chart-${k.replace('_', '-')}: ${v};`);
  return lines.map((l) => `  ${l}`).join('\n');
}
const css = `/* Generated by scripts/build-themes.mjs. Do not edit: change that script and run npm run build:css. */
:root,
:root[data-theme='asal'] {
${block(THEMES.asal)}
}
:root[data-theme='rujukan'] {
${block(THEMES.rujukan)}
}
:root[data-theme='lapangan'] {
${block(THEMES.lapangan)}
}
`;
const out = path.resolve('src/themes.generated.css');
fs.writeFileSync(out, css);
console.log(`themes: ${Object.keys(THEMES).join(', ')} -> ${path.relative(process.cwd(), out)}`);
