import assert from 'node:assert/strict'
import test from 'node:test'
import {
  applyOperation,
  assertNoAudienceLeak,
  buildRenderTree,
  convertLegacyPptToCopy,
  createViewState,
  deepClone,
  exportStaticCopy,
  findSlideIndexById,
  projectDeckForRole,
  resolveActiveSlideId,
  restoreFromCheckpoint,
  undoOperation,
  validateDeck,
  withSelection,
  withViewport,
  type Deck,
} from '../packages/runtime/src/index.ts'

function createControlDeck(): Deck {
  return {
    deckId: 'deck-q4-review',
    revision: 'rev-1',
    title: 'Q4 Review',
    sourceFormat: 'pptx',
    slideWidth: 1280,
    slideHeight: 720,
    slides: [
      {
        slideId: 'slide-intro',
        hidden: false,
        notes: 'SECRET_NOTES_INTRO: mention Q4 bonus pool',
        background: { kind: 'solid', value: '#ffffff' },
        shapes: [
          {
            kind: 'text',
            shapeId: 'shape-subtitle',
            layerOrder: 20,
            geometry: { x: 80, y: 180, width: 800, height: 60 },
            runs: [
              {
                text: 'Financial Summary',
                font: { family: 'CorporateSansMissing', sizePt: 24 },
              },
            ],
          },
          {
            kind: 'text',
            shapeId: 'shape-title',
            layerOrder: 10,
            geometry: { x: 80, y: 80, width: 900, height: 80 },
            runs: [
              {
                text: 'Q4 Results',
                font: { family: 'Inter', sizePt: 40, bold: true },
              },
            ],
          },
        ],
        animations: [
          {
            animationId: 'anim-1',
            targetShapeId: 'shape-subtitle',
            trigger: 'onClick',
            effectType: 'flyInLeft',
            durationMs: 500,
            supported: false,
          },
        ],
      },
      {
        slideId: 'slide-hidden-prep',
        hidden: true,
        notes: 'INTERNAL_HIDDEN_SLIDE_NOTES: do not expose',
        background: { kind: 'solid', value: '#f5f5f5' },
        shapes: [
          {
            kind: 'text',
            shapeId: 'shape-hidden-body',
            layerOrder: 1,
            geometry: { x: 100, y: 100, width: 600, height: 100 },
            runs: [
              {
                text: 'CONFIDENTIAL_BACKUP_SLIDE',
                font: { family: 'Inter', sizePt: 20 },
              },
            ],
          },
        ],
      },
      {
        slideId: 'slide-data',
        hidden: false,
        notes: 'NOTES_DATA: point to row 2 growth',
        background: { kind: 'solid', value: '#ffffff' },
        shapes: [
          {
            kind: 'table',
            shapeId: 'shape-metrics-table',
            layerOrder: 5,
            geometry: { x: 60, y: 80, width: 540, height: 220 },
            rows: 2,
            cols: 2,
            cells: [
              { row: 0, col: 0, text: 'Region' },
              { row: 0, col: 1, text: 'Revenue' },
              { row: 1, col: 0, text: 'EU' },
              { row: 1, col: 1, text: '12.4M' },
            ],
          },
          {
            kind: 'chart',
            shapeId: 'shape-growth-chart',
            layerOrder: 15,
            geometry: { x: 640, y: 80, width: 560, height: 320 },
            chartType: 'bar',
            title: 'YoY Growth',
            categories: ['Q1', 'Q2', 'Q3', 'Q4'],
            series: [{ name: '2026', values: [10, 14, 18, 25] }],
          },
          {
            kind: 'unsupported',
            shapeId: 'shape-smartart-raw',
            layerOrder: 30,
            geometry: { x: 60, y: 360, width: 480, height: 180 },
            part: {
              partRef: 'ppt/diagrams/data1.xml',
              contentType: 'application/vnd.openxmlformats-officedocument.drawingml.diagramData+xml',
              reason: 'SmartArt layout is preserved verbatim in source',
              rawXmlOrPayload: '<dgm:dataModel id="raw-42"/>',
            },
          },
        ],
      },
    ],
  }
}

