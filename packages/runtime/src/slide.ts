/**
 * Pure presentation model (EX01).
 *
 * Stable identifiers (`slideId`, `shapeId`) are strictly separated from
 * array indices, selection state, and viewport position.
 * Unsupported source parts are preserved verbatim without mutation.
 * Strictly DOM-free and browser-safe (zero Node built-ins).
 */

export type SlideId = string
export type ShapeId = string
export type DeckId = string
export type RevisionId = string
export type PresentationRole = 'audience' | 'presenter'
export type SourceFormat = 'pptx' | 'ppt'

export interface SlideBudgetLimits {
  readonly maxSlides: number
  readonly maxShapesPerSlide: number
  readonly maxGroupDepth: number
  readonly maxPayloadBytes: number
  readonly maxTableCells: number
  readonly maxTextRunsPerShape: number
  readonly maxAnimationsPerSlide: number
}

export const SLIDE_LIMITS: Readonly<SlideBudgetLimits> = Object.freeze({
  maxSlides: 250,
  maxShapesPerSlide: 200,
  maxGroupDepth: 12,
  maxPayloadBytes: 16 * 1024 * 1024,
  maxTableCells: 2_500,
  maxTextRunsPerShape: 500,
  maxAnimationsPerSlide: 250,
})

const UNSAFE_URL_RE = /^\s*(?:javascript|vbscript|file|blob):|^\s*data:(?:text\/html|image\/svg\+xml)/i

export function isUnsafeUrl(value: string): boolean {
  return UNSAFE_URL_RE.test(value)
}

export interface Geometry {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly rotation?: number
}

export interface FontSpec {
  readonly family: string
  readonly sizePt: number
  readonly bold?: boolean
  readonly italic?: boolean
  readonly color?: string
}

export interface TextRun {
  readonly text: string
  readonly font: FontSpec
}

export interface TextShape {
  readonly kind: 'text'
  readonly shapeId: ShapeId
  readonly layerOrder: number
  readonly geometry: Geometry
  readonly runs: readonly TextRun[]
  readonly name?: string
}

export interface ImageShape {
  readonly kind: 'image'
  readonly shapeId: ShapeId
  readonly layerOrder: number
  readonly geometry: Geometry
  readonly assetRef: string
  readonly mimeType: string
  readonly altText?: string
  readonly name?: string
}

export interface TableCell {
  readonly row: number
  readonly col: number
  readonly text: string
  readonly rowSpan?: number
  readonly colSpan?: number
  readonly font?: FontSpec
}

export interface TableShape {
  readonly kind: 'table'
  readonly shapeId: ShapeId
  readonly layerOrder: number
  readonly geometry: Geometry
  readonly rows: number
  readonly cols: number
  readonly cells: readonly TableCell[]
  readonly name?: string
}

export interface ChartSeries {
  readonly name: string
  readonly values: readonly number[]
}

export interface ChartShape {
  readonly kind: 'chart'
  readonly shapeId: ShapeId
  readonly layerOrder: number
  readonly geometry: Geometry
  readonly chartType: 'bar' | 'line' | 'pie' | 'area' | 'scatter'
  readonly title?: string
  readonly categories: readonly string[]
  readonly series: readonly ChartSeries[]
  readonly name?: string
}

export interface GroupShape {
  readonly kind: 'group'
  readonly shapeId: ShapeId
  readonly layerOrder: number
  readonly geometry: Geometry
  readonly children: readonly Shape[]
  readonly name?: string
}

export interface UnsupportedSourcePart {
  readonly partRef: string
  readonly contentType: string
  readonly reason: string
  readonly rawXmlOrPayload: string
}

export interface UnsupportedShape {
  readonly kind: 'unsupported'
  readonly shapeId: ShapeId
  readonly layerOrder: number
  readonly geometry: Geometry
  readonly part: UnsupportedSourcePart
  readonly name?: string
}

export type Shape =
  | TextShape
  | ImageShape
  | TableShape
  | ChartShape
  | GroupShape
  | UnsupportedShape

export interface AnimationDescriptor {
  readonly animationId: string
  readonly targetShapeId: ShapeId
  readonly trigger: 'onClick' | 'withPrevious' | 'afterPrevious'
  readonly effectType: string
  readonly durationMs?: number
  readonly supported: boolean
}

