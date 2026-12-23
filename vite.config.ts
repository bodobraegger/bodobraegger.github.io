import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { rename, rm } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { defineConfig, loadEnv } from 'vite'
import type { Plugin } from 'vite'
import Pages from 'vite-plugin-pages'
import Inspect from 'vite-plugin-inspect'
import Icons from 'unplugin-icons/vite'
import IconsResolver from 'unplugin-icons/resolver'
import Components from 'unplugin-vue-components/vite'
import Markdown from 'unplugin-vue-markdown/vite'
import Vue from '@vitejs/plugin-vue'
import matter from 'gray-matter'
import AutoImport from 'unplugin-auto-import/vite'
import anchor from 'markdown-it-anchor'
import LinkAttributes from 'markdown-it-link-attributes'
import UnoCSS from 'unocss/vite'
import Shiki from '@shikijs/markdown-it'

// @ts-expect-error missing types
import TOC from 'markdown-it-table-of-contents'
import { imagetools } from 'vite-imagetools'
import { slugify } from './scripts/slugify'
import { addPreviewTags, responsiveImages } from './scripts/markdown-images'
import { slantHeadings } from './scripts/slant-headings'
import { taskLists } from './scripts/task-lists'
import { buildShikiClasses } from './scripts/shiki-classes'
import { writeEpub } from './scripts/epub'
import { resolveLanguage } from './src/logics/languages'

const SHIKI_THEMES = { dark: 'vitesse-dark', light: 'vitesse-light' }
const SHIKI_CSS_VARIABLE_PREFIX = '--s-'
const SHIKI_THEME_CSS_ID = 'virtual:shiki-theme.css'
const RESOLVED_SHIKI_THEME_CSS_ID = `\0${SHIKI_THEME_CSS_ID}`

const shikiClasses = buildShikiClasses(SHIKI_THEMES, SHIKI_CSS_VARIABLE_PREFIX)

const DIST_DIR = resolve(__dirname, 'dist')
/** Where the site is served. Links that leave a page are written as absolute URLs into its book. */
const SITE_URL = 'https://bbo.do'

/**
 * The date of the commit the site is built from, shown on the home page. A
 * checkout without git history, a source tarball for one, falls back to the
 * build itself.
 */
const LAST_UPDATE = (() => {
  try {
    return execSync('git log -1 --format=%cI', { encoding: 'utf-8' }).trim()
  }
  catch {
    return new Date().toISOString()
  }
})()

/** Serves the stylesheet that maps Shiki token classes back to the theme colours. */
function shikiThemeCss(): Plugin {
  return {
    name: 'shiki-theme-css',
    resolveId(id) {
      if (id === SHIKI_THEME_CSS_ID)
        return RESOLVED_SHIKI_THEME_CSS_ID
    },
    async load(id) {
      if (id === RESOLVED_SHIKI_THEME_CSS_ID)
        return (await shikiClasses).css
    },
  }
}

// pnpm stores packages as node_modules/.pnpm/<name>@<version>/...
const VENDOR_CHUNK_PATTERN = /node_modules\/\.pnpm\/(?:vue@|vue-router@|vue-demi@|@vue\+|@vueuse\+)/

/** Opens the connection to the page view API early; the first request is sent once the page is idle. */
function preconnectSupabase(supabaseUrl: string | undefined): Plugin {
  return {
    name: 'preconnect-supabase',
    transformIndexHtml() {
      if (!supabaseUrl)
        return []
      return [{ tag: 'link', attrs: { rel: 'preconnect', href: new URL(supabaseUrl).origin, crossorigin: '' }, injectTo: 'head' }]
    },
  }
}

// A note or post without a title is named after its file, as it is:
// pages/notes/2611-ilha-grande.md is "2611-ilha-grande.md".
function withTitleFromFile(frontmatter: Record<string, any>, path: string) {
  if (frontmatter.title || !/[\\/]pages[\\/](?:notes|posts)[\\/]/.test(path))
    return frontmatter
  return { ...frontmatter, title: basename(path) }
}

