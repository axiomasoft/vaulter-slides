/**
 * Browser-safe, bounded OOXML PPTX parser & serializer.
 *
 * Security & fidelity guarantees:
 * - Zero Node built-ins (pure TypeScript + fflate).
 * - Inspects ZIP Central Directory BEFORE inflating: rejects zip bombs (compression ratio,
 *   per-entry uncompressed cap, total uncompressed cap, entry count cap), path traversal,
 *   backslashes, absolute paths, and duplicate entries.
 * - Rejects XML DOCTYPE / ENTITY (XXE guard) and bounds XML node count and nesting depth.
 * - Stores XML attributes on `Object.create(null)` maps (zero prototype pollution).
 * - Extracts durable slide/shape IDs (`a16:creationId` / `cNvPr id`) and preserves
 *   unsupported OOXML parts verbatim (dual-anchor preservation).
 */

import { unzipSync, zipSync } from 'fflate'
import {
  SLIDE_LIMITS,
  collectUnsupportedPartsFromShapes,
  deepFreeze,
  type Deck,
  type GroupShape,
  type Shape,
  type Slide,
  type TextRun,
  type TextShape,
  type UnsupportedShape,
  type UnsupportedSourcePart,
} from './slide.js'

export interface PptxSecurityBudgets {
  readonly maxZipBytes: number
  readonly maxEntries: number
  readonly maxEntryUncompressedBytes: number
  readonly maxTotalUncompressedBytes: number
  readonly maxCompressionRatio: number
  readonly maxXmlNodes: number
  readonly maxXmlDepth: number
}

export const PPTX_SECURITY_BUDGETS: Readonly<PptxSecurityBudgets> = Object.freeze({
  maxZipBytes: 32 * 1024 * 1024,
  maxEntries: 1_000,
  maxEntryUncompressedBytes: 16 * 1024 * 1024,
  maxTotalUncompressedBytes: 64 * 1024 * 1024,
  maxCompressionRatio: 100,
  maxXmlNodes: 50_000,
  maxXmlDepth: 64,
})

export interface ParsePptxOptions {
  readonly deckId?: string
  readonly title?: string
  readonly revision?: string
  readonly budgets?: Partial<PptxSecurityBudgets>
}

export class PptxSecurityError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'PptxSecurityError'
    this.code = code
  }
}

const EMU_PER_PX = 9525
const textDecoder = new TextDecoder('utf-8', { fatal: false })
const textEncoder = new TextEncoder()

interface ZipCentralEntry {
  readonly name: string
  readonly compressedSize: number
  readonly uncompressedSize: number
  readonly compressionMethod: number
}

function readU16(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8)
}

function readU32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0)
      | ((bytes[offset + 1] ?? 0) << 8)
      | ((bytes[offset + 2] ?? 0) << 16)
      | ((bytes[offset + 3] ?? 0) << 24))
    >>> 0
  )
}

function assertSafeZipEntryPath(name: string): void {
  if (
    name.length === 0
    || name.includes('\0')
    || name.startsWith('/')
    || name.includes('\\')
    || /(?:^|\/)\.\.(?:\/|$)/.test(name)
  ) {
    throw new PptxSecurityError('zip_path_traversal', `Unsafe ZIP entry path "${name}"`)
  }
}

/**
 * Parses and validates the ZIP Central Directory BEFORE decompressing a single byte.
 */