export interface SlideBackground {
  readonly kind: 'solid' | 'image' | 'gradient' | 'none'
  readonly value?: string
}

export interface Slide {
  readonly slideId: SlideId
  readonly hidden: boolean
  readonly notes: string
  readonly layout?: string
  readonly background: SlideBackground
  readonly shapes: readonly Shape[]
  readonly animations?: readonly AnimationDescriptor[]
  readonly unsupportedParts?: readonly UnsupportedSourcePart[]
}

export interface Deck {
  readonly deckId: DeckId
  readonly revision: RevisionId
  readonly title: string
  readonly sourceFormat: SourceFormat
  readonly convertedFromFormat?: SourceFormat
  readonly slideWidth: number
  readonly slideHeight: number
  readonly slides: readonly Slide[]
  readonly unsupportedParts?: readonly UnsupportedSourcePart[]
}

export type WarningCode =
  | 'font_substituted'
  | 'unsupported_animation'
  | 'unsupported_element'

export interface DiagnosticWarning {
  readonly code: WarningCode
  readonly severity: 'info' | 'warning'
  readonly slideId?: SlideId
  readonly shapeId?: ShapeId
  readonly message: string
  readonly details?: Readonly<Record<string, string | number | boolean>>
}

/**
 * Selection state is independent from slide/shape indices and deck revision.
 */
export interface SelectionState {
  readonly selectedSlideId: SlideId | null
  readonly selectedShapeIds: readonly ShapeId[]
}

/**
 * Per-host viewport state is independent from deck identity and content.
 */
export interface ViewportState {
  readonly hostId: string
  readonly role: PresentationRole
  readonly scrollX: number
  readonly scrollY: number
  readonly zoom: number
  readonly width: number
  readonly height: number
}

export interface ViewState {
  readonly selection: SelectionState
  readonly viewport: ViewportState
}

export interface DeckValidationIssue {
  readonly code: string
  readonly path: string
  readonly message: string
}

export function createViewState(
  hostId: string,
  role: PresentationRole,
  initialSlideId: SlideId | null = null,
): ViewState {
  return {
    selection: {
      selectedSlideId: initialSlideId,
      selectedShapeIds: [],
    },
    viewport: {
      hostId,
      role,
      scrollX: 0,
      scrollY: 0,
      zoom: 1,
      width: 1280,
      height: 720,
    },
  }
}

export function withSelection(
  viewState: ViewState,
  selectedSlideId: SlideId | null,
  selectedShapeIds: readonly ShapeId[] = [],
): ViewState {
  return {
    ...viewState,
    selection: {
      selectedSlideId,
      selectedShapeIds: [...selectedShapeIds],
    },
  }
}

export function withViewport(
  viewState: ViewState,
  patch: Partial<Omit<ViewportState, 'hostId'>>,
): ViewState {
  return {
    ...viewState,
    viewport: {
      ...viewState.viewport,
      ...patch,
    },
  }
}

export function deepClone<T>(value: T): T {
  if (typeof globalThis.structuredClone === 'function') {
    return globalThis.structuredClone(value)
  }
  return JSON.parse(JSON.stringify(value)) as T
}

export function deepFreeze<T>(value: T, seen: WeakSet<object> = new WeakSet()): T {
  if (value === null || typeof value !== 'object') {
    return value
  }
  const obj = value as object
  if (seen.has(obj)) {
    return value
  }
  seen.add(obj)
  if (!Object.isFrozen(obj)) {
    Object.freeze(obj)
  }
  for (const key of Object.keys(value as Record<string, unknown>)) {
    deepFreeze((value as Record<string, unknown>)[key], seen)
  }
  return value
}

export function findSlideIndexById(deck: Deck, slideId: SlideId): number {
  return deck.slides.findIndex((slide) => slide.slideId === slideId)
}

export function findSlideById(deck: Deck, slideId: SlideId): Slide | undefined {
  return deck.slides.find((slide) => slide.slideId === slideId)
}

export function findShapeInShapes(shapes: readonly Shape[], shapeId: ShapeId): Shape | undefined {
  for (const shape of shapes) {
    if (shape.shapeId === shapeId) {
      return shape
    }
    if (shape.kind === 'group') {
      const nested = findShapeInShapes(shape.children, shapeId)
      if (nested !== undefined) {
        return nested
      }
    }
  }
  return undefined
}

