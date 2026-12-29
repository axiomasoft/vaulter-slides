/**
 * Platform-independent render tree builder and audience/presenter projections (EX01).
 *
 * Security & correctness guarantees:
 * - Zero UI/browser coupling; outputs strictly JSON-serializable, frozen trees.
 * - Audience projection and audience RenderTree strip speaker notes, hidden slides,
 *   sourceIndex, animations, slide.unsupportedParts, deck.unsupportedParts, and
 *   unsupported_animation warnings BEFORE crossing any IPC or serialization boundary.
 * - Deterministic layer ordering across hosts based on `layerOrder`, then `shapeId`.
 * - Table cell fonts receive resolved fallback families just like text runs.
 * - Recursive GroupShape traversal for rendering and unsupported-part preservation.
 */

import {
  collectUnsupportedPartsFromShapes,
  deepClone,
  deepFreeze,
  type ChartSeries,
  type Deck,
  type DiagnosticWarning,
  type FontSpec,
  type Geometry,
  type PresentationRole,
  type Shape,
  type ShapeId,
  type Slide,
  type SlideBackground,
  type SlideId,
  type TableCell,
  type UnsupportedSourcePart,
} from './slide.js'

export interface AudienceSlideProjection {
  readonly slideId: SlideId
  readonly audienceIndex: number
  readonly displayIndex: number
  readonly layout?: string
  readonly background: SlideBackground
  readonly shapes: readonly Shape[]
}

export interface PresenterSlideProjection {
  readonly slideId: SlideId
  readonly sourceIndex: number
  readonly displayIndex: number
  readonly hidden: boolean
  readonly notes: string
  readonly layout?: string
  readonly background: SlideBackground
  readonly shapes: readonly Shape[]
  readonly animations?: Slide['animations']
  readonly unsupportedParts?: readonly UnsupportedSourcePart[]
}

export interface AudienceDeckProjection {
  readonly role: 'audience'
  readonly deckId: string
  readonly revision: string
  readonly title: string
  readonly slideWidth: number
  readonly slideHeight: number
  readonly slides: readonly AudienceSlideProjection[]
}

export interface PresenterDeckProjection {
  readonly role: 'presenter'
  readonly deckId: string
  readonly revision: string
  readonly title: string
  readonly slideWidth: number
  readonly slideHeight: number
  readonly slides: readonly PresenterSlideProjection[]
  readonly unsupportedParts?: readonly UnsupportedSourcePart[]
}

export type RoleProjection = AudienceDeckProjection | PresenterDeckProjection

export interface RenderTextRun {
  readonly text: string
  readonly requestedFont: FontSpec
  readonly resolvedFontFamily: string
  readonly substituted: boolean
}

export interface RenderTableCell extends TableCell {
  readonly requestedFont?: FontSpec
  readonly resolvedFontFamily?: string
  readonly substituted?: boolean
}

interface RenderNodeBase {
  readonly shapeId: ShapeId
  readonly layerOrder: number
  readonly geometry: Geometry
  readonly name?: string
}

export interface RenderTextNode extends RenderNodeBase {
  readonly kind: 'text'
  readonly runs: readonly RenderTextRun[]
}

export interface RenderImageNode extends RenderNodeBase {
  readonly kind: 'image'
  readonly assetRef: string
  readonly mimeType: string
  readonly altText?: string
}

export interface RenderTableNode extends RenderNodeBase {
  readonly kind: 'table'
  readonly rows: number
  readonly cols: number
  readonly cells: readonly RenderTableCell[]
}

export interface RenderChartNode extends RenderNodeBase {
  readonly kind: 'chart'
  readonly chartType: 'bar' | 'line' | 'pie' | 'area' | 'scatter'
  readonly title?: string
  readonly categories: readonly string[]
  readonly series: readonly ChartSeries[]
}

export interface RenderGroupNode extends RenderNodeBase {
  readonly kind: 'group'
  readonly children: readonly RenderLayerNode[]
}

export interface RenderUnsupportedNode extends RenderNodeBase {
  readonly kind: 'unsupported'
  readonly partRef: string
  readonly contentType: string
  readonly reason: string
  readonly rawPreserved: true
}