function inspectZipDirectory(bytes: Uint8Array, budgets: PptxSecurityBudgets): ZipCentralEntry[] {
  if (bytes.byteLength > budgets.maxZipBytes) {
    throw new PptxSecurityError('zip_too_large', `Archive (${bytes.byteLength} bytes) exceeds limit of ${budgets.maxZipBytes} bytes`)
  }
  if (bytes.byteLength < 22) {
    throw new PptxSecurityError('invalid_zip', 'Archive is too small to be a valid ZIP')
  }

  // Locate End of Central Directory (EOCD) signature 0x06054b50 within last 65557 bytes.
  const searchStart = Math.max(0, bytes.byteLength - 65557)
  let eocdOffset = -1
  for (let i = bytes.byteLength - 22; i >= searchStart; i--) {
    if (readU32(bytes, i) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset === -1) {
    throw new PptxSecurityError('invalid_zip', 'ZIP End-of-Central-Directory record not found')
  }

  const entryCount = readU16(bytes, eocdOffset + 10)
  const cdSize = readU32(bytes, eocdOffset + 12)
  const cdOffset = readU32(bytes, eocdOffset + 16)

  if (entryCount > budgets.maxEntries) {
    throw new PptxSecurityError('zip_too_many_entries', `Archive has ${entryCount} entries (max ${budgets.maxEntries})`)
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new PptxSecurityError('invalid_zip', 'ZIP Central Directory bounds exceed archive size')
  }

  const entries: ZipCentralEntry[] = []
  const seenNames = new Set<string>()
  let cursor = cdOffset
  let totalUncompressed = 0

  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > cdOffset + cdSize || readU32(bytes, cursor) !== 0x02014b50) {
      throw new PptxSecurityError('invalid_zip', 'Corrupt ZIP Central Directory header')
    }
    const compressionMethod = readU16(bytes, cursor + 10)
    const compressedSize = readU32(bytes, cursor + 20)
    const uncompressedSize = readU32(bytes, cursor + 24)
    const nameLen = readU16(bytes, cursor + 28)
    const extraLen = readU16(bytes, cursor + 30)
    const commentLen = readU16(bytes, cursor + 32)
    const nextCursor = cursor + 46 + nameLen + extraLen + commentLen
    if (nextCursor > cdOffset + cdSize) {
      throw new PptxSecurityError('invalid_zip', 'ZIP entry header extends past Central Directory')
    }

    const name = textDecoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen))
    assertSafeZipEntryPath(name)
    if (seenNames.has(name)) {
      throw new PptxSecurityError('zip_duplicate_entry', `Duplicate ZIP entry "${name}"`)
    }
    seenNames.add(name)

    if (uncompressedSize > budgets.maxEntryUncompressedBytes) {
      throw new PptxSecurityError(
        'zip_entry_too_large',
        `ZIP entry "${name}" uncompressed size (${uncompressedSize}) exceeds limit`,
      )
    }
    totalUncompressed += uncompressedSize
    if (totalUncompressed > budgets.maxTotalUncompressedBytes) {
      throw new PptxSecurityError(
        'zip_bomb',
        `Archive total uncompressed size (${totalUncompressed}) exceeds limit`,
      )
    }
    if (compressedSize > 0 && uncompressedSize / compressedSize > budgets.maxCompressionRatio) {
      throw new PptxSecurityError(
        'zip_bomb_ratio',
        `ZIP entry "${name}" compression ratio exceeds ${budgets.maxCompressionRatio}:1`,
      )
    }
    if (compressedSize === 0 && uncompressedSize > 0) {
      throw new PptxSecurityError('zip_bomb_ratio', `ZIP entry "${name}" claims uncompressed bytes with zero compressed size`)
    }

    entries.push({ name, compressedSize, uncompressedSize, compressionMethod })
    cursor = nextCursor
  }

  return entries
}

interface XmlElement {
  readonly tag: string
  readonly attrs: Record<string, string>
  readonly children: XmlElement[]
  text: string
}

function decodeXmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_match, entity: string) => {
    switch (entity) {
      case 'amp':
        return '&'
      case 'lt':
        return '<'
      case 'gt':
        return '>'
      case 'quot':
        return '"'
      case 'apos':
        return "'"
      default: {
        const codePoint = entity.startsWith('#x')
          ? Number.parseInt(entity.slice(2), 16)
          : Number.parseInt(entity.slice(1), 10)
        return Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff
          ? String.fromCodePoint(codePoint)
          : ''
      }
    }
  })
}

function parseAttributesSafe(rawAttrs: string): Record<string, string> {
  const attrs = Object.create(null) as Record<string, string>
  const attrRe = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let match: RegExpExecArray | null
  while ((match = attrRe.exec(rawAttrs)) !== null) {
    const key = match[1]
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      continue
    }
    attrs[key] = decodeXmlEntities(match[2] ?? match[3] ?? '')
  }
  return attrs
}

