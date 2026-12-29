<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, toRef, watch } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { fetchAllRows } from '../lib/all-rows'
import { getUserId } from '../lib/page-views'
import { getSupabase } from '../lib/supabase'
import type { DrawableStroke, Stroke } from '../types/strokes'
import { drawStroke, isDrawable } from '../utils/canvas'
import { splitLanguageSuffix } from '../logics/languages'
import type { PenEntry } from '../logics/pens'
import { PEN_GLYPH_TIP, TOUCH_POINTER_QUERY, getPenRegistry, registerPen, unregisterPen, usesPenGlyph } from '../logics/pens'
import PenGlyph from './PenGlyph.vue'
import PenToolbar from './PenToolbar.vue'

interface Props {
  penEmoji?: string
  strokeColor?: string
  strokeWidth?: number
  tipOffsetX?: number
  tipOffsetY?: number
  eraserMode?: boolean
  cloudStorage?: boolean
  dragAndDraw?: boolean
  /**
   * Offer this pen in the touch toolbar on phones and tablets. Pass false to
   * leave the page without a toolbar.
   */
  mobile?: boolean
}

const props = withDefaults(defineProps<Props>(), {
  penEmoji: '🖉',
  strokeColor: '#111111',
  strokeWidth: 3,
  tipOffsetX: 3.6,
  tipOffsetY: 37,
  cloudStorage: false,
  dragAndDraw: false,
  mobile: true,
})

// Translations of a page share one canvas, so the id drops the language suffix.
const effectiveCanvasId = typeof window !== 'undefined' ? splitLanguageSuffix(window.location.pathname).basePath : ''
const effectiveCloudStorageId = props.cloudStorage ? effectiveCanvasId : ''

const penRef = ref<HTMLElement>()
const canvasRef = ref<HTMLCanvasElement>()
const isDragging = ref(false)
const isDrawing = ref(false)
const penPosition = ref({ x: 0, y: 0 })
const isDetached = ref(false)
const moveOnly = ref(false)
const isPickedUp = ref(false)
const controlsVisible = ref(false)
const pressedKeys = ref(new Set<string>())
const keyGroups = [
  { keys: ['Ctrl', 'Z'], label: 'Undo', action: undo },
  { keys: ['Ctrl', 'Y'], label: 'Redo', action: redo },
  { keys: ['Right-click'], label: 'Put down', action: putDownPen },
  { keys: ['R', 'E', 'S', 'E', 'T'], label: 'Return pen', action: returnPen },
]
// Where the ink leaves a drawn pencil, measured from the pen's own corner. The
// hand-set offsets stay in charge of the pens that are still emoji.
const glyphTip = ref<{ x: number, y: number } | null>(null)

const effectivePenId = `${props.penEmoji}-${props.strokeColor}-${props.strokeWidth}-${props.eraserMode}`

// Color and width live in one shared entry, so the pen's own controls and the
// touch toolbar always write to the same values.
const penEntry = reactive<PenEntry>({
  color: props.strokeColor,
  emoji: props.penEmoji,
  eraser: !!props.eraserMode,
  id: effectivePenId,
  width: props.strokeWidth,
})
const currentStrokeColor = toRef(penEntry, 'color')
const currentStrokeWidth = toRef(penEntry, 'width')
const sliderValue = ref(Math.log2(props.strokeWidth)) // Linear slider value that maps to exponential width

// The pen grows a little with its stroke width. The hand-set tip offsets were
// measured on a pen of the base size, so they grow by the same factor.
const PEN_BASE_REM = 2.3
const penSizeRem = computed(() => PEN_BASE_REM + currentStrokeWidth.value / 40)
const penFontSize = computed(() => `${penSizeRem.value}rem`)
const penScale = computed(() => penSizeRem.value / PEN_BASE_REM)

// The drawn pencil reports its own point, the emoji pens keep the hand-set one.
const tipOffsetX = computed(() => glyphTip.value ? glyphTip.value.x : props.tipOffsetX * penScale.value)
const tipOffsetY = computed(() => glyphTip.value ? glyphTip.value.y : props.tipOffsetY * penScale.value)

/** One frame at 60 Hz, the grace the tip loop keeps past the declared ease. */
const ONE_FRAME_MS = 16
/** Strokes are smooth lines, so a denser band would cost memory and show nothing more. */
const MAX_PIXEL_RATIO = 2
/** How long the window must stay at one size before the band is built again. */
const RESIZE_DELAY_MS = 150
/** Points are kept to a tenth of a pixel, which keeps the saved strokes small. */
const POINT_PRECISION = 10
/** A move shorter than this, in CSS pixels, adds no point to the stroke. */
const MIN_POINT_DISTANCE = 1

let tipFrame: number | null = null
let resizeTimeout: number | null = null
let currentPath: Point[] = []
// Where the cursor holds the pen: a fraction of the pen while it is picked up,
// pixels while it is dragged
let gripRatio = { x: 0.5, y: 0.5 }
let dragGrip = { x: 20, y: 20 }
let pickUpListeners: AbortController | null = null
let stopSupabaseSync: (() => void) | null = null
let isUnmounted = false

const currentUserId = getUserId()

// --- Touch support -------------------------------------------------------
// On a phone there is no cursor to carry a pen around, so all pens of a canvas
// share one toolbar: tap a pen to take it in hand, then draw with one finger
// and scroll with two. One instance (the first one mounted) renders that
// toolbar and owns the touch layer for the whole page.
const registry = getPenRegistry(effectiveCanvasId)
const registryId = ref(effectivePenId)
// The pointer can change under a page that is already open: a browser that
// turns its device toolbar on, or a tablet that gains a mouse. The query is
// followed rather than read once, so the toolbar arrives without a reload.
const isTouch = useMediaQuery(TOUCH_POINTER_QUERY)
const touchEnabled = computed(() => props.mobile && isTouch.value)
const isToolbarOwner = computed(() => registry.ownerId.value === registryId.value)
const activePen = computed(() => registry.pens.find(pen => pen.id === registry.activeId.value) ?? null)
const showTouchHint = ref(false)
const touchHintKey = 'drawable-pen-touch-hint'

const touchLayer = ref<HTMLElement>()
let drawingTouchId: number | null = null
let gestureIsScroll = false
let touchPen: PenEntry | null = null
let hintTimeout: number | null = null

