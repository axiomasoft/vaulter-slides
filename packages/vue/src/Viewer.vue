<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  buildRenderTree,
  exportStaticCopy,
  projectDeckForRole,
  resolveActiveSlideId,
  type AudienceDeckProjection,
  type Deck,
  type PresentationRole,
  type RenderLayerNode,
  type StaticDeckCopy,
} from '../../runtime/src/index.ts'

const props = withDefaults(
  defineProps<{
    deck: Deck
    role?: PresentationRole
    availableFonts?: readonly string[]
    fontFallbacks?: Readonly<Record<string, string>>
    initialSlideId?: string | null
    disabled?: boolean
  }>(),
  {
    role: 'audience',
    initialSlideId: null,
    disabled: false,
  },
)

const emit = defineEmits<{
  'select-slide': [slideId: string]
  'select-shape': [payload: { slideId: string; shapeId: string | null }]
  'present-second-screen': [projection: AudienceDeckProjection]
  'export-static-copy': [copy: StaticDeckCopy]
  'download-original': [deckId: string]
}>()

const preferredSlideId = ref<string | null>(props.initialSlideId)
const selectedShapeId = ref<string | null>(null)

const renderTree = computed(() =>
  buildRenderTree(props.deck, {
    role: props.role,
    availableFonts: props.availableFonts,
    fontFallbacks: props.fontFallbacks,
  }),
)

const activeSlideId = computed(() =>
  resolveActiveSlideId(renderTree.value.slides, preferredSlideId.value),
)

const activeSlideIndex = computed(() => {
  if (activeSlideId.value === null) {
    return -1
  }
  return renderTree.value.slides.findIndex((slide) => slide.slideId === activeSlideId.value)
})

const activeSlide = computed(() =>
  activeSlideIndex.value >= 0 ? renderTree.value.slides[activeSlideIndex.value] : null,
)

function selectSlide(slideId: string): void {
  preferredSlideId.value = slideId
  selectedShapeId.value = null
  emit('select-slide', slideId)
}

function goRelative(delta: number): void {
  const slides = renderTree.value.slides
  if (slides.length === 0 || activeSlideIndex.value === -1) {
    return
  }
  const nextIndex = Math.min(slides.length - 1, Math.max(0, activeSlideIndex.value + delta))
  selectSlide(slides[nextIndex].slideId)
}

function selectShape(shapeId: string): void {
  if (activeSlide.value === null) {
    return
  }
  selectedShapeId.value = shapeId
  emit('select-shape', { slideId: activeSlide.value.slideId, shapeId })
}

function openAudienceScreen(): void {
  // Always strip speaker notes and hidden slides before crossing any host/IPC boundary.
  const audienceProjection = projectDeckForRole(props.deck, 'audience')
  emit('present-second-screen', audienceProjection)
}

function triggerStaticExport(): void {
  const copy = exportStaticCopy(props.deck, {
    role: props.role,
    availableFonts: props.availableFonts,
    fontFallbacks: props.fontFallbacks,
  })
  emit('export-static-copy', copy)
}

function triggerDownloadOriginal(): void {
  emit('download-original', props.deck.deckId)
}

function layerStyle(layer: RenderLayerNode): Record<string, string> {
  return {
    left: `${layer.geometry.x}px`,
    top: `${layer.geometry.y}px`,
    width: `${layer.geometry.width}px`,
    height: `${layer.geometry.height}px`,
    zIndex: String(layer.layerOrder),
  }
}
</script>

