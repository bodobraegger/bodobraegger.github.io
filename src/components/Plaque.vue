<script setup lang='ts'>
import { chooseSelectionColors } from '~/composables/useSelectionColors'

// The name across the top, with the trade and what it is for on the two lines
// below it. Each line spans the whole column.
const HEADLINE = 'Braegger'
const SUBLINE = 'hard- and software'
const TAIL = 'for research, industry and the arts'

/**
 * The same number for the same seed on every render, so the server and the
 * browser draw the line alike and a rebuild writes the same page.
 */
function random(seed: number) {
  const value = Math.sin(seed * 12.9898) * 64756.5453
  return value - Math.floor(value)
}

function between(seed: number, low: number, high: number) {
  return low + random(seed) * (high - low)
}

/**
 * Two ends of a range that are far apart, in an order the seed decides. A pair
 * drawn at random can land close together, and a letter that travels a short
 * way reads as standing still beside one that travels the whole axis.
 */
function swing(seed: number, low: number, high: number): [number, number] {
  const reach = (high - low) / 4
  const near = between(seed, low, low + reach)
  const far = between(seed + 0.5, high - reach, high)
  return random(seed + 0.25) > 0.5 ? [near, far] : [far, near]
}

/**
 * The changes of the letters per second. All letters change on the same
 * ticks, so the line is laid out at most this often, and the browser does
 * not set the text again in every frame.
 */
const TICKS_PER_SECOND = 10

type Curve = (progress: number) => number

/** The CSS curve `cubic-bezier(x1, y1, x2, y2)`. */
function cubicBezier(x1: number, y1: number, x2: number, y2: number): Curve {
  const along = (first: number, second: number, time: number) =>
    3 * first * time * (1 - time) ** 2 + 3 * second * time ** 2 * (1 - time) + time ** 3
  return (progress) => {
    let [low, high] = [0, 1]
    for (let round = 0; round < 24; round++) {
      const middle = (low + high) / 2
      if (along(x1, x2, middle) < progress)
        low = middle
      else
        high = middle
    }
    return along(y1, y2, (low + high) / 2)
  }
}

/** The curves a letter can travel on, from a slow breath to a hard snap. */
const DRIFT_CURVES: Curve[] = [
  cubicBezier(0.42, 0, 0.58, 1),
  cubicBezier(0.9, 0, 0.1, 1),
  progress => Math.floor(progress * 4) / 4,
  cubicBezier(0.34, 1.56, 0.64, 1),
]

/**
 * The axes of a letter at a lean. The slnt axis of ABC Areal only leans to
 * the right, so the lean of a letter is split: as far as the axis reaches it
 * is cut, and the rest, along with every lean to the left, is a skew. A skew
 * is drawn rather than cut, but beside the others at this size it reads.
 */
function pose(mono: number, weight: number, lean: number) {
  const slant = Math.max(Math.min(lean, 0), -12)
  const skew = -Math.min(lean + 20, 0) + Math.max(lean, 0)
  return {
    fontVariationSettings: `'MONO' ${Math.round(mono)}, 'wght' ${Math.round(weight)}, 'slnt' ${slant.toFixed(1)}`,
    transform: `skewX(${skew.toFixed(1)}deg)`,
  }
}

/**
 * One letter of the tagline, with the two points of the axes it travels
 * between, the ticks it takes and the curve it takes it on. Nothing is shared
 * between two letters: each starts somewhere else, leans its own way and moves
 * at its own speed. The pose at each tick follows the curve, so the steps keep
 * the shape of the motion.
 */
function letterDrift(position: number) {
  const seed = position * 7 + 1
  const [monoFrom, monoTo] = swing(seed, 0, 100)
  const [weightFrom, weightTo] = swing(seed + 2, 400, 700)
  const [leanFrom, leanTo] = swing(seed + 4, -26, 18)
  const ticks = Math.max(1, Math.round(between(seed + 6, 0.9, 11) * TICKS_PER_SECOND))
  // A letter starts part way through, so no two of them begin together
  const startTick = Math.round(between(seed + 7, 0, 12) * TICKS_PER_SECOND)
  const curve = DRIFT_CURVES[Math.floor(random(seed + 8) * DRIFT_CURVES.length)]
  const at = (tick: number) => {
    const share = curve(tick / ticks)
    return pose(
      monoFrom + (monoTo - monoFrom) * share,
      weightFrom + (weightTo - weightFrom) * share,
      leanFrom + (leanTo - leanFrom) * share,
    )
  }
  // The letter swings there and back, so the start tick folds into one way
  const startFold = startTick % (2 * ticks)
  return {
    keyframes: Array.from({ length: ticks + 1 }, (_, tick) => ({ ...at(tick), easing: 'step-end' })),
    duration: ticks * 1000 / TICKS_PER_SECOND,
    delay: -startTick * 1000 / TICKS_PER_SECOND,
    // The pose of the first tick, which the page shows before the drift starts
    style: at(startFold <= ticks ? startFold : 2 * ticks - startFold),
  }
}

