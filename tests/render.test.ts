import { describe, expect, it } from 'vitest'
import {
  SLIDE_LIMITS,
  applyOperation,
  applyOperationIdempotent,
  assertNoAudienceLeak,
  buildRenderTree,
  convertLegacyPptToCopy,
  createViewState,
  deepClone,
  deepFreeze,
  exportStaticCopy,
  findShapeInShapes,
  findSlideIndexById,
  projectDeckForRole,
  resolveActiveSlideId,
  restoreFromCheckpoint,
  undoOperation,
  validateDeck,
  withSelection,
  withViewport,
  type Deck,
  type OperationHistory,
} from '../packages/runtime/src/index.js'

function createControlDeck(): Deck {
  return {
    deckId: 'deck-q4-review',
    revision: 'rev-1',
    title: 'Q4 Review',
    sourceFormat: 'pptx',
    slideWidth: 1280,
    slideHeight: 720,
    unsupportedParts: [
      {
        partRef: 'ppt/customXml/deckMeta.xml',
        contentType: 'application/xml',
        reason: 'Deck custom XML preserved verbatim',
        rawXmlOrPayload: '<customMeta secret="DECK_INTERNAL"/>',
      },
    ],
    slides: [
      {
        slideId: 'slide-intro',
        hidden: false,
        notes: 'SECRET_NOTES_INTRO: mention Q4 bonus pool',
        layout: 'title',
        background: { kind: 'solid', value: '#ffffff' },
        unsupportedParts: [
          {
            partRef: 'ppt/comments/comment1.xml',
            contentType: 'application/xml',
            reason: 'Presenter comment preserved verbatim',
            rawXmlOrPayload: '<cm>SLIDE_PRIVATE_COMMENT</cm>',
          },
        ],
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
            geometry: { x: 80, y: 80, width: 900, height: 80, rotation: 5 },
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
        layout: 'blank',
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
        layout: 'content',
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
              { row: 0, col: 0, text: 'Region', font: { family: 'CorporateSansMissing', sizePt: 14, bold: true } },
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
            kind: 'group',
            shapeId: 'shape-callout-group',
            layerOrder: 30,
            geometry: { x: 60, y: 360, width: 540, height: 220 },
            children: [
              {
                kind: 'text',
                shapeId: 'shape-group-caption',
                layerOrder: 1,
                geometry: { x: 10, y: 10, width: 220, height: 40 },
                runs: [{ text: 'Grouped Caption', font: { family: 'Inter', sizePt: 16 } }],
              },
              {
                kind: 'unsupported',
                shapeId: 'shape-smartart-raw',
                layerOrder: 2,
                geometry: { x: 240, y: 10, width: 280, height: 180 },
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
      },
    ],
  }
}

describe('vaulter-slides runtime model & render tree', () => {
  it('validates decks strictly including geometry rotation, fonts, table spans, chart alignment, animations, depth, and cycle-safe deepFreeze', () => {
    const deck = createControlDeck()
    expect(validateDeck(deck)).toEqual([])

    // Cycle-safe deepFreeze
    const cyclic: Record<string, unknown> = { a: 1 }
    cyclic.self = cyclic
    expect(() => deepFreeze(cyclic)).not.toThrow()
    expect(Object.isFrozen(cyclic)).toBe(true)

    // Invalid rotation, invalid font sizePt, invalid table span, chart mismatch, invalid animation target
    const broken: Deck = {
      ...deepClone(deck),
      slides: [
        {
          slideId: 'bad-slide',
          hidden: false,
          notes: '',
          background: { kind: 'image', value: 'javascript:alert(1)' },
          shapes: [
            {
              kind: 'text',
              shapeId: 'bad-text',
              layerOrder: 1,
              geometry: { x: 0, y: 0, width: 100, height: 40, rotation: Number.NaN },
              runs: [{ text: 'Oops', font: { family: 'Inter', sizePt: 0 } }],
            },
            {
              kind: 'table',
              shapeId: 'bad-table',
              layerOrder: 2,
              geometry: { x: 0, y: 50, width: 100, height: 100 },
              rows: 2,
              cols: 2,
              cells: [{ row: 1, col: 1, rowSpan: 2, text: 'Overflow' }],
            },
            {
              kind: 'chart',
              shapeId: 'bad-chart',
              layerOrder: 3,
              geometry: { x: 0, y: 160, width: 100, height: 100 },
              chartType: 'bar',
              categories: ['A', 'B'],
              series: [{ name: 'Mismatch', values: [1] }],
            },
          ],
          animations: [
            {
              animationId: 'bad-anim',
              targetShapeId: 'missing-shape',
              trigger: 'onClick',
              effectType: 'fade',
              supported: false,
            },
          ],
        },
      ],
    }

    const codes = new Set(validateDeck(broken).map((i) => i.code))
    expect(codes.has('unsafe_url')).toBe(true)
    expect(codes.has('invalid_geometry')).toBe(true)
    expect(codes.has('invalid_font_size')).toBe(true)
    expect(codes.has('invalid_table_cell_bounds')).toBe(true)
    expect(codes.has('chart_series_length_mismatch')).toBe(true)
    expect(codes.has('invalid_animation_target')).toBe(true)

    // Enforce maxSlides budget
    const limitedIssues = validateDeck(deck, { ...SLIDE_LIMITS, maxSlides: 1 })
    expect(limitedIssues.some((i) => i.code === 'max_slides_exceeded')).toBe(true)
  })

  it('strips notes, hidden slides, sourceIndex, animations, and deck/slide unsupportedParts for audience in both projection and RenderTree', () => {
    const deck = createControlDeck()

    const audience = projectDeckForRole(deck, 'audience')
    const presenter = projectDeckForRole(deck, 'presenter')

    expect(() => assertNoAudienceLeak(audience, deck)).not.toThrow()
    expect(() => assertNoAudienceLeak(presenter, deck)).toThrow()

    const wirePayload = JSON.stringify(audience)
    expect(wirePayload).not.toContain('SECRET_NOTES_INTRO')
    expect(wirePayload).not.toContain('INTERNAL_HIDDEN_SLIDE_NOTES')
    expect(wirePayload).not.toContain('NOTES_DATA')
    expect(wirePayload).not.toContain('slide-hidden-prep')
    expect(wirePayload).not.toContain('CONFIDENTIAL_BACKUP_SLIDE')
    expect(wirePayload).not.toContain('DECK_INTERNAL')
    expect(wirePayload).not.toContain('SLIDE_PRIVATE_COMMENT')
    expect(wirePayload).not.toContain('"sourceIndex"')
    expect(wirePayload).not.toContain('"notes"')
    expect(wirePayload).not.toContain('"animations"')
    expect(wirePayload).not.toContain('"unsupportedParts"')

    expect(audience.slides.map((s) => ({ slideId: s.slideId, audienceIndex: s.audienceIndex }))).toEqual([
      { slideId: 'slide-intro', audienceIndex: 0 },
      { slideId: 'slide-data', audienceIndex: 1 },
    ])

    // RenderTree audience mode also passes hardened assertNoAudienceLeak and suppresses unsupported_animation
    const audienceTree = buildRenderTree(deck, {
      role: 'audience',
      availableFonts: ['Inter'],
      fontFallbacks: { CorporateSansMissing: 'Liberation Sans' },
    })
    expect(() => assertNoAudienceLeak(audienceTree, deck)).not.toThrow()
    expect(audienceTree.warnings.some((w) => w.code === 'unsupported_animation')).toBe(false)
    expect(audienceTree.slides[1].sourceIndex).toBeUndefined()
    expect(audienceTree.slides[1].audienceIndex).toBe(1)
    expect(audienceTree.preservedUnsupportedCount).toBe(1) // visible SmartArt placeholder only

    // Table cell font fallback applied directly on RenderTableCell
    const tableNode = audienceTree.slides[1].layers[0]
    expect(tableNode.kind).toBe('table')
    if (tableNode.kind === 'table') {
      expect(tableNode.cells[0].substituted).toBe(true)
      expect(tableNode.cells[0].resolvedFontFamily).toBe('Liberation Sans')
      expect(tableNode.cells[0].font?.family).toBe('Liberation Sans')
    }

    // Presenter RenderTree keeps sourceIndex, notes, hidden slides, animations warnings, and presenter unsupportedParts
    const presenterTree = buildRenderTree(deck, {
      role: 'presenter',
      availableFonts: ['Inter'],
      fontFallbacks: { CorporateSansMissing: 'Liberation Sans' },
    })
    expect(presenterTree.slides).toHaveLength(3)
    expect(presenterTree.slides[2].sourceIndex).toBe(2)
    expect(presenterTree.warnings.some((w) => w.code === 'unsupported_animation')).toBe(true)
    expect(presenterTree.preservedUnsupportedCount).toBe(3) // deck + slide + nested shape

    // Tampered audience trees with leaked sourceIndex, unsupportedParts, or unsupported_animation must fail assertNoAudienceLeak
    expect(() =>
      assertNoAudienceLeak({
        ...deepClone(audienceTree),
        slides: [{ ...deepClone(audienceTree.slides[0]), sourceIndex: 2 }],
      }),
    ).toThrow(/sourceIndex/)
    expect(() =>
      assertNoAudienceLeak({
        ...deepClone(audienceTree),
        warnings: [{ code: 'unsupported_animation', severity: 'warning', message: 'leaked' }],
      }),
    ).toThrow(/unsupported_animation/)
    expect(() =>
      assertNoAudienceLeak({
        ...deepClone(audience),
        unsupportedParts: [],
      }),
    ).toThrow(/unsupportedParts/)
  })

  it('supports recursive GroupShape edits, protects groups containing unsupported shapes, preserves exact undo order, and handles idempotent retries', () => {
    const deck = createControlDeck()
    const originalSnapshot = deepClone(deck)

    // Keep viewState / selection independent across reorders
    let viewState = createViewState('host-crm', 'presenter', 'slide-data')
    viewState = withSelection(viewState, 'slide-data', ['shape-group-caption'])
    viewState = withViewport(viewState, { zoom: 1.25 })
    const reordered = applyOperation(deck, {
      operationId: 'op-reorder',
      deckId: deck.deckId,
      expectedRevision: 'rev-1',
      operation: { type: 'reorder_slide', slideId: 'slide-data', targetIndex: 0 },
    })
    expect(reordered.ok).toBe(true)
    if (reordered.ok) {
      expect(findSlideIndexById(reordered.deck, 'slide-data')).toBe(0)
      expect(resolveActiveSlideId(reordered.deck.slides, viewState.selection.selectedSlideId)).toBe('slide-data')
    }

    // Empty operationId rejected
    const emptyOpId = applyOperation(deck, {
      operationId: '   ',
      deckId: deck.deckId,
      expectedRevision: 'rev-1',
      operation: { type: 'set_slide_notes', slideId: 'slide-intro', notes: 'x' },
    })
    expect(emptyOpId.ok).toBe(false)
    if (!emptyOpId.ok) expect(emptyOpId.code).toBe('invalid_operation')

    // Recursive move inside GroupShape + undo
    const movedNested = applyOperation(deck, {
      operationId: 'op-move-nested',
      deckId: deck.deckId,
      expectedRevision: 'rev-1',
      operation: {
        type: 'move_shape',
        slideId: 'slide-data',
        shapeId: 'shape-group-caption',
        x: 42,
        y: 84,
      },
    })
    expect(movedNested.ok).toBe(true)
    if (!movedNested.ok) throw new Error(movedNested.message)
    const nestedAfter = findShapeInShapes(movedNested.deck.slides[2].shapes, 'shape-group-caption')
    expect(nestedAfter?.geometry.x).toBe(42)
    expect(nestedAfter?.geometry.y).toBe(84)
    const undoneNested = undoOperation(movedNested.deck, movedNested.inverse, 'rev-1')
    expect(undoneNested.ok).toBe(true)
    if (undoneNested.ok) expect(undoneNested.deck).toEqual(originalSnapshot)

    // Duplicate shapeId colliding with nested group child rejected
    const dupNested = applyOperation(deck, {
      operationId: 'op-dup-nested',
      deckId: deck.deckId,
      expectedRevision: 'rev-1',
      operation: {
        type: 'add_shape',
        slideId: 'slide-data',
        shape: {
          kind: 'text',
          shapeId: 'shape-group-caption',
          layerOrder: 99,
          geometry: { x: 0, y: 0, width: 100, height: 30 },
          runs: [{ text: 'Collision', font: { family: 'Inter', sizePt: 14 } }],
        },
      },
    })
    expect(dupNested.ok).toBe(false)
    if (!dupNested.ok) expect(dupNested.code).toBe('duplicate_shape_id')

    // Refuses deleting GroupShape containing preserved UnsupportedShape
    const blockedGroupDelete = applyOperation(deck, {
      operationId: 'op-del-group-with-unsupported',
      deckId: deck.deckId,
      expectedRevision: 'rev-1',
      operation: {
        type: 'delete_shape',
        slideId: 'slide-data',
        shapeId: 'shape-callout-group',
      },
    })
    expect(blockedGroupDelete.ok).toBe(false)
    if (!blockedGroupDelete.ok) expect(blockedGroupDelete.code).toBe('unsupported_target')

    // Deleting a non-unsupported shape inside GroupShape preserves exact index + parentGroupId on undo!
    const deletedNested = applyOperation(deck, {
      operationId: 'op-del-nested-caption',
      deckId: deck.deckId,
      expectedRevision: 'rev-1',
      operation: {
        type: 'delete_shape',
        slideId: 'slide-data',
        shapeId: 'shape-group-caption',
      },
    })
    expect(deletedNested.ok).toBe(true)
    if (!deletedNested.ok) throw new Error(deletedNested.message)
    expect(deletedNested.inverse.operation).toMatchObject({
      type: 'add_shape',
      parentGroupId: 'shape-callout-group',
      insertIndex: 0,
    })
    const restoredNested = undoOperation(deletedNested.deck, deletedNested.inverse, 'rev-1')
    expect(restoredNested.ok).toBe(true)
    if (restoredNested.ok) {
      expect(restoredNested.deck).toEqual(originalSnapshot)
    }

    // Deleting middle top-level shape restores exact array index on undo
    const deletedMiddle = applyOperation(deck, {
      operationId: 'op-del-chart',
      deckId: deck.deckId,
      expectedRevision: 'rev-1',
      operation: { type: 'delete_shape', slideId: 'slide-data', shapeId: 'shape-growth-chart' },
    })
    expect(deletedMiddle.ok).toBe(true)
    if (!deletedMiddle.ok) throw new Error(deletedMiddle.message)
    const restoredMiddle = undoOperation(deletedMiddle.deck, deletedMiddle.inverse, 'rev-1')
    expect(restoredMiddle.ok).toBe(true)
    if (restoredMiddle.ok) {
      expect(restoredMiddle.deck.slides[2].shapes.map((s) => s.shapeId)).toEqual(
        originalSnapshot.slides[2].shapes.map((s) => s.shapeId),
      )
      expect(restoreFromCheckpoint(deletedMiddle.checkpoint)).toEqual(originalSnapshot)
    }

    // Idempotent retry deduplication & payload mismatch conflict
    const history: OperationHistory = new Map()
    const env = {
      operationId: 'op-idem-1',
      deckId: deck.deckId,
      expectedRevision: 'rev-1',
      operation: { type: 'set_slide_notes' as const, slideId: 'slide-intro', notes: 'Idempotent' },
    }
    const first = applyOperationIdempotent(deck, env, history)
    expect(first.ok).toBe(true)
    const retry = applyOperationIdempotent(deck, env, history)
    expect(retry.ok).toBe(true)
    if (retry.ok && first.ok) {
      expect(retry.replayed).toBe(true)
      expect(retry.nextRevision).toBe(first.nextRevision)
    }
    const mismatch = applyOperationIdempotent(
      deck,
      { ...env, operation: { type: 'set_slide_notes', slideId: 'slide-intro', notes: 'Mutated!' } },
      history,
    )
    expect(mismatch.ok).toBe(false)
    if (!mismatch.ok) expect(mismatch.code).toBe('idempotency_conflict')
  })

  it('supports add_slide, duplicate_slide, delete_slide, set_slide_background, set_slide_layout and counts nested unsupported parts in copies', () => {
    const deck = createControlDeck()

    const added = applyOperation(deck, {
      operationId: 'op-add-slide',
      deckId: deck.deckId,
      expectedRevision: 'rev-1',
      operation: {
        type: 'add_slide',
        insertIndex: 1,
        slide: {
          slideId: 'slide-agenda',
          hidden: false,
          notes: 'Agenda notes',
          layout: 'agenda',
          background: { kind: 'solid', value: '#ffffff' },
          shapes: [],
        },
      },
    })
    expect(added.ok).toBe(true)
    if (!added.ok) throw new Error(added.message)
    expect(added.deck.slides[1].slideId).toBe('slide-agenda')

    const duped = applyOperation(added.deck, {
      operationId: 'op-dup-slide',
      deckId: deck.deckId,
      expectedRevision: added.nextRevision,
      operation: {
        type: 'duplicate_slide',
        slideId: 'slide-agenda',
        newSlideId: 'slide-agenda-2',
      },
    })
    expect(duped.ok).toBe(true)
    if (!duped.ok) throw new Error(duped.message)
    expect(duped.deck.slides[2].slideId).toBe('slide-agenda-2')

    const bgSet = applyOperation(duped.deck, {
      operationId: 'op-bg',
      deckId: deck.deckId,
      expectedRevision: duped.nextRevision,
      operation: {
        type: 'set_slide_background',
        slideId: 'slide-agenda-2',
        background: { kind: 'gradient', value: 'linear-gradient(90deg, #0f172a, #1e293b)' },
      },
    })
    expect(bgSet.ok).toBe(true)
    if (!bgSet.ok) throw new Error(bgSet.message)

    const layoutSet = applyOperation(bgSet.deck, {
      operationId: 'op-layout',
      deckId: deck.deckId,
      expectedRevision: bgSet.nextRevision,
      operation: { type: 'set_slide_layout', slideId: 'slide-agenda-2', layout: 'two-column' },
    })
    expect(layoutSet.ok).toBe(true)
    if (!layoutSet.ok) throw new Error(layoutSet.message)
    expect(layoutSet.deck.slides[2].layout).toBe('two-column')

    const delSlide = applyOperation(layoutSet.deck, {
      operationId: 'op-del-slide',
      deckId: deck.deckId,
      expectedRevision: layoutSet.nextRevision,
      operation: { type: 'delete_slide', slideId: 'slide-agenda-2' },
    })
    expect(delSlide.ok).toBe(true)
    if (!delSlide.ok) throw new Error(delSlide.message)
    const undoneDelSlide = undoOperation(delSlide.deck, delSlide.inverse)
    expect(undoneDelSlide.ok).toBe(true)
    if (undoneDelSlide.ok) {
      expect(undoneDelSlide.deck.slides[2].slideId).toBe('slide-agenda-2')
      expect(undoneDelSlide.deck.slides[2].layout).toBe('two-column')
    }

    // exportStaticCopy and convertLegacyPptToCopy recursively include nested unsupported shapes inside GroupShape
    const audienceCopy = exportStaticCopy(deck, { role: 'audience', availableFonts: ['Inter'] })
    expect(audienceCopy.preservedUnsupportedParts).toHaveLength(1)
    expect(audienceCopy.preservedUnsupportedParts[0].partRef).toBe('ppt/diagrams/data1.xml')

    const presenterCopy = exportStaticCopy(deck, { role: 'presenter', availableFonts: ['Inter'] })
    expect(presenterCopy.preservedUnsupportedParts).toHaveLength(3)

    const legacyPpt: Deck = { ...deepClone(deck), deckId: 'legacy-1999', sourceFormat: 'ppt' }
    const converted = convertLegacyPptToCopy(legacyPpt)
    expect(converted.preservedUnsupportedCount).toBe(3)
  })
})
