<script setup lang='ts'>
import { useScriptTag } from '@vueuse/core'
import { useHead } from '@unhead/vue'
import { formatDate } from '~/logics'
import { LANGUAGE_DEFINITIONS, findTranslations, resolveLanguage, splitLanguageSuffix } from '~/logics/languages'
import { usePageViews } from '~/composables/usePageViews'
import { connectChecklist } from '~/lib/checklist'
import { shareOneScreen } from '~/logics/screen-share'
import MistyRoseTitle from '~/components/MistyRoseTitle.vue'

const { frontmatter } = defineProps<{
  frontmatter: Record<string, any>
}>()
// The backgrounds render only in the browser and draw once the page is idle,
// so they load as chunks of their own and stay off the critical path.
const HydraBackground = defineAsyncComponent(() => import('~/components/HydraBackground.vue'))
const Plum = defineAsyncComponent(() => import('~/components/Plum.vue'))
const Orchid = defineAsyncComponent(() => import('~/components/Orchid.vue'))
const Honeydew = defineAsyncComponent(() => import('~/components/Honeydew.vue'))
const MistyRose = defineAsyncComponent(() => import('~/components/MistyRose.vue'))

const router = useRouter()
const route = useRoute()
const content = ref<HTMLDivElement>()
const fontsLoaded = ref(false)

// View tracking
const { viewCount, trackView } = usePageViews(route.path)

const showViews = frontmatter.showViews ?? true

const BACKGROUNDS = ['plum', 'orchid', 'honeydew', 'mistyrose'] as const
type Background = typeof BACKGROUNDS[number]
const SINGLE_BACKGROUND_CHANCE = 1 / 3

// With `randomBackgrounds`, a page shows one background (1 in 3) or two
// different ones (2 in 3), each equally likely. The choice waits for the
// mount, so the prerendered HTML and the hydrated page stay the same.
const randomBackgrounds = ref<Background[]>([])
function chooseBackgrounds() {
  const remaining: Background[] = [...BACKGROUNDS]
  const count = Math.random() < SINGLE_BACKGROUND_CHANCE ? 1 : 2
  randomBackgrounds.value = Array.from({ length: count }, () =>
    remaining.splice(Math.floor(Math.random() * remaining.length), 1)[0])
}
function showsBackground(background: Background) {
  return Boolean(frontmatter[background]) || randomBackgrounds.value.includes(background)
}

const language = resolveLanguage(frontmatter.lang, route.path)
const translations = findTranslations(router.getRoutes(), route.path)

useHead({
  htmlAttrs: { lang: language },
})

// The book is a static file written at build time, see scripts/epub.ts.
// Only a page with `epub: true` has one.
const epubHref = frontmatter.epub === true ? `${route.path}.epub` : null

// The live checklists of the page; resolves to their cleanup.
let checklist: Promise<() => void> | undefined
onUnmounted(() => checklist?.then(disconnect => disconnect(), () => {}))

onMounted(() => {
  if (frontmatter.randomBackgrounds)
    chooseBackgrounds()

  // Track view on mount
  trackView()

  checklist = connectChecklist(splitLanguageSuffix(location.pathname).basePath, content.value!)
  checklist.catch(console.error)

  document.fonts.ready.then(() => fontsLoaded.value = true)

  // Scroll to the hash target; nav link highlighting lives in NavBar
  const navigate = () => {
    if (!location.hash)
      return true

    const el = document.querySelector(decodeURIComponent(location.hash))
    if (!el)
      return false

    const rect = el.getBoundingClientRect()
    const y = window.scrollY + rect.top - 40
    window.scrollTo({
      top: y,
      behavior: 'smooth',
    })
    return true
  }

  const handleAnchors = (
    event: MouseEvent & { target: HTMLElement },
  ) => {
    const link = event.target.closest('a')

    if (
      !event.defaultPrevented
      && link
      && event.button === 0
      && link.target !== '_blank'
      && link.rel !== 'external'
      && !link.download
      && !event.metaKey
      && !event.ctrlKey
      && !event.shiftKey
      && !event.altKey
    ) {
      const url = new URL(link.href)
      // A Worker answers the short links, the router has no page for them.
      if (url.origin !== window.location.origin || url.pathname.startsWith('/l/'))
        return

      event.preventDefault()
      const { pathname, hash } = url
      if (hash && (!pathname || pathname === location.pathname)) {
        window.history.replaceState({}, '', hash)
        navigate()
      }
      else {
        router.push({ path: pathname, hash })
      }
    }
  }

  useEventListener(window, 'hashchange', navigate)
  useEventListener(content.value!, 'click', handleAnchors, { passive: false })

  setTimeout(() => {
    if (!navigate())
      setTimeout(navigate, 1000)
  }, 1)
})