// Global state to track which pen is currently picked up.
// Server render has no window, so it gets a fresh local object per render.
const globalPickedUpPen = typeof window === 'undefined'
  ? { penId: null }
  : ((window as any).__drawablePenPickedUp__ ||= { penId: null })

const globalCanvases = typeof window === 'undefined'
  ? {}
  : ((window as any).__drawablePenCanvases__ ||= {})
const canvasData = (globalCanvases[effectiveCanvasId] ||= {
  strokes: [] as Stroke[],
  canvas: null as HTMLCanvasElement | null,
  ctx: null as CanvasRenderingContext2D | null,
  redoStack: [] as Stroke[], // Stack of individual strokes that can be redone
  top: 0, // Where the canvas band sits in the page
  height: 0, // How tall that band is, in CSS pixels
  docHeight: 0, // Page height without the canvas itself
  undoHandlerRegistered: false,
  scrollHandlerRegistered: false,
  supabaseLoaded: false, // Track if we've already loaded from Supabase for this canvas
  channel: null as RealtimeChannel | null, // One realtime channel per canvas, opened by the first pen
  // The stroke a pen of this canvas is drawing, not saved yet. Any pen can
  // repaint the band, so the stroke lives here and not in the pen that draws it.
  liveStroke: null as DrawableStroke | null,
  strokeBounds: new WeakMap<DrawableStroke, { minY: number, maxY: number }>(),
})
const allStrokes: Stroke[] = canvasData.strokes
// Whether this instance owns the canvas and the shared window handlers
let ownsCanvas = false
let ownsUndoHandler = false
let ownsScrollHandler = false

/** The page height, measured without the canvas, which sits in the page too. */
function measureDocumentHeight() {
  const canvas = canvasData.canvas
  const display = canvas?.style.display
  if (canvas)
    canvas.style.display = 'none'
  const height = document.documentElement.scrollHeight
  if (canvas)
    canvas.style.display = display ?? ''
  return height
}

/** Where a band of the given height sits when the page is at this offset. */
function bandTopFor(scrollY: number) {
  const height = canvasData.height
  const middle = Math.round(scrollY - (height - window.innerHeight) / 2)
  const lowest = Math.max(0, canvasData.docHeight - height)
  return Math.min(Math.max(middle, 0), lowest)
}

/**
 * The canvas covers a band of the page twice the height of the viewport, at the
 * screen's pixel density, with the context scaled back to CSS pixels. The band
 * belongs to the page, not to the viewport, so the browser carries it along
 * while the page scrolls: no drawing code runs during a scroll, and the strokes
 * cannot fall behind the text. Only a scroll that leaves the band moves it.
 */
function sizeCanvas(canvas: HTMLCanvasElement) {
  const ratio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO)
  const width = window.innerWidth

  canvasData.docHeight = measureDocumentHeight()
  const height = Math.min(window.innerHeight * 2, Math.max(window.innerHeight, canvasData.docHeight))

  canvas.width = Math.round(width * ratio)
  canvas.height = Math.round(height * ratio)
  canvas.style.width = `${width}px`
  canvas.style.height = `${height}px`
  // A wide window centers the page, and the canvas sits in the page, while the
  // points count from the left edge of the window.
  canvas.style.left = `${-((canvas.offsetParent as HTMLElement | null)?.offsetLeft ?? 0)}px`
  canvasData.height = height
  canvasData.top = bandTopFor(window.scrollY)
  placeBand(canvas)

  const canvasCtx = canvas.getContext('2d')
  if (canvasCtx) {
    // Resizing the bitmap resets the context, so the scale and the line style
    // are applied again here.
    canvasCtx.setTransform(ratio, 0, 0, ratio, 0, 0)
    canvasCtx.lineCap = 'round'
    canvasCtx.lineJoin = 'round'
  }
  return canvasCtx
}

/** Moves the canvas to the place in the page that canvasData.top gives. */
function placeBand(canvas: HTMLCanvasElement) {
  const transform = `translateY(${canvasData.top}px)`
  if (canvas.style.transform !== transform)
    canvas.style.transform = transform
}

/** Whether the stroke reaches into the band. Its vertical extent is measured once per stroke. */
function reachesBand(stroke: DrawableStroke) {
  let bounds = canvasData.strokeBounds.get(stroke)
  if (!bounds) {
    let minY = Infinity
    let maxY = -Infinity
    for (const point of stroke.points) {
      if (point.y < minY)
        minY = point.y
      if (point.y > maxY)
        maxY = point.y
    }
    bounds = { minY, maxY }
    canvasData.strokeBounds.set(stroke, bounds)
  }
  return bounds.maxY >= canvasData.top && bounds.minY <= canvasData.top + canvasData.height
}

function redrawAll() {
  const { ctx: sharedCtx, canvas: sharedCanvas } = canvasData
  if (!sharedCtx || !sharedCanvas)
    return

  sharedCtx.clearRect(0, 0, window.innerWidth, canvasData.height)
  placeBand(sharedCanvas)

  for (const stroke of allStrokes) {
    if (reachesBand(stroke))
      drawStroke(sharedCtx, stroke, { scrollY: canvasData.top })
  }
  if (canvasData.liveStroke)
    drawStroke(sharedCtx, canvasData.liveStroke, { scrollY: canvasData.top })

  sharedCtx.globalCompositeOperation = 'source-over'
}

/**
 * Draws a stroke that was added after all the others. Strokes are drawn in
 * order, so this gives the same pixels as a full redraw.
 */
function drawOnTop(stroke: DrawableStroke) {
  const sharedCtx = canvasData.ctx
  if (sharedCtx && reachesBand(stroke))
    drawStroke(sharedCtx, stroke, { scrollY: canvasData.top })
}

/**
 * The canvas writes an opaque color back as #rrggbb and a translucent one as
 * rgba(), so it tells the two apart for every way of writing a color.
 */
function isTranslucent(color: string) {
  const sharedCtx = canvasData.ctx
  if (!sharedCtx)
    return true
  sharedCtx.fillStyle = color
  return !String(sharedCtx.fillStyle).startsWith('#')
}

function notifyReset() {
  window.dispatchEvent(new CustomEvent('toolsReset', { detail: { canvasId: effectiveCanvasId } }))
}

