import { zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import {
  PptxSecurityError,
  parsePptx,
  serializeDeckToPptx,
  type Deck,
} from '../packages/runtime/src/index.js'

const enc = new TextEncoder()

describe('bounded OOXML PPTX parser & serializer', () => {
  it('round-trips slides, text runs, speaker notes, hidden state, dimensions, and preserved unsupported OOXML parts', () => {
    const source: Deck = {
      deckId: 'deck-roundtrip',
      revision: 'rev-1',
      title: 'Roundtrip Deck',
      sourceFormat: 'pptx',
      slideWidth: 1280,
      slideHeight: 720,
      unsupportedParts: [
        {
          partRef: 'ppt/customXml/item1.xml',
          contentType: 'application/xml',
          reason: 'Custom XML part',
          rawXmlOrPayload: '<customData id="keep-me">42</customData>',
        },
      ],
      slides: [
        {
          slideId: 's_1',
          hidden: false,
          notes: 'Speaker note for slide 1',
          background: { kind: 'solid', value: '#ffffff' },
          shapes: [
            {
              kind: 'text',
              shapeId: 'title-box',
              layerOrder: 10,
              geometry: { x: 80, y: 100, width: 900, height: 100, rotation: 15 },
              runs: [
                {
                  text: 'Hello OOXML',
                  font: { family: 'Inter', sizePt: 36, bold: true, italic: true, color: '#1d4ed8' },
                },
              ],
            },
            {
              kind: 'group',
              shapeId: 'grp-box',
              layerOrder: 20,
              geometry: { x: 80, y: 240, width: 500, height: 180 },
              children: [
                {
                  kind: 'text',
                  shapeId: 'child-box',
                  layerOrder: 1,
                  geometry: { x: 10, y: 10, width: 300, height: 60 },
                  runs: [{ text: 'Nested text', font: { family: 'Arial', sizePt: 18 } }],
                },
              ],
            },
          ],
        },
        {
          slideId: 's_2',
          hidden: true,
          notes: 'Hidden backup notes',
          background: { kind: 'solid', value: '#ffffff' },
          shapes: [
            {
              kind: 'text',
              shapeId: 'hidden-box',
              layerOrder: 10,
              geometry: { x: 50, y: 50, width: 400, height: 60 },
              runs: [{ text: 'Backup slide', font: { family: 'Inter', sizePt: 22 } }],
            },
          ],
        },
      ],
    }

    const bytes = serializeDeckToPptx(source)
    expect(bytes[0]).toBe(0x50) // 'P'
    expect(bytes[1]).toBe(0x4b) // 'K'

    const parsed = parsePptx(bytes, { deckId: 'deck-roundtrip', title: 'Roundtrip Deck' })
    expect(parsed.slideWidth).toBe(1280)
    expect(parsed.slideHeight).toBe(720)
    expect(parsed.slides).toHaveLength(2)
    expect(parsed.slides[0].hidden).toBe(false)
    expect(parsed.slides[0].notes).toBe('Speaker note for slide 1')
    expect(parsed.slides[1].hidden).toBe(true)
    expect(parsed.slides[1].notes).toBe('Hidden backup notes')

    const titleShape = parsed.slides[0].shapes[0]
    expect(titleShape.kind).toBe('text')
    if (titleShape.kind === 'text') {
      expect(titleShape.shapeId).toBe('title-box')
      expect(titleShape.geometry.rotation).toBe(15)
      expect(titleShape.runs[0].text).toBe('Hello OOXML')
      expect(titleShape.runs[0].font.bold).toBe(true)
      expect(titleShape.runs[0].font.italic).toBe(true)
      expect(titleShape.runs[0].font.color).toBe('#1d4ed8')
    }

    const groupShape = parsed.slides[0].shapes[1]
    expect(groupShape.kind).toBe('group')
    if (groupShape.kind === 'group') {
      expect(groupShape.children).toHaveLength(1)
      expect(groupShape.children[0].shapeId).toBe('child-box')
    }

    // Preserved customXml part survived verbatim!
    expect(parsed.unsupportedParts?.some((p) => p.partRef === 'ppt/customXml/item1.xml' && p.rawXmlOrPayload.includes('keep-me'))).toBe(true)
  })

  it('rejects ZIP path traversal entries BEFORE inflating', () => {
    const evilZip = zipSync({
      '../escape.xml': enc.encode('<evil/>'),
      'ppt/presentation.xml': enc.encode('<p:presentation/>'),
    })
    expect(() => parsePptx(evilZip)).toThrow(PptxSecurityError)
    try {
      parsePptx(evilZip)
    } catch (err) {
      expect((err as PptxSecurityError).code).toBe('zip_path_traversal')
    }
  })

  it('rejects ZIP bomb compression ratios BEFORE inflating', () => {
    const bomb = zipSync({
      'ppt/presentation.xml': enc.encode('A'.repeat(200_000)),
    }, { level: 9 })
    expect(() => parsePptx(bomb, { budgets: { maxCompressionRatio: 20 } })).toThrow(PptxSecurityError)
    try {
      parsePptx(bomb, { budgets: { maxCompressionRatio: 20 } })
    } catch (err) {
      expect((err as PptxSecurityError).code).toBe('zip_bomb_ratio')
    }
  })

  it('blocks XXE DOCTYPE/ENTITY payloads and resists prototype pollution in XML attributes', () => {
    const xxeZip = zipSync({
      'ppt/presentation.xml': enc.encode('<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><p:presentation/>'),
    })
    expect(() => parsePptx(xxeZip)).toThrow(PptxSecurityError)
    try {
      parsePptx(xxeZip)
    } catch (err) {
      expect((err as PptxSecurityError).code).toBe('xml_xxe_blocked')
    }

    const protoZip = zipSync({
      'ppt/presentation.xml': enc.encode(
        '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" __proto__="polluted" constructor="bad">'
        + '<p:sldIdLst/><p:sldSz cx="12192000" cy="6858000"/></p:presentation>',
      ),
    })
    const parsed = parsePptx(protoZip)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect(parsed.slides).toHaveLength(0)
  })
})