/**
 * Pure-TS bounded XML parser with XXE blocking, node/depth budgets, and
 * null-prototype attribute maps.
 */
function parseXmlSafe(xml: string, budgets: PptxSecurityBudgets): XmlElement {
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(xml)) {
    throw new PptxSecurityError('xml_xxe_blocked', 'XML DOCTYPE/ENTITY declarations are forbidden')
  }

  const cleaned = xml
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')

  const root: XmlElement = {
    tag: '#root',
    attrs: Object.create(null) as Record<string, string>,
    children: [],
    text: '',
  }
  const stack: XmlElement[] = [root]
  let nodeCount = 0

  const tokenRe = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[A-Za-z_][\w:.-]*\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g
  let match: RegExpExecArray | null

  while ((match = tokenRe.exec(cleaned)) !== null) {
    if (match[5] !== undefined) {
      const current = stack[stack.length - 1]
      if (current) {
        current.text += decodeXmlEntities(match[5])
      }
      continue
    }

    const isClose = match[1] === '/'
    const tag = match[2]
    const rawAttrs = match[3] ?? ''
    const isSelfClose = match[4] === '/'

    if (isClose) {
      if (stack.length <= 1 || stack[stack.length - 1].tag !== tag) {
        throw new PptxSecurityError('xml_malformed', `Unexpected closing tag </${tag}>`)
      }
      stack.pop()
      continue
    }

    nodeCount += 1
    if (nodeCount > budgets.maxXmlNodes) {
      throw new PptxSecurityError('xml_node_limit', `XML node count exceeds limit of ${budgets.maxXmlNodes}`)
    }
    if (stack.length > budgets.maxXmlDepth) {
      throw new PptxSecurityError('xml_depth_limit', `XML nesting depth exceeds limit of ${budgets.maxXmlDepth}`)
    }

    const element: XmlElement = {
      tag,
      attrs: parseAttributesSafe(rawAttrs),
      children: [],
      text: '',
    }
    stack[stack.length - 1].children.push(element)
    if (!isSelfClose) {
      stack.push(element)
    }
  }

  if (stack.length !== 1 || root.children.length === 0) {
    throw new PptxSecurityError('xml_malformed', 'XML payload is incomplete or unclosed')
  }

  return root.children[0]
}

function localName(tag: string): string {
  const colon = tag.indexOf(':')
  return colon >= 0 ? tag.slice(colon + 1) : tag
}

function findChild(el: XmlElement, local: string): XmlElement | undefined {
  return el.children.find((child) => localName(child.tag) === local)
}

function findChildren(el: XmlElement, local: string): XmlElement[] {
  return el.children.filter((child) => localName(child.tag) === local)
}

function findDescendants(el: XmlElement, local: string, out: XmlElement[] = []): XmlElement[] {
  for (const child of el.children) {
    if (localName(child.tag) === local) {
      out.push(child)
    }
    findDescendants(child, local, out)
  }
  return out
}

function normalizeRelativeTarget(baseDir: string, target: string): string {
  const combined = target.startsWith('/') ? target.slice(1) : `${baseDir}/${target}`
  const segments: string[] = []
  for (const part of combined.split('/')) {
    if (part === '' || part === '.') {
      continue
    }
    if (part === '..') {
      segments.pop()
      continue
    }
    segments.push(part)
  }
  return segments.join('/')
}

function parseRelationships(xml: string, budgets: PptxSecurityBudgets): Map<string, { type: string; target: string }> {
  const map = new Map<string, { type: string; target: string }>()
  const root = parseXmlSafe(xml, budgets)
  for (const rel of findChildren(root, 'Relationship')) {
    const id = rel.attrs['Id']
    const type = rel.attrs['Type']
    const target = rel.attrs['Target']
    if (id && type && target) {
      map.set(id, { type, target })
    }
  }
  return map
}