function handleToolsReset(e: Event) {
  // Reset this pen instance when the local reset event is triggered
  if ((e as CustomEvent).detail?.canvasId === effectiveCanvasId) {
    returnPen()
    moveOnly.value = false
    isDragging.value = false
    if (isDrawing.value)
      endPath()
  }
}

onMounted(() => {
  if (!canvasData.canvas && canvasRef.value) {
    canvasData.canvas = canvasRef.value
    ownsCanvas = true
    // Canvas is viewport-sized, not document-sized
    canvasData.ctx = sizeCanvas(canvasData.canvas)

    if (allStrokes.length > 0)
      redrawAll()

    window.addEventListener('resize', handleResize)
    window.addEventListener('keydown', handleClearCommand)

    if (!canvasData.undoHandlerRegistered) {
      window.addEventListener('keydown', handleUndoRedo, { capture: true })
      canvasData.undoHandlerRegistered = true
      ownsUndoHandler = true
    }

    if (!canvasData.scrollHandlerRegistered) {
      window.addEventListener('scroll', handleScroll, { passive: true })
      canvasData.scrollHandlerRegistered = true
      ownsScrollHandler = true
    }
  }
  else if (canvasRef.value) {
    canvasRef.value.style.display = 'none'
  }

  // All pen instances need to listen for reset events
  window.addEventListener('toolsReset', handleToolsReset)

  if (props.mobile)
    registryId.value = registerPen(effectiveCanvasId, penEntry)

  nextTick(measureGlyphTip)
  loadFromHash()
  // Only load from Supabase if cloudStorage is enabled
  if (props.cloudStorage && effectiveCloudStorageId)
    loadFromSupabase()

  // setupSupabaseSync is async (it awaits the lazily-loaded client), so its
  // cleanup is stored for the plain onUnmounted below instead of being
  // registered here: Vue only accepts lifecycle hook registration
  // synchronously within a hook callback, not after an await.
  void setupSupabaseSync().then((cleanup) => {
    // The visitor can leave the page before the client has loaded.
    if (isUnmounted)
      cleanup?.()
    else
      stopSupabaseSync = cleanup ?? null
  })
})

onUnmounted(() => {
  isUnmounted = true

  // A click on a link can take the page away while the pen is still in hand.
  if (isDragging.value)
    endDrag()
  if (isPickedUp.value)
    putDownPen()
  if (isDrawing.value)
    endPath()

  stopSupabaseSync?.()

  if (props.mobile)
    unregisterPen(effectiveCanvasId, registryId.value)
  if (hintTimeout)
    clearTimeout(hintTimeout)
  if (resizeTimeout)
    clearTimeout(resizeTimeout)
  if (tipFrame !== null)
    cancelAnimationFrame(tipFrame)

  window.removeEventListener('resize', handleResize)
  window.removeEventListener('toolsReset', handleToolsReset)
  window.removeEventListener('keydown', handleClearCommand)

  // Only the instance that registered the shared handlers may remove them;
  // other instances hold different function identities for the same canvas.
  if (ownsUndoHandler) {
    window.removeEventListener('keydown', handleUndoRedo, { capture: true })
    canvasData.undoHandlerRegistered = false
  }
  if (ownsScrollHandler) {
    window.removeEventListener('scroll', handleScroll)
    canvasData.scrollHandlerRegistered = false
  }

  // The canvas data stays on the window for the next visit, so the bitmap is
  // released here and not left to the garbage collector.
  if (ownsCanvas && canvasData.canvas) {
    canvasData.canvas.width = 0
    canvasData.canvas.height = 0
    canvasData.canvas = null
    canvasData.ctx = null
    // The channel closes with the page, so the next visit reads the strokes
    // that others add or remove until then.
    canvasData.supabaseLoaded = false
  }
})

/**
 * Works out where the ink leaves a drawn pencil, as an offset from the corner
 * of the pen.
 *
 * Both the point and that corner are taken on the screen, and only the distance
 * between them is kept. An offset inside the pen holds in the page as well,
 * while a position on the screen would not: the page itself is shifted against
 * the screen here, because the root carries a filter.
 *
 * The corner is worked out from the middle of the pen, since a tilt turns the
 * pen about its middle and leaves that point where it is.
 */
function measureGlyphTip() {
  const pen = penRef.value
  const glyph = pen?.querySelector('svg') as SVGSVGElement | null
  const screen = glyph?.getScreenCTM?.()
  if (!usesPenGlyph(props.penEmoji) || !pen || !glyph || !screen) {
    glyphTip.value = null
    return
  }

  const point = glyph.createSVGPoint()
  point.x = PEN_GLYPH_TIP.x
  point.y = PEN_GLYPH_TIP.y
  const tip = point.matrixTransform(screen)

  const style = getComputedStyle(pen)
  const rect = pen.getBoundingClientRect()
  const width = Number.parseFloat(style.width) || rect.width
  const height = Number.parseFloat(style.height) || rect.height
  const transform = style.transform === 'none' ? null : new DOMMatrixReadOnly(style.transform)
  const middleX = rect.left + rect.width / 2 - (transform?.e ?? 0)
  const middleY = rect.top + rect.height / 2 - (transform?.f ?? 0)

  glyphTip.value = {
    x: tip.x - (middleX - width / 2),
    y: tip.y - (middleY - height / 2),
  }
}

/**
 * Follows the point through the ease that tilts and grows the pen in the hand.
 * One reading taken as the pen is taken up holds the point of the pen still
 * standing upright, and the ink then leaves the paper beside the drawn point
 * for as long as the pen is held.
 *
 * The loop ends on the transition of the pen, and at the latest when the
 * duration the pen declares has run out. A transform that never changes fires
 * no transition, and that deadline is what stops the loop then.
 */
function trackGlyphTip() {
  const pen = penRef.value
  if (!pen || !usesPenGlyph(props.penEmoji))
    return

  // The pen may declare a duration per transitioned property. The point is
  // settled only once the slowest of them has run out.
  const seconds = getComputedStyle(pen).transitionDuration
    .split(',')
    .reduce((slowest, each) => Math.max(slowest, Number.parseFloat(each) || 0), 0)
  const deadline = performance.now() + seconds * 1000 + ONE_FRAME_MS
  if (tipFrame !== null)
    cancelAnimationFrame(tipFrame)

  const step = () => {
    measureGlyphTip()
    tipFrame = performance.now() < deadline ? requestAnimationFrame(step) : null
  }
  step()
}

