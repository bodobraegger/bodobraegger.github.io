import { defaultDocument, useEventListener } from '@vueuse/core'

const MIN_CONTRAST = 2

const CHANNEL_WEIGHTS = [0.2126, 0.7152, 0.0722]

/** Each channel off or full: #000, #00f, #0f0, ... #fff. */
const CHANNEL_SETS = Array.from({ length: 8 }, (_, bits) => [4, 2, 1].map(bit => (bits & bit) ? 1 : 0))

/** Black and white are text colors only. */
const BACKGROUND_SETS = CHANNEL_SETS.filter(channels => channels.includes(0) && channels.includes(1))

/** The WCAG contrast ratio. With channels of 0 or 1, the luminance needs no gamma step. */
function contrast(first: number[], second: number[]) {
  const [darker, lighter] = [first, second]
    .map(channels => channels.reduce((sum, channel, index) => sum + channel * CHANNEL_WEIGHTS[index], 0))
    .sort((a, b) => a - b)
  return (lighter + 0.05) / (darker + 0.05)
}

const toHex = (channels: number[]) => `#${channels.map(channel => channel ? 'f' : '0').join('')}`

/** Text color and background. */
const SELECTION_PAIRS = CHANNEL_SETS.flatMap(color => BACKGROUND_SETS
  .filter(background => background !== color && contrast(color, background) >= MIN_CONTRAST)
  .map(background => [toHex(color), toHex(background)]))

/** A random pair whose background differs from the given one. */
function choosePair(lastBackground: string) {
  const candidates = SELECTION_PAIRS.filter(([, background]) => background !== lastBackground)
  return candidates[Math.floor(Math.random() * candidates.length)]
}

let lastBackground = ''
let lastStripe = ''

export function chooseSelectionColors(root = document.documentElement) {
  const [color, background] = choosePair(lastBackground)
  lastBackground = background
  root.style.setProperty('--selection-color', color)
  root.style.setProperty('--selection-background', background)
}

function chooseStripeColors(element: HTMLElement) {
  const [color, stripe] = choosePair(lastStripe)
  lastStripe = stripe
  element.style.setProperty('--c-stripe-text', color)
  element.style.setProperty('--c-stripe', stripe)
}

/**
 * Gives each new text selection another random pair of colors. The pair for
 * the next selection is set when the current one ends: a change at the start
 * would restyle the whole page while the selection is drawn, and the first
 * frames would show the old pair. Each press on a link or a button gives the
 * stripes of that element another pair.
 */
export function useSelectionColors() {
  if (!defaultDocument)
    return
  const root = defaultDocument.documentElement
  chooseSelectionColors(root)

  chooseStripeColors(root)

  useEventListener(defaultDocument, 'pointerdown', (event) => {
    const pressed = (event.target as Element).closest<HTMLElement>('a, button, .category-chip')
    if (pressed)
      chooseStripeColors(pressed)
  }, { capture: true, passive: true })

  let selecting = false
  useEventListener(defaultDocument, 'selectionchange', () => {
    const collapsed = defaultDocument!.getSelection()?.isCollapsed ?? true
    if (collapsed && selecting)
      chooseSelectionColors(root)
    selecting = !collapsed
  })
}
