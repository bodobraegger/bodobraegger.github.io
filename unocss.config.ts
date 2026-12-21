import { defineConfig, presetAttributify, presetIcons, presetUno, presetWebFonts, transformerDirectives } from 'unocss'

export default defineConfig({
  preflights: [
    {
      getCSS: () => `
        html {
          font-family: var(--fonts-body);
        }
        .font-phonetics {
          font-size: smaller;
        }
      `,
    },
  ],
  shortcuts: [
    {
      'bg-base': 'bg-white dark:bg-black',
      'border-base': 'border-[#8884]',
      // A full-window layer behind the page that fades out towards the middle
      'background-layer': 'fixed inset-0 -z-1 pointer-events-none print:hidden [mask-image:radial-gradient(circle,transparent,black)]',
      // The site's control: a dashed border that turns solid on hover, and on touch while pressed
      'dashed-control': 'border border-dashed border-[var(--fg-deep)] hover:(border-solid border-[var(--fg-deeper)] text-[var(--fg-deeper)]) active:(border-solid border-[var(--fg-deeper)] text-[var(--fg-deeper)])',
    },
    [/^btn-(\w+)$/, ([_, color]) => `op50 px2.5 py1 transition-all duration-200 ease-out no-underline! hover:(op100 text-${color} bg-${color}/10) border border-base! rounded`],
  ],
  variants: [
    // A touch screen keeps the hover state after a tap, so hover applies only
    // where a pointer can hover. The negative order puts this before the
    // hover variant of presetUno.
    {
      name: 'hover-capable',
      order: -1,
      match(matcher) {
        if (!matcher.startsWith('hover:'))
          return matcher
        return {
          matcher: matcher.slice('hover:'.length),
          selector: selector => `${selector}:hover`,
          parent: '@media (hover: hover)',
        }
      },
    },
  ],
  rules: [
    /* Stacks are single-sourced as custom properties in styles/main.css */
    ['font-body', { 'font-family': 'var(--fonts-body)', 'font-variation-settings': 'var(--axis-proportional)' }],
    ['font-heading', { 'font-family': 'var(--fonts-heading)', 'font-variation-settings': 'var(--axis-mono)' }],
    ['font-semimono', { 'font-family': 'var(--fonts-semimono)', 'font-variation-settings': 'var(--axis-semimono)' }],
    ['font-serif', { 'font-family': 'var(--fonts-serif)', 'font-variation-settings': 'normal' }],
    ['font-serif-extra', { 'font-family': 'var(--fonts-serif-extra)', 'font-variation-settings': 'normal' }],
    ['font-mono', { 'font-family': 'var(--fonts-mono)', 'font-variation-settings': 'normal' }],
  ],
  presets: [
    presetIcons({
      extraProperties: {
        'display': 'inline-block',
        'height': '1.2em',
        'width': '1.2em',
        'vertical-align': 'text-bottom',
      },
    }),
    presetAttributify({
      // The defaults, and the font size of SVG text: font-size="10" would
      // become the utility of a 2.5rem font. The check sees the name before
      // the binding colon is removed, so the bound form is listed too.
      ignoreAttributes: ['placeholder', 'fill', 'opacity', 'stroke-opacity', 'font-size', ':font-size'],
    }),
    presetUno(),
    presetWebFonts({
      fonts: {
        phonetics: {
          name: 'Noto Serif',
          weights: [300],
        },
        almendra: {
          name: 'Almendra',
          weights: [400, 700],
          italic: true,
        },
      },
    }),
  ],
  transformers: [
    transformerDirectives(),
  ],
  safelist: [
    'i-ri-menu-2-fill',
  ],
})
