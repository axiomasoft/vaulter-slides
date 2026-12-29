/**
 * Reversible presentation operations with expected revision (EX01).
 *
 * Guarantees:
 * - Optimistic concurrency check (`expectedRevision` must match `deck.revision`).
 * - Structural sharing: untouched slides and shapes are never needlessly deep-cloned.
 * - Recursive GroupShape support for move, text edit, add, and delete (refusing to delete
 *   any GroupShape that transitively holds a preserved UnsupportedShape).
 * - Exact index and parentGroupId restoration on undo.
 * - Optional idempotent retry deduplication with payload digest verification.
 * - Legacy PPT conversion always creates a separate copied PPTX deck.
 */

import {
  SLIDE_LIMITS,
  collectAllShapeIds,
  collectUnsupportedPartsFromShapes,
  containsUnsupportedShape,
  countShapesRecursive,
  deepClone,
  deepFreeze,
  findSlideIndexById,
  validateBackground,
  validateShape,
  validateSlide,
  validateTextRuns,
  type Deck,
  type DeckId,
  type DeckValidationIssue,
  type RevisionId,
  type Shape,
  type ShapeId,
  type Slide,
  type SlideBackground,
  type SlideBudgetLimits,
  type SlideId,
  type TextRun,
} from './slide.js'

export type SlideOperation =
  | {
      readonly type: 'move_shape'
      readonly slideId: SlideId
      readonly shapeId: ShapeId
      readonly x: number
      readonly y: number
    }
  | {
      readonly type: 'update_shape_text'
      readonly slideId: SlideId
      readonly shapeId: ShapeId
      readonly runs: readonly TextRun[]
    }
  | {
      readonly type: 'set_slide_notes'
      readonly slideId: SlideId
      readonly notes: string
    }
  | {
      readonly type: 'set_slide_hidden'
      readonly slideId: SlideId
      readonly hidden: boolean
    }
  | {
      readonly type: 'reorder_slide'
      readonly slideId: SlideId
      readonly targetIndex: number
    }
  | {
      readonly type: 'add_shape'
      readonly slideId: SlideId
      readonly shape: Shape
      readonly parentGroupId?: ShapeId
      readonly insertIndex?: number
    }
  | {
      readonly type: 'delete_shape'
      readonly slideId: SlideId
      readonly shapeId: ShapeId
    }
  | {
      readonly type: 'add_slide'
      readonly slide: Slide
      readonly insertIndex?: number
    }
  | {
      readonly type: 'duplicate_slide'
      readonly slideId: SlideId
      readonly newSlideId: SlideId
      readonly insertIndex?: number
    }
  | {
      readonly type: 'delete_slide'
      readonly slideId: SlideId
    }
  | {
      readonly type: 'set_slide_background'
      readonly slideId: SlideId
      readonly background: SlideBackground
    }
  | {
      readonly type: 'set_slide_layout'
      readonly slideId: SlideId
      readonly layout: string
    }

export interface OperationEnvelope {
  readonly operationId: string
  readonly deckId: DeckId
  readonly expectedRevision: RevisionId
  readonly operation: SlideOperation
}

export interface DeckCheckpoint {
  readonly checkpointId: string
  readonly deckId: DeckId
  readonly baseRevision: RevisionId
  readonly operationId: string
  readonly snapshot: Deck
}

export type OperationErrorCode =
  | 'deck_mismatch'
  | 'revision_conflict'
  | 'idempotency_conflict'
  | 'not_found'
  | 'duplicate_shape_id'
  | 'duplicate_slide_id'
  | 'unsupported_target'
  | 'invalid_operation'

export interface OperationSuccess {
  readonly ok: true
  readonly operationId: string
  readonly baseRevision: RevisionId
  readonly nextRevision: RevisionId
  readonly deck: Deck
  readonly inverse: OperationEnvelope
  readonly checkpoint: DeckCheckpoint
  readonly replayed?: boolean
}