<template>
  <section
    class="vaulter-slides-viewer"
    :data-deck-id="deck.deckId"
    :data-revision="deck.revision"
    :data-role="role"
  >
    <div v-if="disabled" class="vaulter-slides-disabled" role="status">
      <p>Slides viewer is disabled. Original file remains available for download.</p>
      <button type="button" @click="triggerDownloadOriginal">
        Download original
      </button>
    </div>

    <template v-else>
      <header class="vaulter-slides-toolbar">
        <button
          type="button"
          :disabled="activeSlideIndex <= 0"
          @click="goRelative(-1)"
        >
          Previous
        </button>
        <span data-testid="slide-counter">
          Slide {{ activeSlideIndex >= 0 ? activeSlideIndex + 1 : 0 }} / {{ renderTree.slides.length }}
        </span>
        <button
          type="button"
          :disabled="activeSlideIndex < 0 || activeSlideIndex >= renderTree.slides.length - 1"
          @click="goRelative(1)"
        >
          Next
        </button>

        <button
          v-if="role === 'presenter'"
          type="button"
          @click="openAudienceScreen"
        >
          Present audience view
        </button>
        <button type="button" @click="triggerStaticExport">
          Export static copy
        </button>
        <button type="button" @click="triggerDownloadOriginal">
          Download original
        </button>
      </header>

      <aside
        v-if="activeSlide && activeSlide.warnings.length > 0"
        class="vaulter-slides-warnings"
        role="alert"
      >
        <ul>
          <li
            v-for="(warning, idx) in activeSlide.warnings"
            :key="`${warning.code}-${warning.shapeId ?? idx}`"
            :data-warning-code="warning.code"
          >
            {{ warning.message }}
          </li>
        </ul>
      </aside>

      <div class="vaulter-slides-workspace">
        <nav class="vaulter-slides-nav" aria-label="Slides">
          <button
            v-for="slide in renderTree.slides"
            :key="slide.slideId"
            type="button"
            :data-slide-id="slide.slideId"
            :data-hidden="role === 'presenter' && slide.hidden ? 'true' : 'false'"
            :aria-current="slide.slideId === activeSlideId ? 'true' : undefined"
            @click="selectSlide(slide.slideId)"
          >
            <span>{{ slide.displayIndex + 1 }}</span>
            <span v-if="role === 'presenter' && slide.hidden">(hidden)</span>
          </button>
        </nav>

        <div
          v-if="activeSlide"
          class="vaulter-slides-stage"
          :data-slide-id="activeSlide.slideId"
          :data-role="role"
        >
          <div
            v-for="layer in activeSlide.layers"
            :key="layer.shapeId"
            class="vaulter-slides-layer"
            :data-shape-id="layer.shapeId"
            :data-kind="layer.kind"
            :data-layer-order="layer.layerOrder"
            :data-selected="selectedShapeId === layer.shapeId ? 'true' : 'false'"
            :style="layerStyle(layer)"
            @click="selectShape(layer.shapeId)"
          >
            <template v-if="layer.kind === 'text'">
              <span
                v-for="(run, rIdx) in layer.runs"
                :key="rIdx"
                :data-font-substituted="run.substituted ? 'true' : 'false'"
                :style="{ fontFamily: run.resolvedFontFamily, fontSize: `${run.requestedFont.sizePt}pt` }"
              >
                {{ run.text }}
              </span>
            </template>

            <table v-else-if="layer.kind === 'table'" class="vaulter-slides-table">
              <tbody>
                <tr v-for="r in layer.rows" :key="r">
                  <td v-for="c in layer.cols" :key="c">
                    {{
                      layer.cells.find((cell) => cell.row === r - 1 && cell.col === c - 1)?.text ?? ''
                    }}
                  </td>
                </tr>
              </tbody>
            </table>

            <figure v-else-if="layer.kind === 'chart'" class="vaulter-slides-chart">
              <figcaption>{{ layer.title ?? layer.chartType }}</figcaption>
              <span :data-chart-type="layer.chartType">
                {{ layer.series.length }} series
              </span>
            </figure>

            <div
              v-else-if="layer.kind === 'unsupported'"
              class="vaulter-slides-unsupported"
              data-raw-preserved="true"
            >
              Unsupported element preserved: {{ layer.partRef }}
            </div>

            <div v-else-if="layer.kind === 'image'" class="vaulter-slides-image">
              {{ layer.altText ?? layer.assetRef }}
            </div>

            <div v-else-if="layer.kind === 'group'" class="vaulter-slides-group">
              Group ({{ layer.children.length }} items)
            </div>
          </div>
        </div>
      </div>

      <footer
        v-if="role === 'presenter' && activeSlide"
        class="vaulter-slides-notes"
        data-testid="presenter-notes"
      >
        <h3>Speaker notes</h3>
        <p>{{ activeSlide.notes }}</p>
      </footer>
    </template>
  </section>
</template>
