<script setup lang="ts">
import { computed } from 'vue'
import {
  isUnsafeUrl,
  type RenderLayerNode,
  type RenderTableCell,
  type RenderTextRun,
} from '@vaulter/slides-runtime'

defineOptions({ name: 'LayerNode' })

const props = defineProps<{
  layer: RenderLayerNode
  selectedShapeId: string | null
}>()

const emit = defineEmits<{
  'select-shape': [shapeId: string]
}>()

const SAFE_COLOR_RE = /^(?:#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|(?:rgb|rgba|hsl|hsla)\(\s*[\d.%,\s/]+\)|[a-zA-Z]{3,24})$/

function sanitizeFontFamily(family: string): string {
  const cleaned = family.replace(/[^a-zA-Z0-9\s,'_-]/g, '').trim()
  return cleaned.length > 0 ? cleaned : 'sans-serif'
}

function sanitizeFontSizePt(sizePt: number): string {
  const bounded = Number.isFinite(sizePt) && sizePt > 0 ? Math.min(sizePt, 400) : 14
  return `${bounded}pt`
}

function sanitizeColor(color?: string): string | undefined {
  if (!color) {
    return undefined
  }
  const trimmed = color.trim()
  return SAFE_COLOR_RE.test(trimmed) ? trimmed : undefined
}

const layerStyle = computed<Record<string, string>>(() => {
  const { x, y, width, height, rotation } = props.layer.geometry
  const style: Record<string, string> = {
    position: 'absolute',
    left: `${x}px`,
    top: `${y}px`,
    width: `${width}px`,
    height: `${height}px`,
    zIndex: String(props.layer.layerOrder),
  }
  if (rotation !== undefined && Number.isFinite(rotation) && rotation !== 0) {
    style.transform = `rotate(${rotation}deg)`
    style.transformOrigin = 'center center'
  }
  return style
})

function runStyle(run: RenderTextRun): Record<string, string> {
  const style: Record<string, string> = {
    fontFamily: sanitizeFontFamily(run.resolvedFontFamily),
    fontSize: sanitizeFontSizePt(run.requestedFont.sizePt),
  }
  if (run.requestedFont.bold) {
    style.fontWeight = '700'
  }
  if (run.requestedFont.italic) {
    style.fontStyle = 'italic'
  }
  const color = sanitizeColor(run.requestedFont.color)
  if (color) {
    style.color = color
  }
  return style
}

function cellStyle(cell: RenderTableCell | undefined): Record<string, string> {
  if (!cell?.font && !cell?.resolvedFontFamily) {
    return {}
  }
  const style: Record<string, string> = {}
  const family = cell.resolvedFontFamily ?? cell.font?.family
  if (family) {
    style.fontFamily = sanitizeFontFamily(family)
  }
  if (cell.font) {
    style.fontSize = sanitizeFontSizePt(cell.font.sizePt)
    if (cell.font.bold) {
      style.fontWeight = '700'
    }
    if (cell.font.italic) {
      style.fontStyle = 'italic'
    }
    const color = sanitizeColor(cell.font.color)
    if (color) {
      style.color = color
    }
  }
  return style
}

interface BuiltTableRow {
  readonly rowIndex: number
  readonly cells: ReadonlyArray<{
    readonly key: string
    readonly col: number
    readonly rowSpan: number
    readonly colSpan: number
    readonly cell?: RenderTableCell
  }>
}

/**
 * O(R*C) table matrix builder using a Map for O(1) cell lookup and proper rowspan/colspan coverage.
 */
const tableRows = computed<BuiltTableRow[]>(() => {
  if (props.layer.kind !== 'table') {
    return []
  }
  const cellMap = new Map<string, RenderTableCell>()
  for (const cell of props.layer.cells) {
    cellMap.set(`${cell.row}:${cell.col}`, cell)
  }

  const covered = new Set<string>()
  const rows: BuiltTableRow[] = []

  for (let r = 0; r < props.layer.rows; r++) {
    const rowCells: BuiltTableRow['cells'][number][] = []
    for (let c = 0; c < props.layer.cols; c++) {
      const key = `${r}:${c}`
      if (covered.has(key)) {
        continue
      }
      const cell = cellMap.get(key)
      const rowSpan = Math.max(1, Math.min(cell?.rowSpan ?? 1, props.layer.rows - r))
      const colSpan = Math.max(1, Math.min(cell?.colSpan ?? 1, props.layer.cols - c))
      if (rowSpan > 1 || colSpan > 1) {
        for (let dr = 0; dr < rowSpan; dr++) {
          for (let dc = 0; dc < colSpan; dc++) {
            if (dr !== 0 || dc !== 0) {
              covered.add(`${r + dr}:${c + dc}`)
            }
          }
        }
      }
      rowCells.push({ key, col: c, rowSpan, colSpan, cell })
    }
    rows.push({ rowIndex: r, cells: rowCells })
  }
  return rows
})

const safeImageSrc = computed<string | null>(() => {
  if (props.layer.kind !== 'image') {
    return null
  }
  return isUnsafeUrl(props.layer.assetRef) ? null : props.layer.assetRef
})
</script>

<template>
  <div
    class="vaulter-slides-layer"
    :data-shape-id="layer.shapeId"
    :data-kind="layer.kind"
    :data-layer-order="layer.layerOrder"
    :data-selected="selectedShapeId === layer.shapeId ? 'true' : 'false'"
    :style="layerStyle"
    @click.stop="emit('select-shape', layer.shapeId)"
  >
    <template v-if="layer.kind === 'text'">
      <span
        v-for="(run, rIdx) in layer.runs"
        :key="rIdx"
        class="vaulter-slides-run"
        :data-font-substituted="run.substituted ? 'true' : 'false'"
        :style="runStyle(run)"
      >{{ run.text }}</span>
    </template>

    <table v-else-if="layer.kind === 'table'" class="vaulter-slides-table">
      <tbody>
        <tr v-for="row in tableRows" :key="row.rowIndex">
          <td
            v-for="item in row.cells"
            :key="item.key"
            :rowspan="item.rowSpan > 1 ? item.rowSpan : undefined"
            :colspan="item.colSpan > 1 ? item.colSpan : undefined"
            :data-font-substituted="item.cell?.substituted ? 'true' : 'false'"
            :style="cellStyle(item.cell)"
          >
            {{ item.cell?.text ?? '' }}
          </td>
        </tr>
      </tbody>
    </table>

    <figure v-else-if="layer.kind === 'chart'" class="vaulter-slides-chart">
      <figcaption class="vaulter-slides-chart-title">
        {{ layer.title ?? layer.chartType }}
      </figcaption>
      <div class="vaulter-slides-chart-meta" :data-chart-type="layer.chartType">
        {{ layer.series.length }} series · {{ layer.categories.length }} categories
      </div>
    </figure>

    <div
      v-else-if="layer.kind === 'unsupported'"
      class="vaulter-slides-unsupported"
      data-raw-preserved="true"
    >
      Unsupported element preserved: {{ layer.partRef }}
    </div>

    <div v-else-if="layer.kind === 'image'" class="vaulter-slides-image">
      <img
        v-if="safeImageSrc"
        :src="safeImageSrc"
        :alt="layer.altText ?? layer.name ?? ''"
        class="vaulter-slides-image-el"
      >
      <span v-else>{{ layer.altText ?? layer.assetRef }}</span>
    </div>

    <div v-else-if="layer.kind === 'group'" class="vaulter-slides-group">
      <LayerNode
        v-for="child in layer.children"
        :key="child.shapeId"
        :layer="child"
        :selected-shape-id="selectedShapeId"
        @select-shape="(id) => emit('select-shape', id)"
      />
    </div>
  </div>
</template>