export function collectAllShapeIds(shapes: readonly Shape[], out: Set<ShapeId> = new Set()): Set<ShapeId> {
  for (const shape of shapes) {
    out.add(shape.shapeId)
    if (shape.kind === 'group') {
      collectAllShapeIds(shape.children, out)
    }
  }
  return out
}

export function countShapesRecursive(shapes: readonly Shape[]): number {
  let total = 0
  for (const shape of shapes) {
    total += 1
    if (shape.kind === 'group') {
      total += countShapesRecursive(shape.children)
    }
  }
  return total
}

export function containsUnsupportedShape(shapes: readonly Shape[]): boolean {
  for (const shape of shapes) {
    if (shape.kind === 'unsupported') {
      return true
    }
    if (shape.kind === 'group' && containsUnsupportedShape(shape.children)) {
      return true
    }
  }
  return false
}

export function collectUnsupportedPartsFromShapes(
  shapes: readonly Shape[],
  out: UnsupportedSourcePart[] = [],
): UnsupportedSourcePart[] {
  for (const shape of shapes) {
    if (shape.kind === 'unsupported') {
      out.push(deepClone(shape.part))
    } else if (shape.kind === 'group') {
      collectUnsupportedPartsFromShapes(shape.children, out)
    }
  }
  return out
}

export function validateFontSpec(font: FontSpec, path: string, issues: DeckValidationIssue[]): void {
  if (!font || typeof font !== 'object') {
    issues.push({ code: 'invalid_font', path, message: 'Font specification must be an object' })
    return
  }
  if (typeof font.family !== 'string' || font.family.trim().length === 0) {
    issues.push({ code: 'invalid_font_family', path: `${path}.family`, message: 'Font family must be non-empty' })
  }
  if (typeof font.sizePt !== 'number' || !Number.isFinite(font.sizePt) || font.sizePt <= 0) {
    issues.push({ code: 'invalid_font_size', path: `${path}.sizePt`, message: 'Font sizePt must be a finite number > 0' })
  }
}

export function validateTextRuns(
  runs: readonly TextRun[],
  path: string,
  issues: DeckValidationIssue[],
  limits: SlideBudgetLimits = SLIDE_LIMITS,
): void {
  if (!Array.isArray(runs)) {
    issues.push({ code: 'invalid_runs', path, message: 'Text runs must be an array' })
    return
  }
  if (runs.length > limits.maxTextRunsPerShape) {
    issues.push({ code: 'budget_exceeded', path, message: `Text runs exceed maximum of ${limits.maxTextRunsPerShape}` })
  }
  runs.forEach((run, idx) => {
    const runPath = `${path}[${idx}]`
    if (!run || typeof run !== 'object' || typeof run.text !== 'string') {
      issues.push({ code: 'invalid_run', path: runPath, message: 'Text run must contain a string text property' })
      return
    }
    validateFontSpec(run.font, `${runPath}.font`, issues)
  })
}

export function validateBackground(
  background: SlideBackground,
  path: string,
  issues: DeckValidationIssue[],
): void {
  if (!background || typeof background !== 'object') {
    issues.push({ code: 'invalid_background', path, message: 'Slide background must be an object' })
    return
  }
  if (
    background.kind !== 'solid'
    && background.kind !== 'image'
    && background.kind !== 'gradient'
    && background.kind !== 'none'
  ) {
    issues.push({ code: 'invalid_background', path: `${path}.kind`, message: 'Invalid slide background kind' })
    return
  }
  if (background.value !== undefined) {
    if (typeof background.value !== 'string') {
      issues.push({ code: 'invalid_background', path: `${path}.value`, message: 'Background value must be a string' })
    } else if (background.kind === 'image' && isUnsafeUrl(background.value)) {
      issues.push({ code: 'unsafe_url', path: `${path}.value`, message: 'Disallowed URL scheme in slide background' })
    }
  }
}