test('validates deck and keeps slideId/shapeId independent from index, selection, and viewport', () => {
  const deck = createControlDeck()
  const originalSnapshot = deepClone(deck)

  assert.deepEqual(validateDeck(deck), [])

  let viewA = createViewState('host-crm', 'presenter', 'slide-data')
  viewA = withSelection(viewA, 'slide-data', ['shape-metrics-table'])
  viewA = withViewport(viewA, { scrollX: 120, scrollY: 40, zoom: 1.25 })

  assert.equal(deck.revision, 'rev-1')
  assert.deepEqual(deck, originalSnapshot)
  assert.equal(findSlideIndexById(deck, 'slide-data'), 2)

  // Reordering changes array index, NOT slideId or active selection resolution.
  const reordered = applyOperation(deck, {
    operationId: 'op-reorder-1',
    deckId: deck.deckId,
    expectedRevision: 'rev-1',
    operation: { type: 'reorder_slide', slideId: 'slide-data', targetIndex: 0 },
  })
  if (!reordered.ok) throw new Error(reordered.message)
  assert.equal(reordered.ok, true)
  assert.equal(findSlideIndexById(reordered.deck, 'slide-data'), 0)
  assert.equal(resolveActiveSlideId(reordered.deck.slides, viewA.selection.selectedSlideId), 'slide-data')

  const originalSlide = deck.slides[2]
  const movedSlide = reordered.deck.slides[0]
  assert.deepEqual(
    movedSlide.shapes.map((s) => s.shapeId),
    originalSlide.shapes.map((s) => s.shapeId),
  )
})

test('strips speaker notes and hidden slides from audience projection before IPC', () => {
  const deck = createControlDeck()

  const audience = projectDeckForRole(deck, 'audience')
  const presenter = projectDeckForRole(deck, 'presenter')

  // Boundary guard passes for audience and rejects presenter.
  assert.doesNotThrow(() => assertNoAudienceLeak(audience, deck))
  assert.throws(() => assertNoAudienceLeak(presenter, deck))

  // Serialized IPC payload for audience must contain ZERO notes or hidden slide content.
  const wirePayload = JSON.stringify(audience)
  assert.equal(wirePayload.includes('SECRET_NOTES_INTRO'), false)
  assert.equal(wirePayload.includes('INTERNAL_HIDDEN_SLIDE_NOTES'), false)
  assert.equal(wirePayload.includes('NOTES_DATA'), false)
  assert.equal(wirePayload.includes('slide-hidden-prep'), false)
  assert.equal(wirePayload.includes('CONFIDENTIAL_BACKUP_SLIDE'), false)
  assert.equal(wirePayload.includes('"notes"'), false)
  assert.equal(wirePayload.includes('"animations"'), false)

  // Audience gets only visible slides with contiguous displayIndex.
  assert.deepEqual(
    audience.slides.map((s) => ({ slideId: s.slideId, displayIndex: s.displayIndex })),
    [
      { slideId: 'slide-intro', displayIndex: 0 },
      { slideId: 'slide-data', displayIndex: 1 },
    ],
  )

  // Presenter retains hidden slides and speaker notes.
  assert.equal(presenter.slides.length, 3)
  assert.equal(presenter.slides[1].hidden, true)
  assert.equal(presenter.slides[1].notes, 'INTERNAL_HIDDEN_SLIDE_NOTES: do not expose')
  assert.equal(presenter.slides[0].notes, 'SECRET_NOTES_INTRO: mention Q4 bonus pool')

  // Tampered projection with leaked notes or hidden slide must fail guard.
  assert.throws(() =>
    assertNoAudienceLeak({
      ...deepClone(audience),
      slides: [{ ...deepClone(audience.slides[0]), notes: 'leaked' }],
    }),
  )
  assert.throws(() =>
    assertNoAudienceLeak({
      ...deepClone(audience),
      slides: [{ ...deepClone(audience.slides[0]), hidden: true }],
    }),
  )
})

