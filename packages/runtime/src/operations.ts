/**
 * Reversible presentation operations with expected revision (EX01).
 *
 * Guarantees:
 * - Optimistic concurrency check (`expectedRevision` must match `deck.revision`).
 * - Every accepted operation returns an exact `inverse` envelope and a recovery checkpoint.
 * - Source deck and unsupported raw parts are never mutated.
 * - Legacy PPT conversion always creates a separate copied PPTX deck.
 */

import {
  deepClone,
  deepFreeze,
  findSlideIndexById,
  type Deck,
  type DeckId,
  type RevisionId,
  type Shape,
  type ShapeId,
  type SlideId,
  type TextRun,
} from './slide.ts'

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
    }
  | {
      readonly type: 'delete_shape'
      readonly slideId: SlideId
      readonly shapeId: ShapeId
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
  | 'not_found'
  | 'duplicate_shape_id'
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
}

export interface OperationFailure {
  readonly ok: false
  readonly code: OperationErrorCode
  readonly message: string
  readonly expectedRevision: RevisionId
  readonly actualRevision: RevisionId
}

export type OperationResult = OperationSuccess | OperationFailure

function deriveNextRevision(currentRevision: RevisionId, operationId: string): RevisionId {
  const match = /^rev-(\d+)$/.exec(currentRevision)
  if (match) {
    return `rev-${Number(match[1]) + 1}`
  }
  return `${currentRevision}+${operationId}`
}

export function createRevisionCheckpoint(deck: Deck, operationId = 'manual'): DeckCheckpoint {
  return deepFreeze({
    checkpointId: `chk:${deck.deckId}:${deck.revision}:${operationId}`,
    deckId: deck.deckId,
    baseRevision: deck.revision,
    operationId,
    snapshot: deepClone(deck),
  })
}

export function restoreFromCheckpoint(checkpoint: DeckCheckpoint): Deck {
  return deepFreeze(deepClone(checkpoint.snapshot))
}