export interface OperationFailure {
  readonly ok: false
  readonly code: OperationErrorCode
  readonly message: string
  readonly expectedRevision: RevisionId
  readonly actualRevision: RevisionId
}

export type OperationResult = OperationSuccess | OperationFailure

export interface OperationHistoryEntry {
  readonly digest: string
  readonly result: OperationSuccess
}

export type OperationHistory = Map<string, OperationHistoryEntry>

function deriveNextRevision(currentRevision: RevisionId, operationId: string): RevisionId {
  const match = /^rev-(\d+)$/.exec(currentRevision)
  if (match) {
    return `rev-${Number(match[1]) + 1}`
  }
  return `${currentRevision}+${operationId}`
}

function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(',')}]`
  }
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj).sort()
  return `{${keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalStringify(obj[k])}`)
    .join(',')}}`
}

function fail(
  code: OperationErrorCode,
  message: string,
  expectedRevision: RevisionId,
  actualRevision: RevisionId,
): OperationFailure {
  return {
    ok: false,
    code,
    message,
    expectedRevision,
    actualRevision,
  }
}

export function createRevisionCheckpoint(deck: Deck, operationId = 'manual'): DeckCheckpoint {
  return deepFreeze({
    checkpointId: `chk:${deck.deckId}:${deck.revision}:${operationId}`,
    deckId: deck.deckId,
    baseRevision: deck.revision,
    operationId,
    snapshot: Object.isFrozen(deck) ? deck : deepFreeze(deepClone(deck)),
  })
}

export function restoreFromCheckpoint(checkpoint: DeckCheckpoint): Deck {
  return deepFreeze(deepClone(checkpoint.snapshot))
}

function replaceShapeRecursive(
  shapes: readonly Shape[],
  targetShapeId: ShapeId,
  transform: (shape: Shape) => Shape | OperationFailure,
): { shapes: readonly Shape[]; found: boolean; error?: OperationFailure } {
  let found = false
  let error: OperationFailure | undefined

  const nextShapes = shapes.map((shape) => {
    if (error !== undefined || found) {
      return shape
    }
    if (shape.shapeId === targetShapeId) {
      found = true
      const result = transform(shape)
      if ('ok' in result && result.ok === false) {
        error = result
        return shape
      }
      return result as Shape
    }
    if (shape.kind === 'group') {
      const childResult = replaceShapeRecursive(shape.children, targetShapeId, transform)
      if (childResult.error !== undefined) {
        error = childResult.error
        return shape
      }
      if (childResult.found) {
        found = true
        return {
          ...shape,
          children: childResult.shapes,
        }
      }
    }
    return shape
  })

  if (error !== undefined) {
    return { shapes, found: false, error }
  }
  return { shapes: found ? nextShapes : shapes, found }
}

function deleteShapeRecursive(
  shapes: readonly Shape[],
  targetShapeId: ShapeId,
  currentGroupId: ShapeId | undefined,
  expectedRevision: RevisionId,
  actualRevision: RevisionId,
): {
  shapes: readonly Shape[]
  removed?: Shape
  removedIndex?: number
  parentGroupId?: ShapeId
  error?: OperationFailure
} {
  for (let i = 0; i < shapes.length; i++) {
    const shape = shapes[i]
    if (shape.shapeId === targetShapeId) {
      if (
        shape.kind === 'unsupported'
        || (shape.kind === 'group' && containsUnsupportedShape([shape]))
      ) {
        return {
          shapes,
          error: fail(
            'unsupported_target',
            `Unsupported shape or group "${targetShapeId}" containing preserved elements cannot be deleted destructively; source preserved`,
            expectedRevision,
            actualRevision,
          ),
        }
      }
      const next = [...shapes.slice(0, i), ...shapes.slice(i + 1)]
      return {
        shapes: next,
        removed: shape,
        removedIndex: i,
        parentGroupId: currentGroupId,
      }
    }
    if (shape.kind === 'group') {
      const nested = deleteShapeRecursive(
        shape.children,
        targetShapeId,
        shape.shapeId,
        expectedRevision,
        actualRevision,
      )
      if (nested.error !== undefined) {
        return { shapes, error: nested.error }
      }
      if (nested.removed !== undefined) {
        const updatedGroup: Shape = {
          ...shape,
          children: nested.shapes,
        }
        const next = [...shapes.slice(0, i), updatedGroup, ...shapes.slice(i + 1)]
        return {
          shapes: next,
          removed: nested.removed,
          removedIndex: nested.removedIndex,
          parentGroupId: nested.parentGroupId,
        }
      }
    }
  }
  return { shapes }
}