test('builds deterministic DOM-free render tree with font, animation, and unsupported warnings across two hosts', () => {
  const deck = createControlDeck()

  // Simulate two independent hosts (web CRM and desktop office) with distinct viewport state.
  const hostAView = withViewport(createViewState('host-web', 'audience'), { zoom: 1.0, width: 1280 })
  const hostBView = withViewport(createViewState('host-desktop', 'audience'), { zoom: 1.5, width: 1920 })

  const treeA = buildRenderTree(deck, {
    role: hostAView.viewport.role,
    availableFonts: ['Inter'],
    fontFallbacks: { CorporateSansMissing: 'Liberation Sans' },
  })
  const treeB = buildRenderTree(deck, {
    role: hostBView.viewport.role,
    availableFonts: ['Inter'],
    fontFallbacks: { CorporateSansMissing: 'Liberation Sans' },
  })

  // Identical layer ordering and output on both hosts.
  assert.deepEqual(treeA, treeB)
  assert.equal(treeA.slides.length, 2)

  // Layer order sorted strictly by layerOrder (10 before 20, 5 before 15 before 30).
  assert.deepEqual(
    treeA.slides[0].layers.map((l) => l.shapeId),
    ['shape-title', 'shape-subtitle'],
  )
  assert.deepEqual(
    treeA.slides[1].layers.map((l) => l.shapeId),
    ['shape-metrics-table', 'shape-growth-chart', 'shape-smartart-raw'],
  )

  // Font substitution warning emitted and fallback font recorded.
  const fontWarning = treeA.warnings.find((w) => w.code === 'font_substituted')
  assert.ok(fontWarning)
  if (!fontWarning) throw new Error('Expected font_substituted warning')
  assert.equal(fontWarning.slideId, 'slide-intro')
  assert.equal(fontWarning.shapeId, 'shape-subtitle')
  assert.equal(fontWarning.details?.resolvedFont, 'Liberation Sans')

  const subtitleNode = treeA.slides[0].layers[1]
  assert.equal(subtitleNode.kind, 'text')
  if (subtitleNode.kind !== 'text') throw new Error('Expected text node')
  assert.equal(subtitleNode.runs[0].substituted, true)
  assert.equal(subtitleNode.runs[0].resolvedFontFamily, 'Liberation Sans')

  // Unsupported animation warning emitted.
  const animWarning = treeA.warnings.find((w) => w.code === 'unsupported_animation')
  assert.ok(animWarning)
  if (!animWarning) throw new Error('Expected unsupported_animation warning')
  assert.equal(animWarning.slideId, 'slide-intro')
  assert.equal(animWarning.details?.effectType, 'flyInLeft')

  // Table, chart, and preserved unsupported element rendered safely.
  assert.equal(treeA.slides[1].layers[0].kind, 'table')
  assert.equal(treeA.slides[1].layers[1].kind, 'chart')
  const rawNode = treeA.slides[1].layers[2]
  assert.equal(rawNode.kind, 'unsupported')
  if (rawNode.kind !== 'unsupported') throw new Error('Expected unsupported node')
  assert.equal(rawNode.rawPreserved, true)
  assert.equal(treeA.preservedUnsupportedCount, 1)

  const unsupportedWarning = treeA.warnings.find((w) => w.code === 'unsupported_element')
  assert.ok(unsupportedWarning)
  if (!unsupportedWarning) throw new Error('Expected unsupported_element warning')
  assert.equal(unsupportedWarning.details?.partRef, 'ppt/diagrams/data1.xml')

  // Audience render tree must not carry notes even as undefined-key or text.
  const serialized = JSON.stringify(treeA)
  assert.equal(serialized.includes('SECRET_NOTES_INTRO'), false)
  assert.equal(serialized.includes('slide-hidden-prep'), false)
  assert.equal(serialized.includes('"notes"'), false)
})

