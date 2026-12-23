import { useScriptTag } from '@vueuse/core'
import { HYDRA_SYNTH_URL } from '~/logics/hydra-background'
import { shareOneScreen } from '~/logics/screen-share'

// hyper-hydra adds the array operators a sketch uses beside the fast, smooth
// and ease that hydra-synth already provides. zfill is one of them. It used to
// be served from glitch.me, which answers 410 since the free hosting closed, so
// the old tag threw on every page that holds a sketch.
const HYDRA_ARRAYS_URL = 'https://cdn.jsdelivr.net/gh/geikha/hyper-hydra@e48aacbe775cd6731c50cc327ed86cd7e7beab6c/hydra-arrays.js'

// `a` is hydra's audio object: a.fft, a.show(), a.setBins(), a.onBeat.
const AUDIO_PATTERN = /\ba\.(?:fft|show|hide|setBins|setSmooth|setCutoff|setScale|onBeat)\b/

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

/** Makes every JavaScript code block of the page a sketch on one shared canvas. */
function startCodeBlocks(observers: IntersectionObserver[], listeners: [Element, string, EventListener][]) {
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
    listeners.push([preEl, 'focus', handleFocus], [preEl, 'focusout', handleFocusOut])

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
    observers.push(observer)
  })
}

/**
 * Sets up hydra on a page with `hydra` (sketches in the code blocks) or
 * `hydraBackground`, and returns the cleanup. It runs outside a component, so
 * the scripts load and unload by hand instead of with the component.
 */
export function setUpHydra(content: HTMLElement, { codeBlocks }: { codeBlocks: boolean }) {
  // One screen choice serves every hydra instance on the page, so this is set
  // up for the code blocks and for the background alike. A reader who refuses
  // the screen gets the first picture of the page in its place, which keeps
  // the sketch fed with something that belongs to what they are reading.
  const firstImage = content.querySelector('img')
  const cleanups = [shareOneScreen(firstImage?.currentSrc || firstImage?.src)]

  if (codeBlocks) {
    const observers: IntersectionObserver[] = []
    const listeners: [Element, string, EventListener][] = []
    const arrays = useScriptTag(HYDRA_ARRAYS_URL, () => {}, { manual: true, async: true })
    const synth = useScriptTag(HYDRA_SYNTH_URL, () => startCodeBlocks(observers, listeners), { manual: true, async: true, defer: true })
    arrays.load().catch(console.error)
    synth.load().catch(console.error)
    cleanups.push(() => {
      arrays.unload()
      synth.unload()
      observers.forEach(observer => observer.disconnect())
      listeners.forEach(([element, event, listener]) => element.removeEventListener(event, listener))
    })
  }

  return () => cleanups.forEach(cleanup => cleanup())
}