export function applyOperation(
  deck: Deck,
  envelope: OperationEnvelope,
  explicitNextRevision?: RevisionId,
): OperationResult {
  if (deck.deckId !== envelope.deckId) {
    return {
      ok: false,
      code: 'deck_mismatch',
      message: `Expected deck "${envelope.deckId}", got "${deck.deckId}"`,
      expectedRevision: envelope.expectedRevision,
      actualRevision: deck.revision,
    }
  }

  if (deck.revision !== envelope.expectedRevision) {
    return {
      ok: false,
      code: 'revision_conflict',
      message: `Revision mismatch: expected "${envelope.expectedRevision}", actual "${deck.revision}"`,
      expectedRevision: envelope.expectedRevision,
      actualRevision: deck.revision,
    }
  }

  const nextRevision = explicitNextRevision ?? deriveNextRevision(deck.revision, envelope.operationId)
  const op = envelope.operation
  const slideIndex = findSlideIndexById(deck, op.slideId)

  if (slideIndex === -1) {
    return {
      ok: false,
      code: 'not_found',
      message: `Slide "${op.slideId}" not found`,
      expectedRevision: envelope.expectedRevision,
      actualRevision: deck.revision,
    }
  }

  const nextDeck = deepClone(deck)
  const slide = nextDeck.slides[slideIndex]
  let inverseOperation: SlideOperation

  switch (op.type) {
    case 'move_shape': {
      if (!Number.isFinite(op.x) || !Number.isFinite(op.y)) {
        return {
          ok: false,
          code: 'invalid_operation',
          message: 'move_shape coordinates must be finite numbers',
          expectedRevision: envelope.expectedRevision,
          actualRevision: deck.revision,
        }
      }
      const shapeIdx = slide.shapes.findIndex((s) => s.shapeId === op.shapeId)
      if (shapeIdx === -1) {
        return {
          ok: false,
          code: 'not_found',
          message: `Shape "${op.shapeId}" not found on slide "${op.slideId}"`,
          expectedRevision: envelope.expectedRevision,
          actualRevision: deck.revision,
        }
      }
      const shape = slide.shapes[shapeIdx]
      if (shape.kind === 'unsupported') {
        return {
          ok: false,
          code: 'unsupported_target',
          message: `Unsupported shape "${op.shapeId}" cannot be modified; source preserved`,
          expectedRevision: envelope.expectedRevision,
          actualRevision: deck.revision,
        }
      }
      inverseOperation = {
        type: 'move_shape',
        slideId: op.slideId,
        shapeId: op.shapeId,
        x: shape.geometry.x,
        y: shape.geometry.y,
      }
      ;(slide.shapes as Shape[])[shapeIdx] = {
        ...shape,
        geometry: {
          ...shape.geometry,
          x: op.x,
          y: op.y,
        },
      }
      break
    }

    case 'update_shape_text': {
      const shapeIdx = slide.shapes.findIndex((s) => s.shapeId === op.shapeId)
      if (shapeIdx === -1) {
        return {
          ok: false,
          code: 'not_found',
          message: `Shape "${op.shapeId}" not found on slide "${op.slideId}"`,
          expectedRevision: envelope.expectedRevision,
          actualRevision: deck.revision,
        }
      }
      const shape = slide.shapes[shapeIdx]
      if (shape.kind !== 'text') {
        return {
          ok: false,
          code: 'unsupported_target',
          message: `Shape "${op.shapeId}" has kind "${shape.kind}"; expected "text"`,
          expectedRevision: envelope.expectedRevision,
          actualRevision: deck.revision,
        }
      }
      inverseOperation = {
        type: 'update_shape_text',
        slideId: op.slideId,
        shapeId: op.shapeId,
        runs: deepClone(shape.runs),
      }
      ;(slide.shapes as Shape[])[shapeIdx] = {
        ...shape,
        runs: deepClone(op.runs),
      }
      break
    }

    case 'set_slide_notes': {
      inverseOperation = {
        type: 'set_slide_notes',
        slideId: op.slideId,
        notes: slide.notes,
      }
      ;(slide as { notes: string }).notes = op.notes
      break
    }

    case 'set_slide_hidden': {
      inverseOperation = {
        type: 'set_slide_hidden',
        slideId: op.slideId,
        hidden: slide.hidden,
      }
      ;(slide as { hidden: boolean }).hidden = op.hidden
      break
    }

    case 'reorder_slide': {
      if (
        !Number.isInteger(op.targetIndex) ||
        op.targetIndex < 0 ||
        op.targetIndex >= nextDeck.slides.length
      ) {
        return {
          ok: false,
          code: 'invalid_operation',
          message: `Invalid targetIndex ${op.targetIndex}`,
          expectedRevision: envelope.expectedRevision,
          actualRevision: deck.revision,
        }
      }
      inverseOperation = {
        type: 'reorder_slide',
        slideId: op.slideId,
        targetIndex: slideIndex,
      }
      const slidesMutable = nextDeck.slides as Deck['slides'][number][]
      const [moved] = slidesMutable.splice(slideIndex, 1)
      slidesMutable.splice(op.targetIndex, 0, moved)
      break
    }

    case 'add_shape': {
      if (slide.shapes.some((s) => s.shapeId === op.shape.shapeId)) {
        return {
          ok: false,
          code: 'duplicate_shape_id',
          message: `Shape "${op.shape.shapeId}" already exists on slide "${op.slideId}"`,
          expectedRevision: envelope.expectedRevision,
          actualRevision: deck.revision,
        }
      }
      inverseOperation = {
        type: 'delete_shape',
        slideId: op.slideId,
        shapeId: op.shape.shapeId,
      }
      ;(slide.shapes as Shape[]).push(deepClone(op.shape))
      break
    }

    case 'delete_shape': {
      const shapeIdx = slide.shapes.findIndex((s) => s.shapeId === op.shapeId)
      if (shapeIdx === -1) {
        return {
          ok: false,
          code: 'not_found',
          message: `Shape "${op.shapeId}" not found on slide "${op.slideId}"`,
          expectedRevision: envelope.expectedRevision,
          actualRevision: deck.revision,
        }
      }
      const removed = slide.shapes[shapeIdx]
      if (removed.kind === 'unsupported') {
        return {
          ok: false,
          code: 'unsupported_target',
          message: `Unsupported shape "${op.shapeId}" cannot be deleted destructively; source preserved`,
          expectedRevision: envelope.expectedRevision,
          actualRevision: deck.revision,
        }
      }
      inverseOperation = {
        type: 'add_shape',
        slideId: op.slideId,
        shape: deepClone(removed),
      }
      ;(slide.shapes as Shape[]).splice(shapeIdx, 1)
      break
    }
  }

  ;(nextDeck as { revision: RevisionId }).revision = nextRevision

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

export function undoOperation(
  currentDeck: Deck,
  inverseEnvelope: OperationEnvelope,
  restoreRevision?: RevisionId,
): OperationResult {
  return applyOperation(currentDeck, inverseEnvelope, restoreRevision)
}

export interface LegacyConversionResult {
  readonly sourceDeckId: DeckId
  readonly sourceFormat: 'ppt'
  readonly copyDeck: Deck
  readonly preservedUnsupportedCount: number
}

/**
 * Converts a legacy `.ppt` deck into a separate `.pptx` copy without mutating
 * or replacing the original source object.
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
    for (const shape of slide.shapes) {
      if (shape.kind === 'unsupported') {
        unsupportedCount += 1
      }
    }
  }

  return deepFreeze({
    sourceDeckId: legacyDeck.deckId,
    sourceFormat: 'ppt',
    copyDeck: copy,
    preservedUnsupportedCount: unsupportedCount,
  })
}