test('executes reversible operation with expectedRevision, detects conflicts, and preserves unsupported source', () => {
  const deck = createControlDeck()
  const originalSnapshot = deepClone(deck)

  // Stale revision must be rejected with revision_conflict.
  const stale = applyOperation(deck, {
    operationId: 'op-stale',
    deckId: deck.deckId,
    expectedRevision: 'rev-999',
    operation: {
      type: 'move_shape',
      slideId: 'slide-intro',
      shapeId: 'shape-title',
      x: 100,
      y: 100,
    },
  })
  assert.equal(stale.ok, false)
  if (stale.ok) throw new Error('Expected stale revision conflict')
  assert.equal(stale.code, 'revision_conflict')
  assert.deepEqual(deck, originalSnapshot)

  // Wrong deckId must be rejected.
  const mismatch = applyOperation(deck, {
    operationId: 'op-mismatch',
    deckId: 'other-deck',
    expectedRevision: 'rev-1',
    operation: {
      type: 'set_slide_notes',
      slideId: 'slide-intro',
      notes: 'oops',
    },
  })
  assert.equal(mismatch.ok, false)
  if (mismatch.ok) throw new Error('Expected deck mismatch')
  assert.equal(mismatch.code, 'deck_mismatch')

  // Modifying or deleting an unsupported element must be rejected so raw source survives.
  const blockedMove = applyOperation(deck, {
    operationId: 'op-move-unsupported',
    deckId: deck.deckId,
    expectedRevision: 'rev-1',
    operation: {
      type: 'move_shape',
      slideId: 'slide-data',
      shapeId: 'shape-smartart-raw',
      x: 10,
      y: 10,
    },
  })
  assert.equal(blockedMove.ok, false)
  if (blockedMove.ok) throw new Error('Expected unsupported target error on move')
  assert.equal(blockedMove.code, 'unsupported_target')

  const blockedDelete = applyOperation(deck, {
    operationId: 'op-del-unsupported',
    deckId: deck.deckId,
    expectedRevision: 'rev-1',
    operation: {
      type: 'delete_shape',
      slideId: 'slide-data',
      shapeId: 'shape-smartart-raw',
    },
  })
  assert.equal(blockedDelete.ok, false)
  if (blockedDelete.ok) throw new Error('Expected unsupported target error on delete')
  assert.equal(blockedDelete.code, 'unsupported_target')

  // Apply one reversible command with matching expectedRevision.
  const applied = applyOperation(deck, {
    operationId: 'op-move-title',
    deckId: deck.deckId,
    expectedRevision: 'rev-1',
    operation: {
      type: 'move_shape',
      slideId: 'slide-intro',
      shapeId: 'shape-title',
      x: 240,
      y: 160,
    },
  })
  if (!applied.ok) throw new Error(applied.message)
  assert.equal(applied.ok, true)
  assert.equal(applied.nextRevision, 'rev-2')
  // Source deck remains untouched.
  assert.deepEqual(deck, originalSnapshot)

  const movedShape = applied.deck.slides[0].shapes.find((s) => s.shapeId === 'shape-title')
  assert.equal(movedShape?.geometry.x, 240)
  assert.equal(movedShape?.geometry.y, 160)

  // Undo restores exact state and preserves raw unsupported parts and layer ordering across hosts.
  const undone = undoOperation(applied.deck, applied.inverse, 'rev-1')
  if (!undone.ok) throw new Error(undone.message)
  assert.equal(undone.ok, true)
  assert.deepEqual(undone.deck, originalSnapshot)

  // Checkpoint restoration also recovers exact original state.
  assert.deepEqual(restoreFromCheckpoint(applied.checkpoint), originalSnapshot)

  // Delete + undo preserves shape and deterministic render layer order.
  const deleted = applyOperation(deck, {
    operationId: 'op-del-chart',
    deckId: deck.deckId,
    expectedRevision: 'rev-1',
    operation: {
      type: 'delete_shape',
      slideId: 'slide-data',
      shapeId: 'shape-growth-chart',
    },
  })
  if (!deleted.ok) throw new Error(deleted.message)
  assert.equal(deleted.ok, true)
  const restored = undoOperation(deleted.deck, deleted.inverse, 'rev-1')
  if (!restored.ok) throw new Error(restored.message)
  assert.equal(restored.ok, true)

  const originalTree = buildRenderTree(deck, { role: 'audience', availableFonts: ['Inter'] })
  const restoredTree = buildRenderTree(restored.deck, { role: 'audience', availableFonts: ['Inter'] })
  assert.deepEqual(restoredTree, originalTree)
})

test('exports static copy and converts legacy PPT into separate immutable objects', () => {
  const deck = createControlDeck()
  const originalSnapshot = deepClone(deck)

  const copy = exportStaticCopy(deck, {
    role: 'audience',
    availableFonts: ['Inter'],
  })
  assert.equal(copy.copyKind, 'static-deck-copy')
  assert.equal(copy.sourceDeckId, deck.deckId)
  assert.equal(copy.exportedFromRevision, deck.revision)
  assert.equal(copy.preservedUnsupportedParts.length, 1)
  assert.equal(copy.preservedUnsupportedParts[0].rawXmlOrPayload, '<dgm:dataModel id="raw-42"/>')
  assert.deepEqual(deck, originalSnapshot)

  const legacyPpt: Deck = {
    ...deepClone(deck),
    deckId: 'legacy-1999',
    sourceFormat: 'ppt',
  }
  const legacySnapshot = deepClone(legacyPpt)
  const converted = convertLegacyPptToCopy(legacyPpt)

  assert.equal(converted.sourceDeckId, 'legacy-1999')
  assert.equal(converted.sourceFormat, 'ppt')
  assert.equal(converted.copyDeck.deckId, 'legacy-1999-pptx-copy')
  assert.equal(converted.copyDeck.sourceFormat, 'pptx')
  assert.equal(converted.copyDeck.convertedFromFormat, 'ppt')
  assert.equal(converted.preservedUnsupportedCount, 1)
  // Original legacy PPT deck is never mutated or replaced.
  assert.deepEqual(legacyPpt, legacySnapshot)
})