export function validateShape(
  shape: Shape,
  slideId: SlideId,
  seen: Set<ShapeId>,
  issues: DeckValidationIssue[],
  path: string,
  depth = 0,
  counter: { count: number } = { count: 0 },
  limits: SlideBudgetLimits = SLIDE_LIMITS,
): void {
  if (!shape || typeof shape !== 'object') {
    issues.push({ code: 'invalid_shape', path, message: 'Shape must be an object' })
    return
  }
  if (depth > limits.maxGroupDepth) {
    issues.push({
      code: 'max_group_depth_exceeded',
      path,
      message: `Group nesting depth exceeds limit of ${limits.maxGroupDepth}`,
    })
    return
  }
  counter.count += 1
  if (counter.count > limits.maxShapesPerSlide) {
    issues.push({
      code: 'max_shapes_exceeded',
      path,
      message: `Slide "${slideId}" exceeds maximum of ${limits.maxShapesPerSlide} shapes`,
    })
  }

  if (typeof shape.shapeId !== 'string' || shape.shapeId.trim().length === 0) {
    issues.push({
      code: 'empty_shape_id',
      path: `${path}.shapeId`,
      message: `Shape on slide "${slideId}" must have a non-empty shapeId`,
    })
  } else if (seen.has(shape.shapeId)) {
    issues.push({
      code: 'duplicate_shape_id',
      path: `${path}.shapeId`,
      message: `Duplicate shapeId "${shape.shapeId}" on slide "${slideId}"`,
    })
  } else {
    seen.add(shape.shapeId)
  }

  if (typeof shape.layerOrder !== 'number' || !Number.isFinite(shape.layerOrder)) {
    issues.push({
      code: 'invalid_layer_order',
      path: `${path}.layerOrder`,
      message: `Shape "${shape.shapeId}" must have a finite layerOrder`,
    })
  }

  const geometry = shape.geometry
  if (
    !geometry
    || typeof geometry !== 'object'
    || !Number.isFinite(geometry.x)
    || !Number.isFinite(geometry.y)
    || !Number.isFinite(geometry.width)
    || !Number.isFinite(geometry.height)
    || geometry.width < 0
    || geometry.height < 0
    || (geometry.rotation !== undefined && !Number.isFinite(geometry.rotation))
  ) {
    issues.push({
      code: 'invalid_geometry',
      path: `${path}.geometry`,
      message: `Shape "${shape.shapeId}" has invalid geometry`,
    })
  }

  switch (shape.kind) {
    case 'text':
      validateTextRuns(shape.runs, `${path}.runs`, issues, limits)
      break

    case 'image':
      if (typeof shape.assetRef !== 'string' || shape.assetRef.trim().length === 0) {
        issues.push({ code: 'invalid_image', path: `${path}.assetRef`, message: 'Image assetRef must be non-empty' })
      } else if (isUnsafeUrl(shape.assetRef)) {
        issues.push({ code: 'unsafe_url', path: `${path}.assetRef`, message: 'Disallowed URL scheme in image assetRef' })
      }
      if (typeof shape.mimeType !== 'string' || shape.mimeType.trim().length === 0) {
        issues.push({ code: 'invalid_image', path: `${path}.mimeType`, message: 'Image mimeType must be non-empty' })
      }
      break

    case 'table':
      if (
        !Number.isInteger(shape.rows)
        || !Number.isInteger(shape.cols)
        || shape.rows <= 0
        || shape.cols <= 0
        || shape.rows * shape.cols > limits.maxTableCells
      ) {
        issues.push({
          code: 'invalid_table_dimensions',
          path,
          message: `Table "${shape.shapeId}" has invalid dimensions`,
        })
      }
      if (!Array.isArray(shape.cells)) {
        issues.push({ code: 'invalid_table_cells', path: `${path}.cells`, message: 'Table cells must be an array' })
      } else {
        shape.cells.forEach((cell, idx) => {
          const cellPath = `${path}.cells[${idx}]`
          const rowSpan = cell.rowSpan ?? 1
          const colSpan = cell.colSpan ?? 1
          if (
            !Number.isInteger(cell.row)
            || !Number.isInteger(cell.col)
            || !Number.isInteger(rowSpan)
            || !Number.isInteger(colSpan)
            || cell.row < 0
            || cell.col < 0
            || rowSpan < 1
            || colSpan < 1
            || cell.row + rowSpan > shape.rows
            || cell.col + colSpan > shape.cols
          ) {
            issues.push({
              code: 'invalid_table_cell_bounds',
              path: cellPath,
              message: `Table cell (${cell.row},${cell.col}) exceeds table bounds`,
            })
          }
          if (typeof cell.text !== 'string') {
            issues.push({ code: 'invalid_table_cell', path: `${cellPath}.text`, message: 'Table cell text must be a string' })
          }
          if (cell.font !== undefined) {
            validateFontSpec(cell.font, `${cellPath}.font`, issues)
          }
        })
      }
      break

    case 'chart': {
      const validTypes = new Set(['bar', 'line', 'pie', 'area', 'scatter'])
      if (!validTypes.has(shape.chartType)) {
        issues.push({ code: 'invalid_chart', path: `${path}.chartType`, message: 'Unsupported chartType' })
      }
      if (!Array.isArray(shape.categories) || !Array.isArray(shape.series)) {
        issues.push({ code: 'invalid_chart', path, message: 'Chart categories and series must be arrays' })
      } else {
        const expectedLen = shape.categories.length
        shape.series.forEach((series, idx) => {
          const seriesPath = `${path}.series[${idx}]`
          if (typeof series.name !== 'string' || !Array.isArray(series.values)) {
            issues.push({ code: 'invalid_chart_series', path: seriesPath, message: 'Chart series must have name and values' })
            return
          }
          if (expectedLen > 0 && series.values.length !== expectedLen) {
            issues.push({
              code: 'chart_series_length_mismatch',
              path: `${seriesPath}.values`,
              message: `Series "${series.name}" length (${series.values.length}) does not match categories length (${expectedLen})`,
            })
          }
          if (!series.values.every((v: unknown) => typeof v === 'number' && Number.isFinite(v))) {
            issues.push({
              code: 'invalid_chart_value',
              path: `${seriesPath}.values`,
              message: `Series "${series.name}" contains non-finite values`,
            })
          }
        })
      }
      break
    }

    case 'group':
      if (!Array.isArray(shape.children)) {
        issues.push({ code: 'invalid_group', path: `${path}.children`, message: 'Group children must be an array' })
      } else {
        shape.children.forEach((child, idx) => {
          validateShape(child, slideId, seen, issues, `${path}.children[${idx}]`, depth + 1, counter, limits)
        })
      }
      break

    case 'unsupported':
      if (
        !shape.part
        || typeof shape.part.partRef !== 'string'
        || shape.part.partRef.trim().length === 0
        || typeof shape.part.contentType !== 'string'
        || typeof shape.part.reason !== 'string'
        || typeof shape.part.rawXmlOrPayload !== 'string'
      ) {
        issues.push({ code: 'invalid_unsupported_part', path: `${path}.part`, message: 'Unsupported shape part metadata is invalid' })
      }
      break

    default:
      issues.push({ code: 'invalid_shape_kind', path: `${path}.kind`, message: 'Unknown shape kind' })
  }
}