export type RenderLayerNode =
  | RenderTextNode
  | RenderImageNode
  | RenderTableNode
  | RenderChartNode
  | RenderGroupNode
  | RenderUnsupportedNode

export interface RenderSlideNode {
  readonly slideId: SlideId
  readonly sourceIndex?: number
  readonly audienceIndex?: number
  readonly displayIndex: number
  readonly hidden: boolean
  readonly notes?: string
  readonly layout?: string
  readonly background: SlideBackground
  readonly layers: readonly RenderLayerNode[]
  readonly warnings: readonly DiagnosticWarning[]
}

export interface RenderTree {
  readonly deckId: string
  readonly revision: string
  readonly role: PresentationRole
  readonly title: string
  readonly slideWidth: number
  readonly slideHeight: number
  readonly slides: readonly RenderSlideNode[]
  readonly warnings: readonly DiagnosticWarning[]
  readonly preservedUnsupportedCount: number
}

export interface BuildRenderTreeOptions {
  readonly role: PresentationRole
  readonly availableFonts?: readonly string[]
  readonly fontFallbacks?: Readonly<Record<string, string>>
  readonly defaultFallbackFont?: string
}

export interface StaticDeckCopy {
  readonly copyKind: 'static-deck-copy'
  readonly sourceDeckId: string
  readonly exportedFromRevision: string
  readonly role: PresentationRole
  readonly renderTree: RenderTree
  readonly preservedUnsupportedParts: readonly UnsupportedSourcePart[]
}

const DEFAULT_FALLBACK_FONT = 'sans-serif'

function normalizeFontKey(family: string): string {
  return family.trim().toLowerCase()
}

function resolveFontFamily(
  requestedFamily: string,
  availableSet: ReadonlySet<string> | null,
  fallbackMap: ReadonlyMap<string, string>,
  defaultFallback: string,
): { resolved: string; substituted: boolean } {
  if (availableSet === null) {
    return { resolved: requestedFamily, substituted: false }
  }
  const key = normalizeFontKey(requestedFamily)
  if (availableSet.has(key)) {
    return { resolved: requestedFamily, substituted: false }
  }
  const mapped = fallbackMap.get(key)
  return { resolved: mapped ?? defaultFallback, substituted: true }
}

function sortShapesDeterministically(shapes: readonly Shape[]): Shape[] {
  return [...shapes]
    .map((shape): Shape => {
      if (shape.kind === 'group') {
        return {
          ...shape,
          children: sortShapesDeterministically(shape.children),
        }
      }
      return shape
    })
    .sort((a, b) => {
      if (a.layerOrder !== b.layerOrder) {
        return a.layerOrder - b.layerOrder
      }
      return a.shapeId.localeCompare(b.shapeId)
    })
}

/**
 * Strips presenter-only data (speaker notes, hidden slides, sourceIndex, animation schedules,
 * slide/deck unsupportedParts) for the audience role BEFORE crossing any IPC or serialization boundary.
 */
export function projectDeckForRole(deck: Deck, role: 'audience'): AudienceDeckProjection
export function projectDeckForRole(deck: Deck, role: 'presenter'): PresenterDeckProjection
export function projectDeckForRole(deck: Deck, role: PresentationRole): RoleProjection
export function projectDeckForRole(deck: Deck, role: PresentationRole): RoleProjection {
  if (role === 'audience') {
    const visibleSlides: AudienceSlideProjection[] = []
    for (const slide of deck.slides) {
      if (slide.hidden) {
        continue
      }
      const audienceIndex = visibleSlides.length
      const projectedSlide: AudienceSlideProjection = {
        slideId: slide.slideId,
        audienceIndex,
        displayIndex: audienceIndex,
        ...(slide.layout !== undefined ? { layout: slide.layout } : {}),
        background: deepClone(slide.background),
        shapes: deepClone(sortShapesDeterministically(slide.shapes)),
      }
      visibleSlides.push(projectedSlide)
    }

    return deepFreeze({
      role: 'audience',
      deckId: deck.deckId,
      revision: deck.revision,
      title: deck.title,
      slideWidth: deck.slideWidth,
      slideHeight: deck.slideHeight,
      slides: visibleSlides,
    })
  }

  const presenterSlides: PresenterSlideProjection[] = deck.slides.map((slide, sourceIndex) => ({
    slideId: slide.slideId,
    sourceIndex,
    displayIndex: sourceIndex,
    hidden: slide.hidden,
    notes: slide.notes,
    ...(slide.layout !== undefined ? { layout: slide.layout } : {}),
    background: deepClone(slide.background),
    shapes: deepClone(sortShapesDeterministically(slide.shapes)),
    ...(slide.animations && slide.animations.length > 0
      ? { animations: deepClone(slide.animations) }
      : {}),
    ...(slide.unsupportedParts && slide.unsupportedParts.length > 0
      ? { unsupportedParts: deepClone(slide.unsupportedParts) }
      : {}),
  }))

  return deepFreeze({
    role: 'presenter',
    deckId: deck.deckId,
    revision: deck.revision,
    title: deck.title,
    slideWidth: deck.slideWidth,
    slideHeight: deck.slideHeight,
    slides: presenterSlides,
    ...(deck.unsupportedParts && deck.unsupportedParts.length > 0
      ? { unsupportedParts: deepClone(deck.unsupportedParts) }
      : {}),
  })
}