/** Ends the loop early, once the pen reports that it has settled. */
function settleGlyphTip() {
  if (tipFrame !== null) {
    cancelAnimationFrame(tipFrame)
    tipFrame = null
  }
  measureGlyphTip()
}

// The pen eases into the hand, so the point is followed until it has settled.
watch(
  () => [isPickedUp.value, isDragging.value, isDetached.value, currentStrokeWidth.value],
  () => nextTick(trackGlyphTip),
)

function handleResize() {
  if (resizeTimeout)
    clearTimeout(resizeTimeout)
  resizeTimeout = window.setTimeout(resizeBand, RESIZE_DELAY_MS)
}

function resizeBand() {
  resizeTimeout = null
  const { canvas: sharedCanvas } = canvasData
  if (!sharedCanvas)
    return

  // A phone hides and shows its address bar as the page scrolls, which changes
  // the viewport height alone. The band is half a viewport taller than it needs
  // to be, so it still covers the page and needs no rebuild.
  if (sharedCanvas.style.width === `${window.innerWidth}px` && window.innerHeight <= canvasData.height)
    return

  // Resize canvas to match viewport
  canvasData.ctx = sizeCanvas(sharedCanvas)
  redrawAll()
}

function handleScroll() {
  // The browser carries the band along with the page, so a scroll inside the
  // band costs nothing at all.
  if (scrollY >= canvasData.top && scrollY + window.innerHeight <= canvasData.top + canvasData.height)
    return

  // The page can have grown since the band was measured.
  if (scrollY + window.innerHeight > canvasData.docHeight)
    canvasData.docHeight = measureDocumentHeight()

  canvasData.top = bandTopFor(scrollY)
  redrawAll()
}

let typedChars = ''
let typedTimeout: number | null = null

function handleClearCommand(e: KeyboardEvent) {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)
    return

  // Ignore modifier keys
  if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Tab', 'Escape'].includes(e.key))
    return

  typedChars += e.key

  typedChars = typedChars.slice(-6)

  if (typedTimeout)
    clearTimeout(typedTimeout)
  typedTimeout = window.setTimeout(() => typedChars = '', 2000)

  const lowerChars = typedChars.toLowerCase()

  if (lowerChars.includes('reset')) {
    typedChars = ''
    notifyReset()
  }
  else if (lowerChars.includes('share')) {
    typedChars = ''
    exportToHash()
  }
}

function handleUndoRedo(e: KeyboardEvent) {
  // Don't interfere with typing in input fields
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)
    return

  if ((e.ctrlKey || e.metaKey) && !e.shiftKey) {
    if (e.key === 'z' || e.key === 'Z') {
      e.preventDefault()
      e.stopPropagation()
      undo()
    }
    else if (e.key === 'y' || e.key === 'Y') {
      e.preventDefault()
      e.stopPropagation()
      redo()
    }
  }
  // Also support Ctrl+Shift+Z for redo
  else if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'z' || e.key === 'Z')) {
    e.preventDefault()
    e.stopPropagation()
    redo()
  }
}

async function undo() {
  // Find the last stroke by current user
  let lastUserStrokeIndex = -1
  for (let i = allStrokes.length - 1; i >= 0; i--) {
    if (allStrokes[i].userId === currentUserId) {
      lastUserStrokeIndex = i
      break
    }
  }

  if (lastUserStrokeIndex === -1)
    return // No strokes by current user to undo

  // The screen and the other visitors change at once; the backend follows,
  // and a failed delete puts the stroke back.
  const removedStroke = allStrokes[lastUserStrokeIndex]
  allStrokes.splice(lastUserStrokeIndex, 1)
  canvasData.redoStack.push(removedStroke)
  redrawAll()
  broadcastStroke('stroke_removed', removedStroke)

  try {
    await deleteStrokeFromSupabase(removedStroke.id)
  }
  catch (error) {
    console.error('Failed to delete stroke from backend:', error)
    removeFrom(canvasData.redoStack, removedStroke)
    allStrokes.splice(Math.min(lastUserStrokeIndex, allStrokes.length), 0, removedStroke)
    redrawAll()
    broadcastStroke('stroke_added', removedStroke)
  }
}

async function redo() {
  const strokeToRestore = canvasData.redoStack.pop()
  if (!strokeToRestore)
    return

  allStrokes.push(strokeToRestore)
  redrawAll()
  broadcastStroke('stroke_added', strokeToRestore)

  try {
    await saveStrokeToSupabase(strokeToRestore)
  }
  catch (error) {
    console.error('Failed to save stroke to backend:', error)
    removeFrom(allStrokes, strokeToRestore)
    canvasData.redoStack.push(strokeToRestore)
    redrawAll()
    broadcastStroke('stroke_removed', strokeToRestore)
  }
}

function broadcastStroke(event: 'stroke_added' | 'stroke_removed', stroke: Stroke) {
  canvasData.channel?.send({ type: 'broadcast', event, payload: { stroke } })
}

/** Removes the stroke itself; a remote change can have moved it in the list. */
function removeFrom(strokes: Stroke[], stroke: Stroke) {
  const index = strokes.indexOf(stroke)
  if (index !== -1)
    strokes.splice(index, 1)
}

// The drawing travels in the URL as URL-encoded JSON. Typing "share" copies
// such a link; opening one replaces the strokes on the page.
function exportToHash() {
  const url = `${location.origin}${location.pathname}#draw=${encodeURIComponent(JSON.stringify(allStrokes))}`
  navigator.clipboard.writeText(url)
}