function insertIntoGroupRecursive(
  shapes: readonly Shape[],
  parentGroupId: ShapeId,
  newShape: Shape,
  insertIndex: number | undefined,
  expectedRevision: RevisionId,
  actualRevision: RevisionId,
): { shapes: readonly Shape[]; found: boolean; error?: OperationFailure } {
  return replaceShapeRecursive(shapes, parentGroupId, (target) => {
    if (target.kind !== 'group') {
      return fail(
        'unsupported_target',
        `Target parentGroupId "${parentGroupId}" is "${target.kind}", not "group"`,
        expectedRevision,
        actualRevision,
      )
    }
    const idx = insertIndex === undefined
      ? target.children.length
      : Math.min(insertIndex, target.children.length)
    return {
      ...target,
      children: [
        ...target.children.slice(0, idx),
        deepClone(newShape),
        ...target.children.slice(idx),
      ],
    }
  })
}

export function applyOperation(
  deck: Deck,
  envelope: OperationEnvelope,
  explicitNextRevision?: RevisionId,
  limits: SlideBudgetLimits = SLIDE_LIMITS,
): OperationResult {
  if (typeof envelope.operationId !== 'string' || envelope.operationId.trim().length === 0) {
    return fail(
      'invalid_operation',
      'operationId must be a non-empty string',
      envelope.expectedRevision,
      deck.revision,
    )
  }

  if (deck.deckId !== envelope.deckId) {
    return fail(
      'deck_mismatch',
      `Expected deck "${envelope.deckId}", got "${deck.deckId}"`,
      envelope.expectedRevision,
      deck.revision,
    )
  }

  if (deck.revision !== envelope.expectedRevision) {
    return fail(
      'revision_conflict',
      `Revision mismatch: expected "${envelope.expectedRevision}", actual "${deck.revision}"`,
      envelope.expectedRevision,
      deck.revision,
    )
  }

  const nextRevision = explicitNextRevision ?? deriveNextRevision(deck.revision, envelope.operationId)
  const op = envelope.operation
  let nextSlides: readonly Slide[]
  let inverseOperation: SlideOperation

  const updateSlideAt = (slideIndex: number, nextSlide: Slide): readonly Slide[] => [
    ...deck.slides.slice(0, slideIndex),
    nextSlide,
    ...deck.slides.slice(slideIndex + 1),
  ]

  switch (op.type) {
    case 'add_slide': {
      if (deck.slides.length >= limits.maxSlides) {
        return fail('invalid_operation', `Deck exceeds maximum of ${limits.maxSlides} slides`, envelope.expectedRevision, deck.revision)
      }
      const existingSlideIds = new Set(deck.slides.map((s) => s.slideId))
      if (op.slide && existingSlideIds.has(op.slide.slideId)) {
        return fail('duplicate_slide_id', `Slide "${op.slide.slideId}" already exists`, envelope.expectedRevision, deck.revision)
      }
      const issues: DeckValidationIssue[] = []
      validateSlide(op.slide, existingSlideIds, issues, 'operation.slide', limits)
      if (issues.length > 0) {
        return fail('invalid_operation', issues[0].message, envelope.expectedRevision, deck.revision)
      }
      const idx = op.insertIndex ?? deck.slides.length
      if (!Number.isInteger(idx) || idx < 0 || idx > deck.slides.length) {
        return fail('invalid_operation', `Invalid insertIndex ${idx}`, envelope.expectedRevision, deck.revision)
      }
      nextSlides = [
        ...deck.slides.slice(0, idx),
        deepClone(op.slide),
        ...deck.slides.slice(idx),
      ]
      inverseOperation = {
        type: 'delete_slide',
        slideId: op.slide.slideId,
      }
      break
    }

    case 'duplicate_slide': {
      if (deck.slides.length >= limits.maxSlides) {
        return fail('invalid_operation', `Deck exceeds maximum of ${limits.maxSlides} slides`, envelope.expectedRevision, deck.revision)
      }
      if (!op.newSlideId || op.newSlideId.trim().length === 0) {
        return fail('invalid_operation', 'duplicate_slide requires a non-empty newSlideId', envelope.expectedRevision, deck.revision)
      }
      if (deck.slides.some((s) => s.slideId === op.newSlideId)) {
        return fail('duplicate_slide_id', `Slide "${op.newSlideId}" already exists`, envelope.expectedRevision, deck.revision)
      }
      const sourceIndex = findSlideIndexById(deck, op.slideId)
      if (sourceIndex === -1) {
        return fail('not_found', `Slide "${op.slideId}" not found`, envelope.expectedRevision, deck.revision)
      }
      const idx = op.insertIndex ?? sourceIndex + 1
      if (!Number.isInteger(idx) || idx < 0 || idx > deck.slides.length) {
        return fail('invalid_operation', `Invalid insertIndex ${idx}`, envelope.expectedRevision, deck.revision)
      }
      const clonedSlide: Slide = {
        ...deepClone(deck.slides[sourceIndex]),
        slideId: op.newSlideId,
      }
      nextSlides = [
        ...deck.slides.slice(0, idx),
        clonedSlide,
        ...deck.slides.slice(idx),
      ]
      inverseOperation = {
        type: 'delete_slide',
        slideId: op.newSlideId,
      }
      break
    }

    case 'delete_slide': {
      const slideIndex = findSlideIndexById(deck, op.slideId)
      if (slideIndex === -1) {
        return fail('not_found', `Slide "${op.slideId}" not found`, envelope.expectedRevision, deck.revision)
      }
      const removed = deck.slides[slideIndex]
      if (
        (removed.unsupportedParts && removed.unsupportedParts.length > 0)
        || containsUnsupportedShape(removed.shapes)
      ) {
        return fail(
          'unsupported_target',
          `Slide "${op.slideId}" contains preserved unsupported elements and cannot be deleted destructively`,
          envelope.expectedRevision,
          deck.revision,
        )
      }
      nextSlides = [...deck.slides.slice(0, slideIndex), ...deck.slides.slice(slideIndex + 1)]
      inverseOperation = {
        type: 'add_slide',
        slide: deepClone(removed),
        insertIndex: slideIndex,
      }
      break
    }

    default: {
      const slideIndex = findSlideIndexById(deck, op.slideId)
      if (slideIndex === -1) {
        return fail('not_found', `Slide "${op.slideId}" not found`, envelope.expectedRevision, deck.revision)
      }
      const slide = deck.slides[slideIndex]

      switch (op.type) {
        case 'move_shape': {
          if (!Number.isFinite(op.x) || !Number.isFinite(op.y)) {
            return fail('invalid_operation', 'move_shape coordinates must be finite numbers', envelope.expectedRevision, deck.revision)
          }
          let previousPos: { x: number; y: number } | undefined
          const result = replaceShapeRecursive(slide.shapes, op.shapeId, (shape) => {
            if (shape.kind === 'unsupported') {
              return fail(
                'unsupported_target',
                `Unsupported shape "${op.shapeId}" cannot be modified; source preserved`,
                envelope.expectedRevision,
                deck.revision,
              )
            }
            previousPos = { x: shape.geometry.x, y: shape.geometry.y }
            return {
              ...shape,
              geometry: {
                ...shape.geometry,
                x: op.x,
                y: op.y,
              },
            }
          })
          if (result.error) {
            return result.error
          }
          if (!result.found || previousPos === undefined) {
            return fail('not_found', `Shape "${op.shapeId}" not found on slide "${op.slideId}"`, envelope.expectedRevision, deck.revision)
          }
          inverseOperation = {
            type: 'move_shape',
            slideId: op.slideId,
            shapeId: op.shapeId,
            x: previousPos.x,
            y: previousPos.y,
          }
          nextSlides = updateSlideAt(slideIndex, { ...slide, shapes: result.shapes })
          break
        }

        case 'update_shape_text': {
          const issues: DeckValidationIssue[] = []
          validateTextRuns(op.runs, 'operation.runs', issues, limits)
          if (issues.length > 0) {
            return fail('invalid_operation', issues[0].message, envelope.expectedRevision, deck.revision)
          }
          let previousRuns: readonly TextRun[] | undefined
          const result = replaceShapeRecursive(slide.shapes, op.shapeId, (shape) => {
            if (shape.kind !== 'text') {
              return fail(
                'unsupported_target',
                `Shape "${op.shapeId}" has kind "${shape.kind}"; expected "text"`,
                envelope.expectedRevision,
                deck.revision,
              )
            }
            previousRuns = deepClone(shape.runs)
            return {
              ...shape,
              runs: deepClone(op.runs),
            }
          })
          if (result.error) {
            return result.error
          }
          if (!result.found || previousRuns === undefined) {
            return fail('not_found', `Shape "${op.shapeId}" not found on slide "${op.slideId}"`, envelope.expectedRevision, deck.revision)
          }
          inverseOperation = {
            type: 'update_shape_text',
            slideId: op.slideId,
            shapeId: op.shapeId,
            runs: previousRuns,
          }
          nextSlides = updateSlideAt(slideIndex, { ...slide, shapes: result.shapes })
          break
        }

        case 'set_slide_notes': {
          if (typeof op.notes !== 'string') {
            return fail('invalid_operation', 'set_slide_notes requires string notes', envelope.expectedRevision, deck.revision)
          }
          inverseOperation = {
            type: 'set_slide_notes',
            slideId: op.slideId,
            notes: slide.notes,
          }
          nextSlides = updateSlideAt(slideIndex, { ...slide, notes: op.notes })
          break
        }

        case 'set_slide_hidden': {
          if (typeof op.hidden !== 'boolean') {
            return fail('invalid_operation', 'set_slide_hidden requires boolean hidden', envelope.expectedRevision, deck.revision)
          }
          inverseOperation = {
            type: 'set_slide_hidden',
            slideId: op.slideId,
            hidden: slide.hidden,
          }
          nextSlides = updateSlideAt(slideIndex, { ...slide, hidden: op.hidden })
          break
        }

        case 'set_slide_background': {
          const issues: DeckValidationIssue[] = []
          validateBackground(op.background, 'operation.background', issues)
          if (issues.length > 0) {
            return fail('invalid_operation', issues[0].message, envelope.expectedRevision, deck.revision)
          }
          inverseOperation = {
            type: 'set_slide_background',
            slideId: op.slideId,
            background: deepClone(slide.background),
          }
          nextSlides = updateSlideAt(slideIndex, { ...slide, background: deepClone(op.background) })
          break
        }

        case 'set_slide_layout': {
          if (typeof op.layout !== 'string' || op.layout.trim().length === 0) {
            return fail('invalid_operation', 'set_slide_layout requires a non-empty layout name', envelope.expectedRevision, deck.revision)
          }
          inverseOperation = {
            type: 'set_slide_layout',
            slideId: op.slideId,
            layout: slide.layout ?? 'blank',
          }
          nextSlides = updateSlideAt(slideIndex, { ...slide, layout: op.layout })
          break
        }

        case 'reorder_slide': {
          if (
            !Number.isInteger(op.targetIndex)
            || op.targetIndex < 0
            || op.targetIndex >= deck.slides.length
          ) {
            return fail('invalid_operation', `Invalid targetIndex ${op.targetIndex}`, envelope.expectedRevision, deck.revision)
          }
          inverseOperation = {
            type: 'reorder_slide',
            slideId: op.slideId,
            targetIndex: slideIndex,
          }
          const mutable = [...deck.slides]
          const [moved] = mutable.splice(slideIndex, 1)
          mutable.splice(op.targetIndex, 0, moved)
          nextSlides = mutable
          break
        }

        case 'add_shape': {
          if (op.insertIndex !== undefined && (!Number.isInteger(op.insertIndex) || op.insertIndex < 0)) {
            return fail('invalid_operation', `Invalid insertIndex ${op.insertIndex}`, envelope.expectedRevision, deck.revision)
          }
          const existingIds = collectAllShapeIds(slide.shapes)
          const existingCount = countShapesRecursive(slide.shapes)
          const newIds = new Set<ShapeId>()
          const newCounter = { count: 0 }
          const issues: DeckValidationIssue[] = []
          validateShape(
            op.shape,
            op.slideId,
            newIds,
            issues,
            'operation.shape',
            op.parentGroupId !== undefined ? 1 : 0,
            newCounter,
            limits,
          )
          if (issues.length > 0) {
            return fail('invalid_operation', issues[0].message, envelope.expectedRevision, deck.revision)
          }
          for (const id of newIds) {
            if (existingIds.has(id)) {
              return fail(
                'duplicate_shape_id',
                `Shape "${id}" already exists on slide "${op.slideId}"`,
                envelope.expectedRevision,
                deck.revision,
              )
            }
          }
          if (existingCount + newCounter.count > limits.maxShapesPerSlide) {
            return fail(
              'invalid_operation',
              `Adding shape exceeds maximum of ${limits.maxShapesPerSlide} shapes per slide`,
              envelope.expectedRevision,
              deck.revision,
            )
          }

          let updatedShapes: readonly Shape[]
          if (op.parentGroupId !== undefined) {
            const insertRes = insertIntoGroupRecursive(
              slide.shapes,
              op.parentGroupId,
              op.shape,
              op.insertIndex,
              envelope.expectedRevision,
              deck.revision,
            )
            if (insertRes.error) {
              return insertRes.error
            }
            if (!insertRes.found) {
              return fail(
                'not_found',
                `Parent group "${op.parentGroupId}" not found on slide "${op.slideId}"`,
                envelope.expectedRevision,
                deck.revision,
              )
            }
            updatedShapes = insertRes.shapes
          } else {
            const idx = op.insertIndex === undefined
              ? slide.shapes.length
              : Math.min(op.insertIndex, slide.shapes.length)
            updatedShapes = [
              ...slide.shapes.slice(0, idx),
              deepClone(op.shape),
              ...slide.shapes.slice(idx),
            ]
          }

          inverseOperation = {
            type: 'delete_shape',
            slideId: op.slideId,
            shapeId: op.shape.shapeId,
          }
          nextSlides = updateSlideAt(slideIndex, { ...slide, shapes: updatedShapes })
          break
        }

        case 'delete_shape': {
          const deleteRes = deleteShapeRecursive(
            slide.shapes,
            op.shapeId,
            undefined,
            envelope.expectedRevision,
            deck.revision,
          )
          if (deleteRes.error) {
            return deleteRes.error
          }
          if (deleteRes.removed === undefined) {
            return fail('not_found', `Shape "${op.shapeId}" not found on slide "${op.slideId}"`, envelope.expectedRevision, deck.revision)
          }
          inverseOperation = {
            type: 'add_shape',
            slideId: op.slideId,
            shape: deepClone(deleteRes.removed),
            ...(deleteRes.parentGroupId !== undefined ? { parentGroupId: deleteRes.parentGroupId } : {}),
            ...(deleteRes.removedIndex !== undefined ? { insertIndex: deleteRes.removedIndex } : {}),
          }
          nextSlides = updateSlideAt(slideIndex, { ...slide, shapes: deleteRes.shapes })
          break
        }
      }
      break
    }
  }

  const nextDeck: Deck = {
    ...deck,
    revision: nextRevision,
    slides: nextSlides,
  }

  const checkpoint = createRevisionCheckpoint(deck, envelope.operationId)
  const inverse: OperationEnvelope = {
    operationId: `${envelope.operationId}:undo`,
    deckId: deck.deckId,
    expectedRevision: nextRevision,
    operation: inverseOperation,
  }

  return {
    ok: true,
    operationId: envelope.operationId,
    baseRevision: deck.revision,
    nextRevision,
    deck: deepFreeze(nextDeck),
    inverse: deepFreeze(inverse),
    checkpoint,
  }
}