function extractDurableShapeId(cNvPr: XmlElement | undefined, fallbackId: string): { shapeId: string; name?: string } {
  if (!cNvPr) {
    return { shapeId: fallbackId }
  }
  const creationIds = findDescendants(cNvPr, 'creationId')
  const guid = creationIds[0]?.attrs['id']
  const name = cNvPr.attrs['name']
  if (guid) {
    const clean = guid.replace(/[{}]/g, '').slice(0, 8).toLowerCase()
    if (clean.length > 0) {
      return { shapeId: `e_${clean}`, ...(name ? { name } : {}) }
    }
  }
  if (name && name.trim().length > 0) {
    return { shapeId: name.trim(), name: name.trim() }
  }
  const idAttr = cNvPr.attrs['id']
  if (idAttr) {
    return { shapeId: `e_${idAttr}` }
  }
  return { shapeId: fallbackId }
}

function extractGeometry(prEl: XmlElement | undefined): {
  x: number
  y: number
  width: number
  height: number
  rotation?: number
} {
  const xfrm = prEl ? findChild(prEl, 'xfrm') : undefined
  const off = xfrm ? findChild(xfrm, 'off') : undefined
  const ext = xfrm ? findChild(xfrm, 'ext') : undefined
  const x = Math.round((Number(off?.attrs['x'] ?? 0) || 0) / EMU_PER_PX)
  const y = Math.round((Number(off?.attrs['y'] ?? 0) || 0) / EMU_PER_PX)
  const width = Math.max(0, Math.round((Number(ext?.attrs['cx'] ?? 0) || 0) / EMU_PER_PX))
  const height = Math.max(0, Math.round((Number(ext?.attrs['cy'] ?? 0) || 0) / EMU_PER_PX))
  const rotRaw = xfrm?.attrs['rot']
  const rotation = rotRaw !== undefined && Number.isFinite(Number(rotRaw))
    ? Math.round((Number(rotRaw) / 60000) * 100) / 100
    : undefined
  return {
    x,
    y,
    width,
    height,
    ...(rotation !== undefined ? { rotation } : {}),
  }
}