function loadFromHash() {
  const match = location.hash.match(/#draw=(.+)/)
  if (!match)
    return
  try {
    const data: Stroke[] = JSON.parse(decodeURIComponent(match[1]))
    allStrokes.length = 0
    allStrokes.push(...data)
    redrawAll()
  }
  catch {
    // Not a drawing this build can read; the page keeps its own strokes.
  }
}

// Save a single stroke to Supabase (one row per stroke). Throws when the save
// fails, so that the caller can take the local change back.
async function saveStrokeToSupabase(stroke: Stroke) {
  if (!effectiveCloudStorageId)
    return

  const supabase = await getSupabase()
  if (!supabase)
    return

  // The row id is left to the database
  const { error } = await supabase.from('strokes').insert({
    canvas_id: effectiveCloudStorageId,
    stroke_id: stroke.id,
    user_id: stroke.userId,
    points: stroke.points,
    color: stroke.color,
    width: stroke.width,
    eraser: stroke.eraser,
  })
  if (error)
    throw error
}

// Delete a stroke from Supabase (for undo). Throws when the delete fails.
async function deleteStrokeFromSupabase(strokeId: string) {
  if (!effectiveCloudStorageId)
    return

  const supabase = await getSupabase()
  if (!supabase)
    return

  const { error } = await supabase.from('strokes')
    .delete()
    .eq('stroke_id', strokeId)
  if (error)
    throw error
}

async function loadFromSupabase() {
  if (!effectiveCloudStorageId)
    return

  const strokesBefore = new Set(allStrokes)

  const supabase = await getSupabase()
  if (!supabase)
    return

  // Check if this canvas has already loaded from Supabase
  if (canvasData.supabaseLoaded)
    return

  // Mark as loading immediately to prevent duplicate fetches from other pen instances
  canvasData.supabaseLoaded = true
  canvasData.canvas?.classList.add('loading')

  try {
    const rows = await fetchAllRows((from, to) => supabase
      .from('strokes')
      .select('stroke_id, points, color, width, eraser, user_id, created_at', { count: 'exact' })
      .eq('canvas_id', effectiveCloudStorageId)
      .order('created_at', { ascending: true })
      .order('stroke_id', { ascending: true })
      .range(from, to))

    // Strokes drawn or received during the request stay on top
    const loadedIds = new Set(rows.map(row => row.stroke_id))
    const strokesSince = allStrokes.filter(stroke => !strokesBefore.has(stroke) && !loadedIds.has(stroke.id))
    // Convert database rows to Stroke format
    const loadedStrokes = rows.map((row): Stroke => ({
      id: row.stroke_id,
      points: row.points,
      color: row.color,
      width: row.width,
      eraser: row.eraser,
      userId: row.user_id,
      timestamp: new Date(row.created_at).getTime(),
    }))
    allStrokes.length = 0
    allStrokes.push(...loadedStrokes.filter(isDrawable), ...strokesSince)
    redrawAll()
  }
  catch (e) {
    console.error('Supabase load failed:', e)
    // Reset flag on error so it can be retried
    canvasData.supabaseLoaded = false
  }
  finally {
    canvasData.canvas?.classList.remove('loading')
  }
}
/**
 * Opens the canvas's realtime channel, once per canvas. supabase-js hands the
 * same channel back for the same topic, so a second pen would only add a
 * second copy of every handler and each remote stroke would land twice.
 */
async function setupSupabaseSync() {
  if (!effectiveCloudStorageId || canvasData.channel)
    return

  const supabase = await getSupabase()
  // Another pen of this canvas may have opened the channel during the await
  if (!supabase || canvasData.channel)
    return

  canvasData.channel = supabase
    .channel(`drawing:${effectiveCloudStorageId}:strokes`, { config: { broadcast: { self: false } } })
    .on('broadcast', { event: 'stroke_added' }, ({ payload }) => {
      if (isDrawable(payload.stroke)) {
        allStrokes.push(payload.stroke)
        drawOnTop(payload.stroke)
      }
    })
    .on('broadcast', { event: 'stroke_removed' }, ({ payload }) => {
      const index = allStrokes.findIndex(s => s.id === payload.stroke?.id)
      if (index !== -1) {
        allStrokes.splice(index, 1)
        redrawAll()
      }
    })
    .subscribe()

  return () => {
    if (canvasData.channel) {
      supabase.removeChannel(canvasData.channel)
      canvasData.channel = null
    }
  }
}

function startDrag(e: MouseEvent) {
  // Legacy drag-and-draw mode
  if (props.dragAndDraw) {
    startDragLegacy(e)
    return
  }

  // New mode: left-click to pick up only
  if (e.button === 0 && !isPickedUp.value) { // Left click to pick up
    e.preventDefault()
    pickUpPen(e)
  }
}

function setNavLinksDisplay(display: string) {
  for (const id of ['projects', 'notes']) {
    const link = document.getElementById(id)
    if (link)
      link.style.display = display
  }
}

function showControls() {
  controlsVisible.value = true
  setNavLinksDisplay('none')
}
function hideControls() {
  controlsVisible.value = false
  setNavLinksDisplay('')
}

function pickUpPen(e: MouseEvent) {
  const rect = penRef.value?.getBoundingClientRect()
  if (!rect)
    return

  // Check if another pen is already picked up
  if (globalPickedUpPen.penId && globalPickedUpPen.penId !== effectivePenId)
    return

  // Mark this pen as picked up globally
  globalPickedUpPen.penId = effectivePenId

  isPickedUp.value = true
  isDetached.value = true
  showControls()

  // The grip is kept as a fraction of the pen, so it holds when the pen grows
  const offsetX = e.clientX - rect.left
  const offsetY = e.clientY - rect.top
  gripRatio = { x: offsetX / rect.width, y: offsetY / rect.height }

  penPosition.value = { x: e.clientX - offsetX, y: e.clientY - offsetY }

  pickUpListeners = new AbortController()
  const { signal } = pickUpListeners
  window.addEventListener('mousemove', handlePenMove, { signal })
  window.addEventListener('mousedown', handlePenMouseDown, { signal })
  window.addEventListener('mouseup', handlePenMouseUp, { signal })
  window.addEventListener('contextmenu', handleRightClick, { signal })
  // Capture, because the undo handler stops the event before it bubbles
  window.addEventListener('keydown', showPressedKey, { signal, capture: true })
  window.addEventListener('keyup', clearPressedKeys, { signal, capture: true })
  window.addEventListener('blur', clearPressedKeys, { signal })
}

function showPressedKey(e: KeyboardEvent) {
  pressedKeys.value.add(e.key === 'Control' ? 'CTRL' : e.key.toUpperCase())
}

/** Clears all keys at once: macOS reports no keyup for a letter held with Cmd. */
function clearPressedKeys() {
  pressedKeys.value.clear()
}

/** Leaves the pen where it is; a right click does this. */
function putDownPen() {
  clearPressedKeys()
  isPickedUp.value = false
  hideControls()

  if (globalPickedUpPen.penId === effectivePenId)
    globalPickedUpPen.penId = null

  pickUpListeners?.abort()
  pickUpListeners = null
}

/** Puts the pen down and sends it back to its place in the margin. */
function returnPen() {
  putDownPen()
  isDetached.value = false
  penPosition.value = { x: 0, y: 0 }
}

function handlePenMove(e: MouseEvent) {
  if (!isPickedUp.value)
    return

  const rect = penRef.value?.getBoundingClientRect()
  const offsetX = rect ? rect.width * gripRatio.x : 20
  const offsetY = rect ? rect.height * gripRatio.y : 20

  penPosition.value = { x: e.clientX - offsetX, y: e.clientY - offsetY }

  // Draw if mouse is down
  if (isDrawing.value) {
    drawAtPosition(e, offsetX, offsetY)
  }
}

function handlePenMouseDown(e: MouseEvent) {
  if (e.button === 0 && isPickedUp.value && !e.defaultPrevented) { // Left click while picked up
    e.preventDefault()
    startDrawing()
  }
}

function handlePenMouseUp(e: MouseEvent) {
  if (e.button === 0 && isDrawing.value) { // Left click release
    e.preventDefault()
    endDrawing()
  }
}

function handleRightClick(e: MouseEvent) {
  if (isPickedUp.value) {
    e.preventDefault()
    putDownPen()
  }
}

function startDrawing() {
  measureGlyphTip()

  // Use the pen's current position plus the tip offset
  const point = roundPoint(
    penPosition.value.x + window.scrollX + tipOffsetX.value,
    penPosition.value.y + window.scrollY + tipOffsetY.value,
  )
  startPath(point, penEntry)
  paintDot(point, penEntry)
}

function drawAtPosition(e: MouseEvent, offsetX: number, offsetY: number) {
  if (!isDrawing.value)
    return
  extendPath(roundPoint(
    e.clientX + window.scrollX + tipOffsetX.value - offsetX,
    e.clientY + window.scrollY + tipOffsetY.value - offsetY,
  ), penEntry)
}

function endDrawing() {
  if (!isDrawing.value)
    return
  const path = endPath()
  if (path.length > 0)
    saveStroke(makeStroke(path, penEntry))
}

// Legacy mode uses same drag function with different setup
function startDragLegacy(e: MouseEvent) {
  const rect = penRef.value?.getBoundingClientRect()
  if (!rect)
    return

  if (!isDetached.value) {
    isDetached.value = true
    penPosition.value = { x: rect.left, y: rect.top }
  }

  measureGlyphTip()
  isDragging.value = true
  moveOnly.value = e.shiftKey

  e.preventDefault()

  dragGrip = { x: e.clientX - rect.left, y: e.clientY - rect.top }

  window.addEventListener('mousemove', drag)
  window.addEventListener('mouseup', endDrag)
}

function drag(e: MouseEvent) {
  if (!isDragging.value)
    return

  const { x: offsetX, y: offsetY } = dragGrip
  penPosition.value = { x: e.clientX - offsetX, y: e.clientY - offsetY }

  const point = roundPoint(
    e.clientX + window.scrollX + tipOffsetX.value - offsetX,
    e.clientY + window.scrollY + tipOffsetY.value - offsetY,
  )

  if (moveOnly.value) {
    // The pen is carried without drawing; the next line starts where it lands
  }
  else if (!isDrawing.value) {
    startPath(point, penEntry)
  }
  else {
    extendPath(point, penEntry)
  }
}

function endDrag() {
  if (isDrawing.value) {
    const path = endPath()
    if (path.length > 0)
      saveStroke(makeStroke(path, penEntry))
  }

  isDragging.value = false
  moveOnly.value = false

  window.removeEventListener('mousemove', drag)
  window.removeEventListener('mouseup', endDrag)
}

function handleWidthChange(e: Event) {
  const target = e.target as HTMLInputElement
  const linearValue = Number(target.value)
  sliderValue.value = linearValue
  currentStrokeWidth.value = 2 ** linearValue
}

function makeStroke(points: Point[], pen: PenInk): Stroke {
  return {
    id: crypto.randomUUID(),
    points: [...points],
    color: pen.color,
    width: pen.width,
    eraser: pen.eraser,
    userId: currentUserId,
    timestamp: Date.now(),
  }
}

/**
 * Keeps the stroke and shows it to the other visitors at once. The backend
 * follows, and a failed save takes the stroke back off the page.
 */
async function saveStroke(stroke: Stroke) {
  canvasData.redoStack.length = 0
  allStrokes.push(stroke)

  // The live paint lays the line down in short steps. A translucent line is
  // darker where two steps overlap, so it is painted again as one path. The
  // eraser is applied again the same way.
  if (stroke.eraser || isTranslucent(stroke.color))
    redrawAll()

  broadcastStroke('stroke_added', stroke)

  try {
    await saveStrokeToSupabase(stroke)
  }
  catch (error) {
    console.error('Failed to save stroke to backend:', error)
    removeFrom(allStrokes, stroke)
    redrawAll()
    broadcastStroke('stroke_removed', stroke)
  }
}

// --- Painting ------------------------------------------------------------
// Every way of drawing, by cursor, by drag or by finger, paints through these
// two. The saved strokes are repainted by drawStroke; these only put the ink
// down while the stroke is still being drawn.

interface Point { x: number, y: number }
type PenInk = Pick<PenEntry, 'color' | 'width' | 'eraser'>

function paintSegment(from: Point, to: Point, pen: PenInk) {
  const sharedCtx = canvasData.ctx
  if (!sharedCtx)
    return

  const top = canvasData.top

  sharedCtx.globalCompositeOperation = pen.eraser ? 'destination-out' : 'source-over'
  sharedCtx.strokeStyle = pen.eraser ? 'rgba(0,0,0,1)' : pen.color
  sharedCtx.lineWidth = pen.width
  sharedCtx.lineCap = 'round'
  sharedCtx.lineJoin = 'round'
  sharedCtx.beginPath()
  sharedCtx.moveTo(from.x, from.y - top)
  sharedCtx.lineTo(to.x, to.y - top)
  sharedCtx.stroke()
}

/** A click or tap without movement still leaves a dot. */
function paintDot(point: Point, pen: PenInk) {
  paintSegment(point, { x: point.x + 0.1, y: point.y + 0.1 }, pen)
}

function roundPoint(x: number, y: number): Point {
  return {
    x: Math.round(x * POINT_PRECISION) / POINT_PRECISION,
    y: Math.round(y * POINT_PRECISION) / POINT_PRECISION,
  }
}

/** Starts the stroke in progress and shares it with the other pens of the canvas. */
function startPath(point: Point, pen: PenInk) {
  currentPath = [point]
  canvasData.liveStroke = { points: currentPath, color: pen.color, width: pen.width, eraser: pen.eraser }
  isDrawing.value = true
}

/** Adds a point and paints the step to it, unless it lies too close to the last point. */
function extendPath(point: Point, pen: PenInk) {
  const last = currentPath[currentPath.length - 1]
  if (Math.hypot(point.x - last.x, point.y - last.y) < MIN_POINT_DISTANCE)
    return
  currentPath.push(point)
  paintSegment(last, point, pen)
}

/** Ends the stroke in progress and returns its points. */
function endPath() {
  const path = currentPath
  currentPath = []
  canvasData.liveStroke = null
  isDrawing.value = false
  return path
}

// --- Touch drawing -------------------------------------------------------

function documentPoint(touch: Touch) {
  return roundPoint(touch.clientX + window.scrollX, touch.clientY + window.scrollY)
}

function startTouchStroke(touch: Touch) {
  const pen = activePen.value
  if (!pen)
    return

  // A copy keeps the stroke on the settings it started with, even if the
  // toolbar changes color or width while the finger is down.
  touchPen = { ...pen }
  const point = documentPoint(touch)
  startPath(point, touchPen)
  paintDot(point, touchPen)
}

function extendTouchStroke(touch: Touch) {
  if (!isDrawing.value || !touchPen)
    return

  extendPath(documentPoint(touch), touchPen)
}

function finishTouchStroke() {
  if (isDrawing.value) {
    const path = endPath()
    if (touchPen && path.length > 0)
      saveStroke(makeStroke(path, touchPen))
  }
  touchPen = null
}

function cancelTouchStroke() {
  if (!isDrawing.value)
    return

  endPath()
  touchPen = null
  // Repaints the saved strokes, which drops the line that was abandoned.
  redrawAll()
}

function findTouch(list: TouchList, id: number) {
  return [...list].find(touch => touch.identifier === id)
}

/**
 * One finger draws, and the page must hold still under it. Two fingers belong
 * to the browser: the gesture is left alone, so the page scrolls, throws and
 * pinches exactly as it does everywhere else.
 */
function handleTouchStart(e: TouchEvent) {
  if (!activePen.value)
    return

  if (e.touches.length > 1) {
    cancelTouchStroke()
    drawingTouchId = null
    gestureIsScroll = true
    return
  }

  gestureIsScroll = false
  const touch = e.changedTouches[0]
  drawingTouchId = touch.identifier
  startTouchStroke(touch)
}

function handleTouchMove(e: TouchEvent) {
  if (gestureIsScroll || drawingTouchId === null)
    return

  if (e.touches.length > 1) {
    cancelTouchStroke()
    drawingTouchId = null
    gestureIsScroll = true
    return
  }

  const touch = findTouch(e.changedTouches, drawingTouchId)
  if (!touch)
    return

  // The line follows the finger, so the page must not scroll with it.
  if (e.cancelable)
    e.preventDefault()

  extendTouchStroke(touch)
}

function handleTouchEnd(e: TouchEvent) {
  if (drawingTouchId !== null && findTouch(e.changedTouches, drawingTouchId)) {
    finishTouchStroke()
    drawingTouchId = null
  }

  if (e.touches.length === 0)
    gestureIsScroll = false
}

function handleTouchCancel() {
  cancelTouchStroke()
  drawingTouchId = null
  gestureIsScroll = false
}

// Drawing needs touchmove to be cancelable, which Vue's template listeners are
// not, so the layer takes its listeners directly.
watch(touchLayer, (layer, previous) => {
  if (previous) {
    previous.removeEventListener('touchstart', handleTouchStart)
    previous.removeEventListener('touchmove', handleTouchMove)
    previous.removeEventListener('touchend', handleTouchEnd)
    previous.removeEventListener('touchcancel', handleTouchCancel)
  }
  if (layer) {
    layer.addEventListener('touchstart', handleTouchStart, { passive: false })
    layer.addEventListener('touchmove', handleTouchMove, { passive: false })
    layer.addEventListener('touchend', handleTouchEnd)
    layer.addEventListener('touchcancel', handleTouchCancel)
  }
})

function selectTouchPen(id: string) {
  registry.activeId.value = id
  showHintOnce()
}

function putDownTouchPen() {
  cancelTouchStroke()
  drawingTouchId = null
  gestureIsScroll = false
  registry.activeId.value = null
  registry.open.value = false
}

/** Explains the two-finger gesture the first time a pen is taken in hand. */
function showHintOnce() {
  try {
    if (localStorage.getItem(touchHintKey))
      return
    localStorage.setItem(touchHintKey, '1')
  }
  catch {
    // A browser that blocks storage shows the hint every time, which is fine.
  }

  showTouchHint.value = true
  if (hintTimeout)
    clearTimeout(hintTimeout)
  hintTimeout = window.setTimeout(() => showTouchHint.value = false, 5000)
}
</script>

<template>
  <canvas ref="canvasRef" class="drawing-canvas" />

  <span
    class="pen-inline-container"
    :class="{ 'legacy-mode': dragAndDraw }"
  >
    <span
      ref="penRef"
      class="pen-emoji"
      :class="{ 'dragging': isDragging, 'picked-up': isPickedUp, 'drawing': isDrawing }"
      :style="{
        ...(isDetached ? { position: 'fixed', left: `${penPosition.x}px`, top: `${penPosition.y}px` } : {}),
        color: currentStrokeColor,
        fontSize: penFontSize,
      }"
      @mousedown="startDrag"
      @transitionend="settleGlyphTip"
    >
      <PenGlyph v-if="usesPenGlyph(penEmoji)" />
      <template v-else>{{ penEmoji }}</template>
    </span>
  </span>

  <!-- Control panel when pen is picked up (new mode only) -->
  <div
    v-if="controlsVisible && !props.dragAndDraw"
    class="pen-controls-container font-mono z-1000"
    @mousedown.stop @mouseup.stop @click.stop @contextmenu.stop
  >
    <button v-for="group in keyGroups" :key="group.label" class="whitespace-nowrap" @click="group.action">
      <span class="flex gap-1">
        <kbd
          v-for="(key, position) in group.keys"
          :key="position"
          :class="{ pressed: pressedKeys.has(key.toUpperCase()) }"
        >{{ key }}</kbd>
      </span>
      {{ group.label }}
    </button>
    <div class="pen-controls-items">
      <input
        v-model.number="sliderValue"
        type="range"
        min="0"
        max="8"
        step="0.1"
        @input="handleWidthChange"
      >
      <span>{{ Math.round(currentStrokeWidth) }}px</span>
      <input
        v-if="!props.eraserMode"
        v-model="currentStrokeColor"
        type="color"
      >
    </div>
  </div>

  <!-- Touch layer: catches the finger while a pen is in hand -->
  <div
    v-if="touchEnabled && isToolbarOwner && activePen"
    ref="touchLayer"
    class="pen-touch-layer"
    @contextmenu.prevent
  />

  <!-- One shared toolbar for every pen of this canvas -->
  <PenToolbar
    v-if="touchEnabled && isToolbarOwner && registry.pens.length"
    :pens="registry.pens"
    :active-id="registry.activeId.value"
    :open="registry.open.value"
    :hint="showTouchHint && !!activePen"
    @update:open="registry.open.value = $event"
    @select="selectTouchPen"
    @put-down="putDownTouchPen"
    @undo="undo"
  />