/**
 * Runtime/IPC boundary guard proving an audience projection OR audience RenderTree
 * contains zero speaker notes, hidden slides, sourceIndex leaks, unsupportedParts,
 * or presenter animation diagnostics.
 */
export function assertNoAudienceLeak(
  projection: unknown,
  originalDeck?: Deck,
): void {
  if (projection === null || typeof projection !== 'object') {
    throw new Error('Audience payload must be a non-null object')
  }
  const candidate = projection as Record<string, unknown>
  if (candidate.role !== 'audience') {
    throw new Error(`Expected audience role, got "${String(candidate.role)}"`)
  }
  if ('unsupportedParts' in candidate) {
    throw new Error('Audience leak: deck-level unsupportedParts exposed to audience')
  }
  if (!Array.isArray(candidate.slides)) {
    throw new Error('Audience payload slides must be an array')
  }

  const checkWarnings = (warnings: unknown, scope: string): void => {
    if (!Array.isArray(warnings)) {
      return
    }
    for (const warning of warnings) {
      if (warning !== null && typeof warning === 'object') {
        const w = warning as Record<string, unknown>
        if (w.code === 'unsupported_animation') {
          throw new Error(`Audience leak: unsupported_animation warning exposed in ${scope}`)
        }
      }
    }
  }

  checkWarnings(candidate.warnings, 'deck.warnings')

  const hiddenSlideIds = new Set<string>(
    originalDeck ? originalDeck.slides.filter((s) => s.hidden).map((s) => s.slideId) : [],
  )

  for (let i = 0; i < candidate.slides.length; i++) {
    const slide = candidate.slides[i] as Record<string, unknown>
    if (slide === null || typeof slide !== 'object') {
      throw new Error(`Audience payload slide[${i}] must be an object`)
    }
    if ('notes' in slide) {
      throw new Error(`Audience leak: slide[${i}] ("${String(slide.slideId)}") contains notes`)
    }
    if ('animations' in slide) {
      throw new Error(`Audience leak: slide[${i}] ("${String(slide.slideId)}") exposes animations`)
    }
    if ('sourceIndex' in slide) {
      throw new Error(`Audience leak: slide[${i}] ("${String(slide.slideId)}") exposes sourceIndex`)
    }
    if ('unsupportedParts' in slide) {
      throw new Error(`Audience leak: slide[${i}] ("${String(slide.slideId)}") exposes unsupportedParts`)
    }
    if (slide.hidden === true) {
      throw new Error(`Audience leak: hidden slide "${String(slide.slideId)}" reached audience`)
    }
    if (typeof slide.slideId === 'string' && hiddenSlideIds.has(slide.slideId)) {
      throw new Error(`Audience leak: original hidden slide "${slide.slideId}" reached audience`)
    }
    if (typeof slide.displayIndex === 'number' && slide.displayIndex !== i) {
      throw new Error(`Audience leak: non-contiguous displayIndex ${slide.displayIndex} at slide[${i}]`)
    }
    checkWarnings(slide.warnings, `slide[${i}].warnings`)
  }
}