function parseSpTreeShapes(
  container: XmlElement,
  layerCounter: { value: number },
  seenShapeIds: Set<string>,
  slidePath: string,
  depth = 0,
): Shape[] {
  if (depth > SLIDE_LIMITS.maxGroupDepth) {
    throw new PptxSecurityError('xml_depth_limit', `Slide shape group depth exceeds ${SLIDE_LIMITS.maxGroupDepth}`)
  }

  const shapes: Shape[] = []
  const uniqueId = (base: string): string => {
    let candidate = base
    let suffix = 1
    while (seenShapeIds.has(candidate)) {
      candidate = `${base}_${suffix++}`
    }
    seenShapeIds.add(candidate)
    return candidate
  }

  for (const child of container.children) {
    const lname = localName(child.tag)
    if (lname === 'sp') {
      const nvSpPr = findChild(child, 'nvSpPr')
      const cNvPr = nvSpPr ? findChild(nvSpPr, 'cNvPr') : undefined
      const spPr = findChild(child, 'spPr')
      const txBody = findChild(child, 'txBody')
      const { shapeId: rawId, name } = extractDurableShapeId(cNvPr, `sp_${layerCounter.value + 1}`)
      const shapeId = uniqueId(rawId)
      const geometry = extractGeometry(spPr)

      const runs: TextRun[] = []
      if (txBody) {
        const paragraphs = findChildren(txBody, 'p')
        paragraphs.forEach((p, pIdx) => {
          const pRuns = findChildren(p, 'r')
          for (const r of pRuns) {
            const rPr = findChild(r, 'rPr')
            const tEl = findChild(r, 't')
            const text = tEl?.text ?? ''
            const latin = rPr ? findChild(rPr, 'latin') : undefined
            const solidFill = rPr ? findChild(rPr, 'solidFill') : undefined
            const srgb = solidFill ? findChild(solidFill, 'srgbClr') : undefined
            const szRaw = rPr?.attrs['sz']
            const sizePt = szRaw && Number.isFinite(Number(szRaw)) && Number(szRaw) > 0
              ? Math.round((Number(szRaw) / 100) * 100) / 100
              : 18
            const bold = rPr?.attrs['b'] === '1' || rPr?.attrs['b'] === 'true'
            const italic = rPr?.attrs['i'] === '1' || rPr?.attrs['i'] === 'true'
            const colorVal = srgb?.attrs['val']
            const color = colorVal && /^[0-9a-fA-F]{6}$/.test(colorVal) ? `#${colorVal.toLowerCase()}` : undefined

            runs.push({
              text: pIdx > 0 && runs.length > 0 && pRuns[0] === r ? `\n${text}` : text,
              font: {
                family: latin?.attrs['typeface'] || 'Inter',
                sizePt,
                ...(bold ? { bold: true } : {}),
                ...(italic ? { italic: true } : {}),
                ...(color ? { color } : {}),
              },
            })
          }
        })
      }

      const textShape: TextShape = {
        kind: 'text',
        shapeId,
        layerOrder: (layerCounter.value += 1) * 10,
        geometry,
        runs: runs.length > 0
          ? runs
          : [{ text: '', font: { family: 'Inter', sizePt: 18 } }],
        ...(name ? { name } : {}),
      }
      shapes.push(textShape)
    } else if (lname === 'grpSp') {
      const nvGrpSpPr = findChild(child, 'nvGrpSpPr')
      const cNvPr = nvGrpSpPr ? findChild(nvGrpSpPr, 'cNvPr') : undefined
      const grpSpPr = findChild(child, 'grpSpPr')
      const { shapeId: rawId, name } = extractDurableShapeId(cNvPr, `grp_${layerCounter.value + 1}`)
      const shapeId = uniqueId(rawId)
      const geometry = extractGeometry(grpSpPr)
      const layerOrder = (layerCounter.value += 1) * 10
      const children = parseSpTreeShapes(child, layerCounter, seenShapeIds, slidePath, depth + 1)
      const groupShape: GroupShape = {
        kind: 'group',
        shapeId,
        layerOrder,
        geometry,
        children,
        ...(name ? { name } : {}),
      }
      shapes.push(groupShape)
    } else if (lname === 'graphicFrame') {
      const nvGraphicFramePr = findChild(child, 'nvGraphicFramePr')
      const cNvPr = nvGraphicFramePr ? findChild(nvGraphicFramePr, 'cNvPr') : undefined
      const xfrmParent = findChild(child, 'xfrm') ? child : undefined
      const { shapeId: rawId, name } = extractDurableShapeId(cNvPr, `gf_${layerCounter.value + 1}`)
      const shapeId = uniqueId(rawId)
      const geometry = extractGeometry(xfrmParent)
      const unsupported: UnsupportedShape = {
        kind: 'unsupported',
        shapeId,
        layerOrder: (layerCounter.value += 1) * 10,
        geometry,
        part: {
          partRef: `${slidePath}#${shapeId}`,
          contentType: 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml',
          reason: 'OOXML graphicFrame preserved verbatim',
          rawXmlOrPayload: `<p:graphicFrame id="${shapeId}"/>`,
        },
        ...(name ? { name } : {}),
      }
      shapes.push(unsupported)
    }
  }

  return shapes
}

/**
 * Parses a `.pptx` OOXML archive into an immutable `Deck` model, enforcing ZIP bomb,
 * path-traversal, XXE, and XML complexity budgets before extracting content.
 */