/**
 * Applies an operation with idempotent retry deduplication keyed by `operationId`
 * and verified against a canonical payload digest.
 */
export function applyOperationIdempotent(
  deck: Deck,
  envelope: OperationEnvelope,
  history: OperationHistory,
  explicitNextRevision?: RevisionId,
  limits: SlideBudgetLimits = SLIDE_LIMITS,
): OperationResult {
  if (typeof envelope.operationId !== 'string' || envelope.operationId.trim().length === 0) {
    return fail('invalid_operation', 'operationId must be a non-empty string', envelope.expectedRevision, deck.revision)
  }
  const digest = canonicalStringify({
    deckId: envelope.deckId,
    expectedRevision: envelope.expectedRevision,
    operation: envelope.operation,
  })
  const existing = history.get(envelope.operationId)
  if (existing !== undefined) {
    if (existing.digest !== digest) {
      return fail(
        'idempotency_conflict',
        `operationId "${envelope.operationId}" was already used with a different operation payload`,
        envelope.expectedRevision,
        deck.revision,
      )
    }
    return {
      ...existing.result,
      replayed: true,
    }
  }

  const result = applyOperation(deck, envelope, explicitNextRevision, limits)
  if (result.ok) {
    history.set(envelope.operationId, { digest, result })
  }
  return result
}