// `a` is hydra's audio object: a.fft, a.show(), a.setBins(), a.onBeat.
const AUDIO_PATTERN = /\ba\.(?:fft|show|hide|setBins|setSmooth|setCutoff|setScale|onBeat)\b/

// hyper-hydra adds the array operators a sketch uses beside the fast, smooth
// and ease that hydra-synth already provides. zfill is one of them. It used to
// be served from glitch.me, which answers 410 since the free hosting closed, so
// the old tag threw on every page that holds a sketch.
const HYDRA_ARRAYS_URL = 'https://cdn.jsdelivr.net/gh/geikha/hyper-hydra@main/hydra-arrays.js'

const LOAD_SCRIPT_PATTERN = /loadScript\(\s*["'`]([^"'`]+)["'`]\s*\)/g

/**
 * A sketch that pulls in an extra shader library calls loadScript, which
 * returns a promise. The line after it runs at once and reaches for a function
 * the library has not defined yet. Loading those up front removes the race.
 *
 * useScriptTag reuses a tag that is already in the head and waits for its load
 * event, so a library named by two sketches is fetched once.
 */
function loadSketchScripts(source: string) {
  const urls = [...source.matchAll(LOAD_SCRIPT_PATTERN)].map(match => match[1])
  return Promise
    .all(urls.map(src => useScriptTag(src, undefined, { manual: true, async: true }).load()))
    .catch(() => [])
}

// One screen choice serves every hydra instance on the page, so this is set up
// for the code blocks and for the background alike. A reader who refuses the
// screen gets the first picture of the page in its place, which keeps the
// sketch fed with something that belongs to what they are reading.
if (frontmatter.hydra || frontmatter.hydraBackground) {
  let stopSharingScreen: (() => void) | null = null
  onMounted(() => {
    const firstImage = content.value?.querySelector('img')
    stopSharingScreen = shareOneScreen(firstImage?.currentSrc || firstImage?.src)
  })
  onUnmounted(() => stopSharingScreen?.())
}

if (frontmatter.hydra) {
  useScriptTag(HYDRA_ARRAYS_URL, () => {}, { async: true })

  const hydraObservers: IntersectionObserver[] = []
  const hydraListeners: [Element, string, EventListener][] = []

  onUnmounted(() => {
    hydraObservers.forEach(observer => observer.disconnect())
    hydraListeners.forEach(([el, event, listener]) => el.removeEventListener(event, listener))
  })

  useScriptTag('https://unpkg.com/hydra-synth', () => {
    console.log('hydra-synth loaded')
    const hydraCanvas = document.createElement('canvas')
    const width = 512
    const height = width
    hydraCanvas.width = width
    hydraCanvas.height = height
    hydraCanvas.id = 'hydraCanvas'
    hydraCanvas.classList.add('rounded-md')

    const codeBlocks = document.querySelectorAll('pre:has(.language-javascript)')

    // A sketch reads the room through the audio object `a`, which hydra only
    // builds when detectAudio is on. Reading the page once tells us whether any
    // sketch here needs it, so a page without one never asks for a microphone.
    const pageNeedsAudio = [...codeBlocks].some(preEl => AUDIO_PATTERN.test(preEl.textContent!))

    // Scrolling a block into view starts it, and so does clicking it. Both
    // arrive together when the reader clicks a block that has just come into
    // view, which started the sketch twice and asked for the screen twice. One
    // sketch runs at a time on the one canvas, so the block that holds it is
    // the whole state needed to tell a restart from a repeat.
    let runningBlock: Element | null = null

    codeBlocks.forEach((preEl) => {
      preEl.classList.add('grid', 'grid-cols-1', 'grid-rows-1', 'relative', 'aspect-square', 'children:rounded-md')
      const codeEl = preEl.firstChild as HTMLElement
      codeEl.classList.add('row-start-1', 'col-start-1', 'z-1', 'hover:cursor-pointer')

      const placeholder = document.createElement('div')
      placeholder.classList.add('hydracontainer', 'row-start-1', 'col-start-1', 'z-0', 'sticky', 'top-0')
      preEl.insertAdjacentElement('beforeend', placeholder)

      const linkEl = document.createElement('a')
      linkEl.href = `https://hydra.ojack.xyz/?code=${btoa(encodeURIComponent(codeEl.textContent!))}`
      linkEl.target = '_blank'
      linkEl.textContent = 'open in hydra'
      linkEl.classList.add('artwork-link', 'z-2', 'text-right', 'color-white!', 'rounded-tl-0', 'rounded-tr-0')
      preEl.children[1].insertAdjacentElement('afterend', linkEl)

      const handleFocus = () => {
        if (runningBlock === preEl)
          return
        runningBlock = preEl

        // Calculate square size based on container
        const containerRect = placeholder.getBoundingClientRect()
        const size = containerRect.width;
        (preEl.children[0] as HTMLElement).style.height = `${size}px`

        // Update canvas dimensions
        hydraCanvas.width = size
        hydraCanvas.height = size

        // The canvas goes in first. With detectAudio on, hydra hangs its
        // frequency display on canvas.parentNode, and a canvas that is still
        // detached has none, so building the synth first throws there.
        placeholder.appendChild(hydraCanvas)

        // The synth is built for its side effects: it puts osc, hush and the
        // rest on the window, which is the scope the sketch below is run in.
        // @ts-ignore - hydra global
        void new Hydra({
          canvas: hydraCanvas,
          detectAudio: pageNeedsAudio,
          enableStreamCapture: false,
          width: size,
          height: size,
        })

        // @ts-ignore - hydra global
        hush()
        void loadSketchScripts(codeEl.textContent!).then(() => {
          setTimeout(() => {
            // Indirect eval runs the sketch in global, non-strict scope. A direct eval
            // would inherit this module's strict mode, where a Hydra sketch that opens
            // with a bare assignment such as `bpm = 120` throws instead of running.
            const runSketch = eval
            runSketch(codeEl.textContent!)
          }, 20)
        })
        // make text semi transparent
        codeEl.classList.add('op-80')
        // add black background
        placeholder.classList.add('bg-black!')
      }
      const handleFocusOut = () => {
        codeEl.classList.remove('op-80')
        placeholder.classList.remove('bg-black!')
      }
      preEl.addEventListener('focus', handleFocus)
      preEl.addEventListener('focusout', handleFocusOut)
      hydraListeners.push([preEl, 'focus', handleFocus], [preEl, 'focusout', handleFocusOut])

      // A sketch that captures the screen has to start from a real click. The
      // event below is synthetic, it carries no user activation, and the
      // browser rejects getDisplayMedia without one. Starting such a sketch
      // here would only spend its first run on a rejection. A sketch that
      // listens to the room waits for the same click, so the microphone is
      // asked for at the moment the reader starts it, not while scrolling by.
      const needsUserGesture = codeEl.textContent!.includes('initScreen')
        || AUDIO_PATTERN.test(codeEl.textContent!)

      const observer = new IntersectionObserver((entries) => {
        if (entries[0].isIntersecting === true) {
          if (!needsUserGesture)
            preEl.dispatchEvent(new Event('focus'))
        }
        else {
          preEl.dispatchEvent(new Event('focusout'))
        }
      }, { threshold: [1], rootMargin: '0% 100% 0% 100%' })
      observer.observe(preEl)
      hydraObservers.push(observer)
    })
  }, { async: true, defer: true })
}
</script>