</template>

<style>
:root {
  --pen-filter: drop-shadow(0 2px 4px rgba(255, 127, 255, 0.5));
  --pen-transform: scale(1.15) rotate(-8deg);
}

html.dark {
  --pen-filter: invert(1) drop-shadow(0 2px 4px rgba(255, 127, 255, 0.5));
}
</style>

<style scoped>
html.dark .drawing-canvas {
  filter: invert(1);
}

.drawing-canvas {
  position: absolute;
  top: 0;
  left: 0;
  pointer-events: none;
  /* Directly below the header (40), so its blur covers the ink. */
  z-index: 39;
  transition: opacity 0.5s;
}

/* Held back while the strokes load, so the ink fades in as the view counts do. */
.drawing-canvas.loading {
  opacity: 0;
}
.pen-inline-container {
  line-height: 0;
  /* Remove fixed dimensions to allow pen to grow/shrink with stroke width */
  min-width: 2.5rem;
  min-height: 2.5rem;
  z-index: 999;
  /* Not baseline: an inline-block re-anchors to its bottom edge once its child
     leaves the flow, which moves the line the pen stands in. */
  vertical-align: bottom;
}

/* New control scheme: pens fixed on the side */
.pen-inline-container:not(.legacy-mode) {
  position: fixed;
  left: 1rem;
}

