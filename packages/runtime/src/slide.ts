/**
 * Pure presentation model (EX01).
 *
 * Stable identifiers (`slideId`, `shapeId`) are strictly separated from
 * array indices, selection state, and viewport position.
 * Unsupported source parts are preserved verbatim without mutation.
 */

export type SlideId = string
export type ShapeId = string
export type DeckId = string
export type RevisionId = string
export type PresentationRole = 'audience' | 'presenter'
export type SourceFormat = 'pptx' | 'ppt'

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
  readonly kind: 'solid' | 'image' | 'none'
  readonly value?: string
}

export interface Slide {
  readonly slideId: SlideId
  readonly hidden: boolean
  readonly notes: string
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

export function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value
  }
  Object.freeze(value)
  for (const key of Object.keys(value as Record<string, unknown>)) {
    deepFreeze((value as Record<string, unknown>)[key])
  }
  return value
}

export function findSlideIndexById(deck: Deck, slideId: SlideId): number {
  return deck.slides.findIndex((slide) => slide.slideId === slideId)
}

export function findSlideById(deck: Deck, slideId: SlideId): Slide | undefined {
  return deck.slides.find((slide) => slide.slideId === slideId)
}

function collectShapeIds(
  shapes: readonly Shape[],
  slideId: SlideId,
  seen: Set<ShapeId>,
  issues: DeckValidationIssue[],
  prefix: string,
): void {
  shapes.forEach((shape, index) => {
    const path = `${prefix}[${index}]`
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

    if (!Number.isFinite(shape.layerOrder)) {
      issues.push({
        code: 'invalid_layer_order',
        path: `${path}.layerOrder`,
        message: `Shape "${shape.shapeId}" must have a finite layerOrder`,
      })
    }

    const { x, y, width, height } = shape.geometry
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width < 0 ||
      height < 0
    ) {
      issues.push({
        code: 'invalid_geometry',
        path: `${path}.geometry`,
        message: `Shape "${shape.shapeId}" has invalid geometry`,
      })
    }

    if (shape.kind === 'group') {
      collectShapeIds(shape.children, slideId, seen, issues, `${path}.children`)
    }
  })
}

export function validateDeck(deck: Deck): DeckValidationIssue[] {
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

  const seenSlides = new Set<SlideId>()
  deck.slides.forEach((slide, index) => {
    const path = `slides[${index}]`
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

    const seenShapes = new Set<ShapeId>()
    collectShapeIds(slide.shapes, slide.slideId, seenShapes, issues, `${path}.shapes`)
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