function buildLayerNode(
  shape: Shape,
  slideId: SlideId,
  availableSet: ReadonlySet<string> | null,
  fallbackMap: ReadonlyMap<string, string>,
  defaultFallback: string,
  warnings: DiagnosticWarning[],
  unsupportedCounter: { count: number },
): RenderLayerNode {
  const base: RenderNodeBase = {
    shapeId: shape.shapeId,
    layerOrder: shape.layerOrder,
    geometry: deepClone(shape.geometry),
    ...(shape.name !== undefined ? { name: shape.name } : {}),
  }

  switch (shape.kind) {
    case 'text': {
      const runs: RenderTextRun[] = shape.runs.map((run) => {
        const result = resolveFontFamily(
          run.font.family,
          availableSet,
          fallbackMap,
          defaultFallback,
        )
        if (result.substituted) {
          warnings.push({
            code: 'font_substituted',
            severity: 'warning',
            slideId,
            shapeId: shape.shapeId,
            message: `Font "${run.font.family}" is missing and was substituted with "${result.resolved}"`,
            details: {
              requestedFont: run.font.family,
              resolvedFont: result.resolved,
            },
          })
        }
        return {
          text: run.text,
          requestedFont: deepClone(run.font),
          resolvedFontFamily: result.resolved,
          substituted: result.substituted,
        }
      })
      return { ...base, kind: 'text', runs }
    }

    case 'image':
      return {
        ...base,
        kind: 'image',
        assetRef: shape.assetRef,
        mimeType: shape.mimeType,
        ...(shape.altText !== undefined ? { altText: shape.altText } : {}),
      }

    case 'table': {
      const cells: RenderTableCell[] = shape.cells.map((cell) => {
        if (cell.font) {
          const result = resolveFontFamily(
            cell.font.family,
            availableSet,
            fallbackMap,
            defaultFallback,
          )
          if (result.substituted) {
            warnings.push({
              code: 'font_substituted',
              severity: 'warning',
              slideId,
              shapeId: shape.shapeId,
              message: `Table cell font "${cell.font.family}" was substituted with "${result.resolved}"`,
              details: {
                requestedFont: cell.font.family,
                resolvedFont: result.resolved,
                row: cell.row,
                col: cell.col,
              },
            })
          }
          return {
            ...deepClone(cell),
            font: {
              ...deepClone(cell.font),
              family: result.resolved,
            },
            requestedFont: deepClone(cell.font),
            resolvedFontFamily: result.resolved,
            substituted: result.substituted,
          }
        }
        return deepClone(cell)
      })
      return {
        ...base,
        kind: 'table',
        rows: shape.rows,
        cols: shape.cols,
        cells,
      }
    }

    case 'chart':
      return {
        ...base,
        kind: 'chart',
        chartType: shape.chartType,
        ...(shape.title !== undefined ? { title: shape.title } : {}),
        categories: [...shape.categories],
        series: deepClone(shape.series),
      }

    case 'group': {
      const orderedChildren = sortShapesDeterministically(shape.children).map((child) =>
        buildLayerNode(
          child,
          slideId,
          availableSet,
          fallbackMap,
          defaultFallback,
          warnings,
          unsupportedCounter,
        ),
      )
      return {
        ...base,
        kind: 'group',
        children: orderedChildren,
      }
    }

    case 'unsupported': {
      unsupportedCounter.count += 1
      warnings.push({
        code: 'unsupported_element',
        severity: 'warning',
        slideId,
        shapeId: shape.shapeId,
        message: `Unsupported element "${shape.part.partRef}" (${shape.part.contentType}) preserved in source`,
        details: {
          partRef: shape.part.partRef,
          contentType: shape.part.contentType,
          reason: shape.part.reason,
        },
      })
      return {
        ...base,
        kind: 'unsupported',
        partRef: shape.part.partRef,
        contentType: shape.part.contentType,
        reason: shape.part.reason,
        rawPreserved: true,
      }
    }
  }
}