<template>
  <!-- The backgrounds sit at the same depth as the page background, so the
       order here decides which draws on top. Plum, Orchid, Honeydew and
       MistyRose are a few faint lines and sprites on a clear layer, so they go
       last and read over the hydra wash. -->
  <ClientOnly v-if="frontmatter.hydraBackground">
    <HydraBackground />
  </ClientOnly>
  <ClientOnly v-if="showsBackground('plum')">
    <Plum />
  </ClientOnly>
  <ClientOnly v-if="showsBackground('orchid')">
    <Orchid />
  </ClientOnly>
  <ClientOnly v-if="showsBackground('honeydew')">
    <Honeydew />
  </ClientOnly>
  <ClientOnly v-if="showsBackground('mistyrose')">
    <MistyRose />
  </ClientOnly>
  <!-- Vines grow from the titles that MistyRoseTitle marks, the page title
       with mistyrosetitle among them. Without such a title it stays empty. -->
  <ClientOnly>
    <MistyRoseTitles />
  </ClientOnly>
  <!-- The home page opens with its own hero, which already carries the name,
       so the title block is left to every other page. -->
  <div
    v-if="(frontmatter.display ?? frontmatter.title) && route.path !== '/'"
    class="prose m-auto mb-8"
  >
    <component :is="frontmatter.mistyrosetitle ? MistyRoseTitle : 'div'">
      <h1 class="font-serif font-normal mb-0">
        {{ frontmatter.display ?? frontmatter.title }}
        <span
          v-if="frontmatter.phonetic"
          class="opacity-30 font-phonetics"
          :style="{ visibility: fontsLoaded ? 'visible' : 'hidden' }"
        >({{ frontmatter.phonetic }})
        </span>
      </h1>
    </component>
    <p
      v-if="frontmatter.date || frontmatter.place || translations.length || epubHref"
      class="!-mt-6 font-serif-extra font-italic flex flex-wrap gap-x-2 items-baseline"
    >
      <span v-if="frontmatter.date" class="op50">
        ✹ {{ formatDate(frontmatter.date, false, undefined, language) }}<span v-if="frontmatter.duration"> · {{ frontmatter.duration }}</span>
      </span>
      <span v-if="frontmatter.place">
        <span class="op50">✬ </span>
        <span class="op-75 font-light">
          <a class="font-serif-extra!" :href="`https://www.google.com/maps/search/${frontmatter.place}`" target="_blank" rel="noopener noreferrer">{{ frontmatter.place }}</a>
        </span>
      </span>
      <span v-if="translations.length" class="text-sm">
        <template v-for="translation in translations" :key="translation.lang">
          <span class="op50">✧ {{ LANGUAGE_DEFINITIONS[translation.lang].readIn }} </span>
          <RouterLink class="font-almendra!" :to="translation.path" :lang="translation.lang" :hreflang="translation.lang">
            {{ LANGUAGE_DEFINITIONS[translation.lang].name }}
          </RouterLink>
        </template>
      </span>
      <span v-if="epubHref" class="text-sm">
        <a class="font-serif-extra! op50" :href="epubHref" download>EPUB</a>
      </span>
      <span
        v-if="showViews"
        class="flex-1 flex justify-end items-baseline gap-x-2 tabular-nums transition-opacity duration-500"
        :class="viewCount === null ? 'op0' : 'op50'"
      >
        <span class="ornament flex-1 min-w-0 self-stretch" aria-hidden="true" />
        <span class="flex-none">{{ (viewCount ?? 0).toString().padStart(3, '0') }} view(s)</span>
      </span>
    </p>
    <p
      v-if="frontmatter.draft"
      bg-orange-4:10 text-orange-4 border="l-3 orange-4" px4 py2
    >
      This is a draft, the content may be incomplete. Please check back later.
    </p>
  </div>
  <article ref="content">
    <slot />
  </article>
  <div v-if="route.path !== '/'" class="prose m-auto mt-8 mb-8 animate-delay-500 print:hidden font-mono op50">
    <br>
    <span>> </span>
    <RouterLink
      :to="route.path.split('/').slice(0, -1).join('/') || '/'"
      v-text="'cd ..'"
    />
  </div>
</template>

<style scoped>
/* The run of marks that fills the gap before the view count. It is set here
   rather than in the markup, so the repeated glyphs are written once for the
   whole site instead of into the static HTML of every page. */
.ornament {
  position: relative;
  overflow: hidden;
}

.ornament::after {
  content: '⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱ⋅.˳˳.⋅ॱ˙˙ॱᐧ.˳˳.✶';
  position: absolute;
  right: 0;
  bottom: 0;
  white-space: nowrap;
}
</style>