// A space of its own collapses between two inline letters, so it is set as a
// space that does not break.
const TAIL_LETTERS = [...TAIL].map((letter, position) => ({
  letter: letter === ' ' ? '\u00A0' : letter,
  ...letterDrift(position),
}))

const AUTO_SELECTION_INTERVAL = 2000
const INTERACTION_EVENTS: (keyof WindowEventMap)[] = ['pointerdown', 'keydown']
const WORD = /\p{L}[\p{L}'-]*\p{L}/gu
const MAX_RANDOM_WORDS = 5
// "a" is missing because WORD needs two letters
const FILLER_WORDS = new Set(['an', 'and', 'the', 'of', 'or', 'in', 'to', 'at'])
// The name main.css styles as ::highlight(auto-selection)
const AUTO_SELECTION_HIGHLIGHT = 'auto-selection'

const plaque = ref<HTMLElement>()
const masthead = ref<HTMLElement>()
const headline = ref<HTMLElement>()
const subline = ref<HTMLElement>()
const letters = ref<HTMLElement[]>([])
let drifts: Animation[] = []

interface Word { value: string, startText: Text, start: number, endText: Text, end: number }

function rangeOfWords(first: Word, last: Word) {
  const range = document.createRange()
  range.setStart(first.startText, first.start)
  range.setEnd(last.endText, last.end)
  return range
}

function rangeInSubline(word: string) {
  const text = subline.value!.firstChild as Text
  const start = text.data.indexOf(word)
  const found = { value: word, startText: text, start, endText: text, end: start + word.length }
  return rangeOfWords(found, found)
}

/**
 * The visible words of the page, in document order. Each letter of the tagline
 * is an element of its own, so its words are found in TAIL and span the text
 * of several letters.
 */
function collectWords() {
  const root = plaque.value!.closest('article') ?? document.body
  const tailLetters = [...plaque.value!.querySelectorAll('.tail-letter')].map(letter => letter.firstChild as Text)
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const words: Word[] = []
  for (let text = walker.nextNode() as Text | null; text; text = walker.nextNode() as Text | null) {
    if (tailLetters.includes(text)) {
      if (text === tailLetters[0]) {
        for (const match of TAIL.matchAll(WORD)) {
          const endText = tailLetters[match.index + match[0].length - 1]
          words.push({ value: match[0], startText: tailLetters[match.index], start: 0, endText, end: endText.length })
        }
      }
      continue
    }
    if (!text.parentElement?.checkVisibility({ visibilityProperty: true }))
      continue
    for (const match of text.data.matchAll(WORD))
      words.push({ value: match[0], startText: text, start: match.index, endText: text, end: match.index + match[0].length })
  }
  return words
}

// The page text does not change after the mount, so the words are collected once
let pageWords: Word[] | undefined

/** One to MAX_RANDOM_WORDS consecutive words, not only filler words such as "and the". */
function randomWordsRange() {
  const words = pageWords ??= collectWords()
  let run: Word[]
  do {
    const first = Math.floor(Math.random() * words.length)
    const count = 1 + Math.floor(Math.random() * MAX_RANDOM_WORDS)
    run = words.slice(first, first + count)
  } while (run.every(word => FILLER_WORDS.has(word.value.toLowerCase())))
  return rangeOfWords(run[0], run[run.length - 1])
}

/** The name, then the two halves of the trade, then runs of random words. */
const AUTO_SELECTIONS = [
  () => {
    const range = document.createRange()
    range.selectNodeContents(headline.value!)
    return range
  },
  () => rangeInSubline('hard'),
  () => rangeInSubline('software'),
]

// The steps move the range of this one highlight. Safari repaints a range that
// leaves a highlight, but not the ranges of a highlight that is replaced or
// deleted, so the words of the earlier steps would stay colored.
let autoHighlight: Highlight | undefined

/**
 * iOS draws a selection in the system color and ignores ::selection, so there
 * the steps paint a highlight with the same colors instead. iPadOS reports
 * itself as a Mac, and only its touch points tell it apart.
 */
let highlightPainting: boolean | undefined
function paintsHighlight() {
  const isIos = () => /iP(?:hone|ad|od)/.test(navigator.userAgent)
    || (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1)
  return highlightPainting ??= isIos() && 'highlights' in CSS
}

// Steps through AUTO_SELECTIONS until the visitor presses a key or a pointer.
// A selection of the visitor's own before the first step cancels it.
let step = 0
const autoSelection = useIntervalFn(() => {
  const selection = getSelection()
  if (!selection || (step === 0 && !selection.isCollapsed)) {
    autoSelection.pause()
    return
  }
  const range = (AUTO_SELECTIONS[step] ?? randomWordsRange)()
  step++
  chooseSelectionColors()
  if (paintsHighlight()) {
    if (!autoHighlight) {
      autoHighlight = new Highlight()
      CSS.highlights.set(AUTO_SELECTION_HIGHLIGHT, autoHighlight)
    }
    autoHighlight.clear()
    autoHighlight.add(range)
    return
  }
  selection.removeAllRanges()
  selection.addRange(range)
}, AUTO_SELECTION_INTERVAL)

const stopWatchingInteraction = useEventListener(INTERACTION_EVENTS, stopAutoSelection, { passive: true })
function stopAutoSelection() {
  autoSelection.pause()
  stopWatchingInteraction()
  autoHighlight?.clear()
}

// The stretch that widens the masthead to the column. It is 1 while the
// masthead lies flat, and only the rotated masthead on a phone uses it.
const stretch = ref(1)
function fillColumn() {
  if (plaque.value && masthead.value)
    stretch.value = plaque.value.clientWidth / masthead.value.offsetWidth
}
useResizeObserver([plaque, masthead], fillColumn)

// All letters start in the same frame, so they keep their shared ticks
onMounted(() => {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    stopAutoSelection()
    return
  }
  drifts = letters.value.map((element, position) => {
    const { keyframes, duration, delay } = TAIL_LETTERS[position]
    return element.animate(keyframes, { duration, delay, iterations: Infinity, direction: 'alternate' })
  })
})