export function buildRenderTree(deck: Deck, options: BuildRenderTreeOptions): RenderTree {
  const isAudience = options.role === 'audience'
  const availableSet = options.availableFonts
    ? new Set(options.availableFonts.map(normalizeFontKey))
    : null

  const fallbackMap = new Map<string, string>()
  if (options.fontFallbacks) {
    for (const [requested, replacement] of Object.entries(options.fontFallbacks)) {
      fallbackMap.set(normalizeFontKey(requested), replacement)
    }
  }
  const defaultFallback = options.defaultFallbackFont ?? DEFAULT_FALLBACK_FONT

  const allWarnings: DiagnosticWarning[] = []
  const slides: RenderSlideNode[] = []
  const unsupportedCounter = {
    count: isAudience ? 0 : (deck.unsupportedParts?.length ?? 0),
  }

  deck.slides.forEach((slide, sourceIndex) => {
    if (isAudience && slide.hidden) {
      return
    }

    const slideWarnings: DiagnosticWarning[] = []

    if (!isAudience && slide.animations && slide.animations.length > 0) {
      for (const anim of slide.animations) {
        if (!anim.supported) {
          slideWarnings.push({
            code: 'unsupported_animation',
            severity: 'warning',
            slideId: slide.slideId,
            shapeId: anim.targetShapeId,
            message: `Animation "${anim.effectType}" (${anim.animationId}) is not supported in static view`,
            details: {
              animationId: anim.animationId,
              effectType: anim.effectType,
              trigger: anim.trigger,
            },
          })
        }
      }
    }

    if (!isAudience && slide.unsupportedParts && slide.unsupportedParts.length > 0) {
      for (const part of slide.unsupportedParts) {
        unsupportedCounter.count += 1
        slideWarnings.push({
          code: 'unsupported_element',
          severity: 'warning',
          slideId: slide.slideId,
          message: `Unsupported slide part "${part.partRef}" (${part.contentType}) preserved in source`,
          details: {
            partRef: part.partRef,
            contentType: part.contentType,
            reason: part.reason,
          },
        })
      }
    }

    const layers = sortShapesDeterministically(slide.shapes).map((shape) =>
      buildLayerNode(
        shape,
        slide.slideId,
        availableSet,
        fallbackMap,
        defaultFallback,
        slideWarnings,
        unsupportedCounter,
      ),
    )

    allWarnings.push(...slideWarnings)

    const displayIndex = slides.length
    const slideNode: RenderSlideNode = {
      slideId: slide.slideId,
      ...(isAudience ? { audienceIndex: displayIndex } : { sourceIndex }),
      displayIndex,
      hidden: isAudience ? false : slide.hidden,
      ...(isAudience ? {} : { notes: slide.notes }),
      ...(slide.layout !== undefined ? { layout: slide.layout } : {}),
      background: deepClone(slide.background),
      layers,
      warnings: slideWarnings,
    }

    slides.push(slideNode)
  })

  return deepFreeze({
    deckId: deck.deckId,
    revision: deck.revision,
    role: options.role,
    title: deck.title,
    slideWidth: deck.slideWidth,
    slideHeight: deck.slideHeight,
    slides,
    warnings: allWarnings,
    preservedUnsupportedCount: unsupportedCounter.count,
  })
}

/**
 * Exports a detached static copy object without mutating the source deck.
 * Unsupported parts inside nested GroupShapes are recursively collected; presenter-only
 * deck/slide unsupportedParts are withheld from audience copies.
 */
export function exportStaticCopy(
  deck: Deck,
  options: BuildRenderTreeOptions,
): StaticDeckCopy {
  const isAudience = options.role === 'audience'
  const preserved: UnsupportedSourcePart[] = []
  if (!isAudience && deck.unsupportedParts) {
    preserved.push(...deepClone(deck.unsupportedParts))
  }
  for (const slide of deck.slides) {
    if (isAudience && slide.hidden) {
      continue
    }
    if (!isAudience && slide.unsupportedParts) {
      preserved.push(...deepClone(slide.unsupportedParts))
    }
    collectUnsupportedPartsFromShapes(slide.shapes, preserved)
  }

  return deepFreeze({
    copyKind: 'static-deck-copy',
    sourceDeckId: deck.deckId,
    exportedFromRevision: deck.revision,
    role: options.role,
    renderTree: buildRenderTree(deck, options),
    preservedUnsupportedParts: preserved,
  })
}