export function validateSlide(
  slide: Slide,
  seenSlides: Set<SlideId>,
  issues: DeckValidationIssue[],
  path: string,
  limits: SlideBudgetLimits = SLIDE_LIMITS,
): void {
  if (!slide || typeof slide !== 'object') {
    issues.push({ code: 'invalid_slide', path, message: 'Slide must be an object' })
    return
  }
  if (!slide.slideId || slide.slideId.trim().length === 0) {
    issues.push({
      code: 'empty_slide_id',
      path: `${path}.slideId`,
      message: 'slideId must be non-empty',
    })
  } else if (seenSlides.has(slide.slideId)) {
    issues.push({
      code: 'duplicate_slide_id',
      path: `${path}.slideId`,
      message: `Duplicate slideId "${slide.slideId}"`,
    })
  } else {
    seenSlides.add(slide.slideId)
  }

  if (typeof slide.hidden !== 'boolean') {
    issues.push({ code: 'invalid_hidden', path: `${path}.hidden`, message: 'hidden must be a boolean' })
  }
  if (typeof slide.notes !== 'string') {
    issues.push({ code: 'invalid_notes', path: `${path}.notes`, message: 'notes must be a string' })
  }
  if (slide.layout !== undefined && (typeof slide.layout !== 'string' || slide.layout.trim().length === 0)) {
    issues.push({ code: 'invalid_layout', path: `${path}.layout`, message: 'layout must be a non-empty string' })
  }

  validateBackground(slide.background, `${path}.background`, issues)

  const seenShapes = new Set<ShapeId>()
  const counter = { count: 0 }
  if (!Array.isArray(slide.shapes)) {
    issues.push({ code: 'invalid_shapes', path: `${path}.shapes`, message: 'Slide shapes must be an array' })
  } else {
    slide.shapes.forEach((shape, idx) => {
      validateShape(shape, slide.slideId, seenShapes, issues, `${path}.shapes[${idx}]`, 0, counter, limits)
    })
  }

  if (slide.animations !== undefined) {
    if (!Array.isArray(slide.animations)) {
      issues.push({ code: 'invalid_animations', path: `${path}.animations`, message: 'animations must be an array' })
    } else {
      if (slide.animations.length > limits.maxAnimationsPerSlide) {
        issues.push({
          code: 'budget_exceeded',
          path: `${path}.animations`,
          message: `Animations exceed limit of ${limits.maxAnimationsPerSlide}`,
        })
      }
      slide.animations.forEach((anim, idx) => {
        const animPath = `${path}.animations[${idx}]`
        if (!anim.animationId || anim.animationId.trim().length === 0) {
          issues.push({ code: 'invalid_animation', path: `${animPath}.animationId`, message: 'animationId must be non-empty' })
        }
        if (!seenShapes.has(anim.targetShapeId)) {
          issues.push({
            code: 'invalid_animation_target',
            path: `${animPath}.targetShapeId`,
            message: `Animation "${anim.animationId}" targets unknown shapeId "${anim.targetShapeId}"`,
          })
        }
        if (anim.durationMs !== undefined && (!Number.isFinite(anim.durationMs) || anim.durationMs < 0)) {
          issues.push({
            code: 'invalid_animation_duration',
            path: `${animPath}.durationMs`,
            message: 'Animation durationMs must be finite and >= 0',
          })
        }
      })
    }
  }
}

