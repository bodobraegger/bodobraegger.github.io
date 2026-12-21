<script setup lang='ts'>
import { useHead } from '@unhead/vue'
import { formatDate } from '~/logics'
import { LANGUAGE_DEFINITIONS, findTranslations, resolveLanguage, splitLanguageSuffix } from '~/logics/languages'
import { usePageViews } from '~/composables/usePageViews'
import { connectChecklist } from '~/lib/checklist'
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

// Only a page with hydra loads its code, once it is mounted. A page left
// before the module arrives sets nothing up.
if (frontmatter.hydra || frontmatter.hydraBackground) {
  let stopHydra: (() => void) | undefined
  let unmounted = false
  onMounted(async () => {
    const { setUpHydra } = await import('~/logics/hydra-code')
    if (!unmounted)
      stopHydra = setUpHydra(content.value!, { codeBlocks: Boolean(frontmatter.hydra) })
  })
  onUnmounted(() => {
    unmounted = true
    stopHydra?.()
  })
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