// Each tick reshapes the letters and runs the xerox filter again, so the drift
// rests while the plaque is off screen. All letters pause and play in the same
// call, so they keep their shared ticks.
useIntersectionObserver(plaque, ([entry]) => {
  for (const drift of drifts) {
    if (entry.isIntersecting)
      drift.play()
    else
      drift.pause()
  }
})

onUnmounted(() => drifts.forEach(drift => drift.cancel()))
</script>

<template>
  <section ref="plaque" class="plaque">
    <h1 ref="masthead" class="masthead" :style="{ '--plaque-stretch': stretch }">
      <span ref="headline" class="headline font-body">{{ HEADLINE }}</span>
      <span ref="subline" class="subline font-serif">{{ SUBLINE }}</span>
      <span class="tail font-body">
        <!-- A copy at the widest point of the axes holds the width of the
             line, so the wave below changes no layout. -->
        <span class="tail-sizer" aria-hidden="true">{{ TAIL }}</span>
        <span class="tail-wave">
          <span
            v-for="(entry, position) in TAIL_LETTERS"
            :key="position"
            ref="letters"
            class="tail-letter"
            :style="entry.style"
          >{{ entry.letter }}</span>
        </span>
      </span>
    </h1>
  </section>
</template>

<style scoped>
/* Every size below is in --plaque-unit, a hundredth of the length the name
   spans, so the masthead keeps its shape at any width. */
.plaque {
  --plaque-unit: 1cqw;
  container-type: inline-size;
  margin-bottom: 2.5rem;
  filter: var(--xerox);
}

/* On a phone the masthead turns a quarter to the right and runs down the
   screen, and --plaque-stretch (see fillColumn) widens it to the column. The
   edges are logical, so they turn with it. */
@media (max-width: 640px) {
  .plaque {
    --plaque-unit: calc((100svh - 8rem) / 100);
  }

  .masthead {
    writing-mode: vertical-rl;
    transform: scaleX(var(--plaque-stretch, 1));
    transform-origin: left;
  }

  /* The tops of the capitals meet the right edge of the column, in line with
     the last button of the header */
  .headline {
    text-box: trim-start cap alphabetic;
  }
}

.masthead {
  display: block;
  margin: 0;
  padding-block-end: 0.4rem;
  border-block-end: 1px solid var(--fg-deeper);
  font-weight: normal;
  line-height: 1;
  color: var(--fg-deeper);
}

/* The name spans the column at the heaviest weight of ABC Areal, set tight
   so the letters read as one block. */
.headline {
  display: block;
  font-size: calc(18.5 * var(--plaque-unit));
  font-weight: 700;
  line-height: 0.82;
  letter-spacing: -0.045em;
  text-transform: uppercase;
  white-space: nowrap;
}

.subline {
  display: block;
  margin-block-start: calc(1.2 * var(--plaque-unit));
  font-size: calc(8.56 * var(--plaque-unit));
  line-height: 0.95;
  letter-spacing: -0.01em;
  text-transform: uppercase;
  white-space: nowrap;
}

/* The letters are held apart so the short line spans the column. */
.tail {
  display: block;
  position: relative;
  margin-block-start: calc(0.8 * var(--plaque-unit));
  font-size: calc(3.6 * var(--plaque-unit));
  line-height: 1.1;
  letter-spacing: 0.187em;
  opacity: 0.8;
  white-space: nowrap;
  --selection-opacity: 70%;
}

.tail-sizer {
  visibility: hidden;
  font-variation-settings:
    'MONO' 100,
    'wght' 700;
}

/* Bound to both edges of the fixed box, so the line keeps its width while the
   wave changes the width of the letters: the gaps between them take up the
   difference. */
.tail-wave {
  position: absolute;
  inset: 0;
  display: flex;
  justify-content: space-between;
}
</style>