/* Stack pens vertically using nth-of-type (only for new mode) */
.pen-inline-container:not(.legacy-mode):nth-of-type(1) {
  top: 6rem;
}
.pen-inline-container:not(.legacy-mode):nth-of-type(2) {
  top: calc(6rem + 4rem);
}
.pen-inline-container:not(.legacy-mode):nth-of-type(3) {
  top: calc(6rem + 8rem);
}
.pen-inline-container:not(.legacy-mode):nth-of-type(4) {
  top: calc(6rem + 12rem);
}
.pen-inline-container:not(.legacy-mode):nth-of-type(5) {
  top: calc(6rem + 16rem);
}
.pen-inline-container:not(.legacy-mode):nth-of-type(6) {
  top: calc(6rem + 20rem);
}
.pen-inline-container:not(.legacy-mode):nth-of-type(7) {
  top: calc(6rem + 24rem);
}
.pen-inline-container:not(.legacy-mode):nth-of-type(8) {
  top: calc(6rem + 28rem);
}
.pen-inline-container:not(.legacy-mode):nth-of-type(9) {
  top: calc(6rem + 32rem);
}
.pen-inline-container:not(.legacy-mode):nth-of-type(10) {
  top: calc(6rem + 36rem);
}

/* Legacy mode: pens positioned inline where placed */
.pen-inline-container.legacy-mode {
  position: relative;
  display: inline-block;
}