export function undoOperation(
  currentDeck: Deck,
  inverseEnvelope: OperationEnvelope,
  restoreRevision?: RevisionId,
  limits: SlideBudgetLimits = SLIDE_LIMITS,
): OperationResult {
  return applyOperation(currentDeck, inverseEnvelope, restoreRevision, limits)
}

export interface LegacyConversionResult {
  readonly sourceDeckId: DeckId
  readonly sourceFormat: 'ppt'
  readonly copyDeck: Deck
  readonly preservedUnsupportedCount: number
}

/**
 * Converts a legacy `.ppt` deck into a separate `.pptx` copy without mutating
 * or replacing the original source object. Counts nested unsupported shapes inside groups.
 */
export function convertLegacyPptToCopy(
  legacyDeck: Deck,
  newDeckId?: DeckId,
  newRevision: RevisionId = 'rev-1',
): LegacyConversionResult {
  if (legacyDeck.sourceFormat !== 'ppt') {
    throw new Error(`Expected legacy "ppt" deck, got "${legacyDeck.sourceFormat}"`)
  }
  const targetDeckId = newDeckId ?? `${legacyDeck.deckId}-pptx-copy`
  if (targetDeckId === legacyDeck.deckId) {
    throw new Error('Converted copy must use a separate deckId from the original PPT')
  }

  const copy = deepClone(legacyDeck) as {
    -readonly [K in keyof Deck]: Deck[K]
  }
  copy.deckId = targetDeckId
  copy.revision = newRevision
  copy.sourceFormat = 'pptx'
  copy.convertedFromFormat = 'ppt'

  let unsupportedCount = copy.unsupportedParts?.length ?? 0
  for (const slide of copy.slides) {
    unsupportedCount += slide.unsupportedParts?.length ?? 0
    unsupportedCount += collectUnsupportedPartsFromShapes(slide.shapes).length
  }

  return deepFreeze({
    sourceDeckId: legacyDeck.deckId,
    sourceFormat: 'ppt',
    copyDeck: copy,
    preservedUnsupportedCount: unsupportedCount,
  })
}