export function validateDeck(
  deck: Deck,
  limits: SlideBudgetLimits = SLIDE_LIMITS,
): DeckValidationIssue[] {
  const issues: DeckValidationIssue[] = []
  if (!deck.deckId || deck.deckId.trim().length === 0) {
    issues.push({ code: 'empty_deck_id', path: 'deckId', message: 'deckId must be non-empty' })
  }
  if (!deck.revision || deck.revision.trim().length === 0) {
    issues.push({ code: 'empty_revision', path: 'revision', message: 'revision must be non-empty' })
  }
  if (!Number.isFinite(deck.slideWidth) || deck.slideWidth <= 0) {
    issues.push({ code: 'invalid_dimensions', path: 'slideWidth', message: 'slideWidth must be positive' })
  }
  if (!Number.isFinite(deck.slideHeight) || deck.slideHeight <= 0) {
    issues.push({ code: 'invalid_dimensions', path: 'slideHeight', message: 'slideHeight must be positive' })
  }

  try {
    const encodedBytes = new TextEncoder().encode(JSON.stringify(deck)).byteLength
    if (encodedBytes > limits.maxPayloadBytes) {
      issues.push({
        code: 'payload_too_large',
        path: '',
        message: `Deck payload (${encodedBytes} bytes) exceeds maximum of ${limits.maxPayloadBytes} bytes`,
      })
    }
  } catch {
    issues.push({ code: 'unserializable_deck', path: '', message: 'Deck must be JSON-serializable' })
  }

  if (!Array.isArray(deck.slides)) {
    issues.push({ code: 'invalid_slides', path: 'slides', message: 'slides must be an array' })
    return issues
  }
  if (deck.slides.length > limits.maxSlides) {
    issues.push({
      code: 'max_slides_exceeded',
      path: 'slides',
      message: `Slide count (${deck.slides.length}) exceeds maximum of ${limits.maxSlides}`,
    })
  }

  const seenSlides = new Set<SlideId>()
  deck.slides.forEach((slide, index) => {
    validateSlide(slide, seenSlides, issues, `slides[${index}]`, limits)
  })

  return issues
}

/**
 * Resolves the active slide ID safely after reordering or filtering.
 * Keeps `selectedSlideId` independent from numeric indices.
 */
export function resolveActiveSlideId(
  availableSlides: readonly { readonly slideId: SlideId }[],
  preferredSlideId: SlideId | null,
): SlideId | null {
  if (availableSlides.length === 0) {
    return null
  }
  if (preferredSlideId !== null && availableSlides.some((s) => s.slideId === preferredSlideId)) {
    return preferredSlideId
  }
  return availableSlides[0].slideId
}