export default defineConfig(({ mode }) => ({
  define: {
    __LAST_UPDATE__: JSON.stringify(LAST_UPDATE),
  },

  resolve: {
    alias: [
      { find: '~/', replacement: `${resolve(__dirname, 'src')}/` },
    ],
  },
  server: {
    watch: {
      // Thousands of files that no page imports: watching them uses up the inotify
      // limit. Absolute paths, because a worktree in .claude/worktrees/ runs its
      // own dev server, and a `**/.claude/**` glob would ignore all its files.
      ignored: [resolve(__dirname, '.venv/**'), resolve(__dirname, '.claude/**')],
    },
  },
  optimizeDeps: {
    include: [
      'vue',
      'vue-router',
      '@vueuse/core',
    ],
  },
  plugins: [
    UnoCSS(),

    preconnectSupabase(loadEnv(mode, __dirname, 'VITE_').VITE_SUPABASE_URL),

    shikiThemeCss(),

    Vue({
      include: [/\.vue$/, /\.md$/],
      template: {
        transformAssetUrls: {
          video: ['src', 'poster'],
          source: ['src'],
          img: ['src', 'data-full', 'data-preview'],
          image: ['xlink:href', 'href'],
          use: ['xlink:href', 'href'],
        },
      },
    }),

    imagetools({
      include: /\.(?:avif|jpe?g|png|webp)\?(?:w|format|as)=/,
    }),

    Pages({
      extensions: ['vue', 'md'],
      dirs: 'pages',
      // The home page, too, loads as a chunk of its own instead of in the app
      // chunk of every page. vite-ssg preloads it on the home page.
      importMode: 'async',
      extendRoute(route) {
        const path = resolve(__dirname, route.component.slice(1))

        if (path.endsWith('.md')) {
          const md = readFileSync(path, 'utf-8')
          const { data } = matter(md)
          route.meta = Object.assign(route.meta || {}, { frontmatter: withTitleFromFile(data, path) })
        }

        return route
      },
    }),

    Markdown({
      wrapperClasses: (id, code) => code.includes('@layout-full-width')
        ? ''
        : 'prose m-auto',
      headEnabled: true,
      exportFrontmatter: false,
      exposeFrontmatter: false,
      exposeExcerpt: false,
      markdownItOptions: {
        quotes: '""\'\'',
      },
      async markdownItSetup(md) {
        md.use(await Shiki({
          themes: SHIKI_THEMES,
          defaultColor: false,
          cssVariablePrefix: SHIKI_CSS_VARIABLE_PREFIX,
          transformers: [
            (await shikiClasses).transformer,
          ],
        }))

        md.use(responsiveImages)

        md.use(slantHeadings)

        md.use(taskLists)

        md.use(anchor, {
          slugify,
          permalink: anchor.permalink.linkInsideHeader({
            symbol: '#',
            renderAttrs: () => ({ 'aria-hidden': 'true' }),
          }),
        })

        md.use(LinkAttributes, {
          matcher: (link: string) => /^https?:\/\//.test(link),
          attrs: {
            target: '_blank',
            rel: 'noopener',
          },
        })

        md.use(TOC, {
          includeLevel: [1, 2, 3, 4],
          slugify,
          containerHeaderHtml: '<div class="table-of-contents-anchor"><div class="i-ri-menu-2-fill" /></div>',
        })

        // Wrap tables in a scrollable container
        md.renderer.rules.table_open = (tokens, idx, options, _env, self) => `<div class="table-wrapper">${self.renderToken(tokens, idx, options)}`
        md.renderer.rules.table_close = (tokens, idx, options, _env, self) => `${self.renderToken(tokens, idx, options)}</div>`
      },
      frontmatterPreprocess(frontmatter, options, id, defaults) {
        const titled = withTitleFromFile(frontmatter, id)
        const head = defaults(titled, options)
        return { head, frontmatter: titled }
      },
    }),

    AutoImport({
      imports: [
        'vue',
        'vue-router',
        '@vueuse/core',
      ],
    }),

    Components({
      extensions: ['vue', 'md'],
      dts: true,
      include: [/\.vue$/, /\.vue\?vue/, /\.md$/],
      resolvers: [
        IconsResolver({
          componentPrefix: '',
        }),
      ],
    }),

    process.env.NODE_ENV !== 'production' && Inspect(),

    Icons({
      defaultClass: 'inline',
      defaultStyle: 'vertical-align: sub;',
    }),
  ],

  build: {
    rollupOptions: {
      onwarn(warning, next) {
        if (warning.code !== 'UNUSED_EXTERNAL_IMPORT')
          next(warning)
      },
      output: {
        // One long-lived chunk for the framework so content deploys do not
        // invalidate it in the browser cache
        manualChunks(id) {
          if (VENDOR_CHUNK_PATTERN.test(id))
            return 'vue-vendor'
        },
      },
    },
    target: 'es2022',
    minify: 'terser',
    terserOptions: {
      compress: {
        // Warnings and errors stay, for a reader who reports a problem
        drop_console: ['log', 'info', 'debug'],
        drop_debugger: true,
      },
    },
    chunkSizeWarningLimit: 1000,
  },

  ssgOptions: {
    formatting: 'minify',
    format: 'cjs',
    // Write /notes as notes/index.html, so GitHub Pages answers both /notes and
    // /notes/, the second one through a redirect to the first.
    dirStyle: 'nested',
    // Renders the catch-all page as well. GitHub Pages serves it for every path
    // it has no file for.
    includedRoutes: paths => [...paths.filter(path => !path.includes(':')), '/404'],
    // A page with `epub: true` is also written as <route>.epub, a static file
    // that an e-reader fetches without running any script. Every page with an
    // image gets that image as its link preview.
    async onPageRendered(route, html, { router }) {
      const { frontmatter } = router.resolve(route).meta
      if (frontmatter?.epub === true) {
        await writeEpub(html, {
          title: frontmatter.title ?? route,
          language: resolveLanguage(frontmatter.lang, route),
          date: frontmatter.date,
          url: SITE_URL + route,
          modified: new Date(LAST_UPDATE),
        }, DIST_DIR)
      }
      return addPreviewTags(html, SITE_URL + route, SITE_URL)
    },
    async onFinished() {
      // GitHub Pages reads the missing page from 404.html in the site root, and
      // never from the 404/index.html that the nested style writes.
      await rename(resolve(DIST_DIR, '404/index.html'), resolve(DIST_DIR, '404.html'))
      await rm(resolve(DIST_DIR, '404'), { recursive: true })
    },
  },
}))