/* The cursor-driven pen and its panel have no meaning without a pointer;
   touch devices get the toolbar below instead. The query hides the pens before
   the first paint, so it repeats TOUCH_POINTER_QUERY of logics/pens.ts, which
   is what brings the toolbar in. Change the two together. */
@media (hover: none) and (pointer: coarse) {
  .pen-emoji,
  .pen-controls-container {
    display: none !important;
  }
}

.pen-touch-layer {
  position: fixed;
  inset: 0;
  z-index: 997;
  /* The browser keeps its own scrolling and pinching for two fingers. A single
     finger is taken over by the drawing handlers. */
  touch-action: pan-x pan-y pinch-zoom;
  -webkit-tap-highlight-color: transparent;
  -webkit-user-select: none;
  user-select: none;
}

.pen-emoji {
  display: inline-block;
  /* font-size is now dynamic, set via inline style */
  user-select: none;
  transition: transform 0.2s ease;
  filter: var(--pen-filter, drop-shadow(0 2px 4px rgba(0, 0, 0, 0.2)));
  line-height: 1;
  transform: var(--pen-transform);
  cursor: grabbing;
  z-index: 10000;
}

[class='pen-emoji'] {
  cursor: grab;
  transform: unset;
}

.pen-controls-container {
  position: fixed;
  top: 0;
  left: 50%;
  transform: translateX(-50%);
  right: auto;
  pointer-events: auto;
  display: flex;
  gap: 1rem;
  padding: 1.75rem;

  button {
    cursor: pointer;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    border: 0;
    font-size: 0.75rem;
  }
  kbd {
    border: 1px solid var(--fg);
    border-bottom-width: 2px;
    padding: 0 0.3em;
    font: inherit;
  }
  button:active kbd,
  kbd.pressed {
    background: var(--fg);
    color: var(--c-bg);
  }
  .pen-controls-items {
    display: flex;
    gap: 1rem;
    align-items: center;
    flex-wrap: nowrap;
    label {
      gap: 0.5rem;
    }
    input {
      cursor: pointer;
    }
    input[type='range'] {
      width: 40%;
    }
    input[type='color'] {
      height: 2rem;
      width: 2rem;
      background: transparent;
      padding: 0;
    }
  }
}
</style>