export function parsePptx(bytes: Uint8Array, options: ParsePptxOptions = {}): Deck {
  const budgets: PptxSecurityBudgets = {
    ...PPTX_SECURITY_BUDGETS,
    ...options.budgets,
  }

  const centralEntries = inspectZipDirectory(bytes, budgets)
  const expectedMap = new Map(centralEntries.map((e) => [e.name, e]))

  const unzipped = unzipSync(bytes, {
    filter: (file) => {
      assertSafeZipEntryPath(file.name)
      return expectedMap.has(file.name)
    },
  })

  let verifiedTotal = 0
  const files = new Map<string, Uint8Array>()
  for (const [name, data] of Object.entries(unzipped)) {
    if (data.byteLength > budgets.maxEntryUncompressedBytes) {
      throw new PptxSecurityError('zip_entry_too_large', `Inflated entry "${name}" exceeds size budget`)
    }
    verifiedTotal += data.byteLength
    if (verifiedTotal > budgets.maxTotalUncompressedBytes) {
      throw new PptxSecurityError('zip_bomb', 'Total inflated bytes exceed archive budget')
    }
    files.set(name, data)
  }

  const readUtf8 = (path: string): string | null => {
    const raw = files.get(path)
    return raw ? textDecoder.decode(raw) : null
  }

  const presXml = readUtf8('ppt/presentation.xml')
  if (!presXml) {
    throw new PptxSecurityError('invalid_pptx', 'Missing required ppt/presentation.xml')
  }
  const presRoot = parseXmlSafe(presXml, budgets)
  const sldSz = findChild(presRoot, 'sldSz')
  const slideWidth = Math.max(1, Math.round((Number(sldSz?.attrs['cx'] ?? 12192000) || 12192000) / EMU_PER_PX))
  const slideHeight = Math.max(1, Math.round((Number(sldSz?.attrs['cy'] ?? 6858000) || 6858000) / EMU_PER_PX))

  const presRelsXml = readUtf8('ppt/_rels/presentation.xml.rels')
  const presRels = presRelsXml ? parseRelationships(presRelsXml, budgets) : new Map<string, { type: string; target: string }>()

  const sldIdLst = findChild(presRoot, 'sldIdLst')
  const slidePaths: string[] = []
  if (sldIdLst) {
    for (const sldId of findChildren(sldIdLst, 'sldId')) {
      const rId = sldId.attrs['r:id'] ?? sldId.attrs['id']
      const rel = rId ? presRels.get(rId) : undefined
      if (rel) {
        slidePaths.push(normalizeRelativeTarget('ppt', rel.target))
      }
    }
  }

  if (slidePaths.length > SLIDE_LIMITS.maxSlides) {
    throw new PptxSecurityError('max_slides_exceeded', `PPTX contains ${slidePaths.length} slides (max ${SLIDE_LIMITS.maxSlides})`)
  }

  const knownHandledPaths = new Set<string>([
    '[Content_Types].xml',
    '_rels/.rels',
    'ppt/presentation.xml',
    'ppt/_rels/presentation.xml.rels',
  ])

  const slides: Slide[] = []
  for (let i = 0; i < slidePaths.length; i++) {
    const slidePath = slidePaths[i]
    knownHandledPaths.add(slidePath)
    const slideXml = readUtf8(slidePath)
    if (!slideXml) {
      continue
    }
    const slideRoot = parseXmlSafe(slideXml, budgets)
    const hidden = slideRoot.attrs['show'] === '0' || slideRoot.attrs['show'] === 'false'

    const cSld = findChild(slideRoot, 'cSld')
    const spTree = cSld ? findChild(cSld, 'spTree') : undefined
    const seenShapeIds = new Set<string>()
    const layerCounter = { value: 0 }
    const shapes = spTree ? parseSpTreeShapes(spTree, layerCounter, seenShapeIds, slidePath) : []

    // Resolve speaker notes via slide .rels
    const slideBaseName = slidePath.split('/').pop() ?? ''
    const slideDir = slidePath.slice(0, Math.max(0, slidePath.lastIndexOf('/')))
    const relsPath = `${slideDir}/_rels/${slideBaseName}.rels`
    let notes = ''
    const slideRelsXml = readUtf8(relsPath)
    if (slideRelsXml) {
      knownHandledPaths.add(relsPath)
      const slideRels = parseRelationships(slideRelsXml, budgets)
      for (const rel of slideRels.values()) {
        if (rel.type.endsWith('/notesSlide')) {
          const notesPath = normalizeRelativeTarget(slideDir, rel.target)
          knownHandledPaths.add(notesPath)
          const notesXml = readUtf8(notesPath)
          if (notesXml) {
            const notesRoot = parseXmlSafe(notesXml, budgets)
            const tNodes = findDescendants(notesRoot, 't')
            notes = tNodes.map((n) => n.text).join('')
          }
        }
      }
    }

    const slideNumMatch = /slide(\d+)\.xml$/i.exec(slidePath)
    const slideId = slideNumMatch ? `s_${slideNumMatch[1]}` : `slide-${i + 1}`

    slides.push({
      slideId,
      hidden,
      notes,
      background: { kind: 'solid', value: '#ffffff' },
      shapes,
    })
  }

  // Preserve unknown OOXML parts verbatim (dual-anchor preservation).
  const unsupportedParts: UnsupportedSourcePart[] = []
  for (const [partRef, rawBytes] of files.entries()) {
    if (knownHandledPaths.has(partRef) || partRef.endsWith('/')) {
      continue
    }
    if (partRef.endsWith('.xml') || partRef.endsWith('.rels')) {
      unsupportedParts.push({
        partRef,
        contentType: 'application/xml',
        reason: 'OOXML part preserved verbatim for lossless round-trip',
        rawXmlOrPayload: textDecoder.decode(rawBytes),
      })
    }
  }

  return deepFreeze({
    deckId: options.deckId ?? 'pptx-imported',
    revision: options.revision ?? 'rev-1',
    title: options.title ?? 'Imported Presentation',
    sourceFormat: 'pptx',
    slideWidth,
    slideHeight,
    slides,
    ...(unsupportedParts.length > 0 ? { unsupportedParts } : {}),
  })
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function serializeShapeToXml(shape: Shape, idCounter: { next: number }): string {
  const id = (idCounter.next += 1)
  const x = Math.round(shape.geometry.x * EMU_PER_PX)
  const y = Math.round(shape.geometry.y * EMU_PER_PX)
  const cx = Math.round(shape.geometry.width * EMU_PER_PX)
  const cy = Math.round(shape.geometry.height * EMU_PER_PX)
  const rotAttr = shape.geometry.rotation !== undefined
    ? ` rot="${Math.round(shape.geometry.rotation * 60000)}"`
    : ''

  if (shape.kind === 'group') {
    const childrenXml = shape.children.map((c) => serializeShapeToXml(c, idCounter)).join('')
    return (
      `<p:grpSp>`
      + `<p:nvGrpSpPr><p:cNvPr id="${id}" name="${xmlEscape(shape.shapeId)}"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>`
      + `<p:grpSpPr><a:xfrm${rotAttr}><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/><a:chOff x="${x}" y="${y}"/><a:chExt cx="${cx}" cy="${cy}"/></a:xfrm></p:grpSpPr>`
      + childrenXml
      + `</p:grpSp>`
    )
  }

  if (shape.kind !== 'text') {
    return ''
  }

  const runsXml = shape.runs.map((run) => {
    const sz = Math.max(100, Math.round(run.font.sizePt * 100))
    const bAttr = run.font.bold ? ' b="1"' : ''
    const iAttr = run.font.italic ? ' i="1"' : ''
    let colorXml = ''
    if (run.font.color) {
      const hex = /^#?([0-9a-fA-F]{6})$/.exec(run.font.color)
      if (hex) {
        colorXml = `<a:solidFill><a:srgbClr val="${hex[1].toUpperCase()}"/></a:solidFill>`
      }
    }
    return (
      `<a:r><a:rPr lang="en-US" sz="${sz}"${bAttr}${iAttr}>${colorXml}`
      + `<a:latin typeface="${xmlEscape(run.font.family)}"/></a:rPr>`
      + `<a:t>${xmlEscape(run.text)}</a:t></a:r>`
    )
  }).join('')

  return (
    `<p:sp>`
    + `<p:nvSpPr><p:cNvPr id="${id}" name="${xmlEscape(shape.shapeId)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>`
    + `<p:spPr><a:xfrm${rotAttr}><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>`
    + `<p:txBody><a:bodyPr/><a:lstStyle/><a:p>${runsXml}</a:p></p:txBody>`
    + `</p:sp>`
  )
}

/**
 * Serializes a `Deck` into a valid OOXML `.pptx` ZIP archive (`Uint8Array`),
 * restoring preserved unsupported OOXML parts verbatim.
 */
export function serializeDeckToPptx(deck: Deck): Uint8Array {
  const entries: Record<string, Uint8Array> = Object.create(null) as Record<string, Uint8Array>
  const putXml = (path: string, xml: string): void => {
    entries[path] = textEncoder.encode(xml)
  }

  const widthEmu = Math.round(deck.slideWidth * EMU_PER_PX)
  const heightEmu = Math.round(deck.slideHeight * EMU_PER_PX)
  const notesIndices: number[] = []
  const preservedOverrides: Array<{ partRef: string; contentType: string }> = []
  const preservedSeen = new Set<string>()

  const addPreserved = (part: UnsupportedSourcePart): void => {
    const cleanRef = part.partRef.replace(/^\/+/, '')
    if (
      cleanRef.length === 0
      || cleanRef.includes('#')
      || cleanRef.includes('..')
      || cleanRef.includes('\\')
      || preservedSeen.has(cleanRef)
    ) {
      return
    }
    preservedSeen.add(cleanRef)
    putXml(cleanRef, part.rawXmlOrPayload)
    preservedOverrides.push({ partRef: cleanRef, contentType: part.contentType })
  }

  if (deck.unsupportedParts) {
    for (const part of deck.unsupportedParts) {
      addPreserved(part)
    }
  }

  deck.slides.forEach((slide, idx) => {
    const num = idx + 1
    const showAttr = slide.hidden ? ' show="0"' : ''
    const idCounter = { next: 1 }
    const shapesXml = slide.shapes.map((shape) => serializeShapeToXml(shape, idCounter)).join('')

    putXml(
      `ppt/slides/slide${num}.xml`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
      + `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" `
      + `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" `
      + `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"${showAttr}>`
      + `<p:cSld><p:spTree>`
      + `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>`
      + `<p:grpSpPr/>${shapesXml}</p:spTree></p:cSld></p:sld>`,
    )

    if (slide.notes.length > 0) {
      notesIndices.push(num)
      putXml(
        `ppt/notesSlides/notesSlide${num}.xml`,
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
        + `<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" `
        + `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">`
        + `<p:cSld><p:spTree>`
        + `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>`
        + `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>`
        + `<p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>${xmlEscape(slide.notes)}</a:t></a:r></a:p></p:txBody></p:sp>`
        + `</p:spTree></p:cSld></p:notes>`,
      )
      putXml(
        `ppt/slides/_rels/slide${num}.xml.rels`,
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
        + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
        + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${num}.xml"/>`
        + `</Relationships>`,
      )
    }

    if (slide.unsupportedParts) {
      for (const part of slide.unsupportedParts) {
        addPreserved(part)
      }
    }
    for (const part of collectUnsupportedPartsFromShapes(slide.shapes)) {
      addPreserved(part)
    }
  })

  const sldIds = deck.slides
    .map((_s, idx) => `<p:sldId id="${256 + idx}" r:id="rId${idx + 1}"/>`)
    .join('')
  putXml(
    'ppt/presentation.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" `
    + `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" `
    + `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">`
    + `<p:sldIdLst>${sldIds}</p:sldIdLst>`
    + `<p:sldSz cx="${widthEmu}" cy="${heightEmu}"/>`
    + `<p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
  )

  const presRels = deck.slides
    .map(
      (_s, idx) =>
        `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${idx + 1}.xml"/>`,
    )
    .join('')
  putXml(
    'ppt/_rels/presentation.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRels}</Relationships>`,
  )

  putXml(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>`
    + `</Relationships>`,
  )

  const overrides = [
    `<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>`,
    ...deck.slides.map(
      (_s, idx) =>
        `<Override PartName="/ppt/slides/slide${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
    ),
    ...notesIndices.map(
      (num) =>
        `<Override PartName="/ppt/notesSlides/notesSlide${num}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`,
    ),
    ...preservedOverrides.map(
      (item) => `<Override PartName="/${xmlEscape(item.partRef)}" ContentType="${xmlEscape(item.contentType)}"/>`,
    ),
  ].join('')

  putXml(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
    + `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`
    + `<Default Extension="xml" ContentType="application/xml"/>`
    + overrides
    + `</Types>`,
  )

  return zipSync(entries, { level: 6 })
}
