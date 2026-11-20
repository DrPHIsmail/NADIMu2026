/** @type {import('tailwindcss').Config} */
// Colours, fonts, corner radii and shadows point at CSS variables, so the same
// classes (bg-teal-700, rounded-xl, shadow-sm …) take their values from the
// active theme. The variables come from scripts/build-themes.mjs
// (src/themes.generated.css); the theme is picked in web/config.js.
const FAMILIES = ['slate', 'stone', 'teal', 'emerald', 'rose', 'amber', 'sky', 'blue', 'indigo', 'purple'];
const SHADES = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];

const colors = { inherit: 'inherit', current: 'currentColor', transparent: 'transparent', white: '#ffffff', black: '#000000' };
for (const f of FAMILIES) {
  colors[f] = Object.fromEntries(SHADES.map((s) => [s, `rgb(var(--c-${f}-${s}) / <alpha-value>)`]));
}
const radius = (k) => `var(--r-${k})`;
const shadow = (k) => `var(--sh-${k})`;

module.exports = {
  content: ['./web/**/*.html', './web/js/**/*.js'],
  theme: {
    colors,
    extend: {
      borderColor: { DEFAULT: 'rgb(var(--c-border) / <alpha-value>)' },
      fontFamily: { sans: ['var(--font-sans)'], mono: ['var(--font-mono)'] },
      borderRadius: { DEFAULT: radius('DEFAULT'), md: radius('md'), lg: radius('lg'), xl: radius('xl'), '2xl': radius('2xl'), '3xl': radius('3xl') },
      boxShadow: { sm: shadow('sm'), DEFAULT: shadow('DEFAULT'), md: shadow('md'), lg: shadow('lg'), xl: shadow('xl'), '2xl': shadow('2xl') }
    }
  },
  plugins: []
};
