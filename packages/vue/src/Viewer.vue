<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  buildRenderTree,
  exportStaticCopy,
  isUnsafeUrl,
  projectDeckForRole,
  resolveActiveSlideId,
  type AudienceDeckProjection,
  type Deck,
  type PresentationRole,
  type Slide,
  type SlideOperation,
  type StaticDeckCopy,
} from '@vaulter/slides-runtime'
import LayerNode from './LayerNode.vue'
import './style.css'

const props = withDefaults(
  defineProps<{
    deck: Deck
    role?: PresentationRole
    availableFonts?: readonly string[]
    fontFallbacks?: Readonly<Record<string, string>>
    initialSlideId?: string | null
    disabled?: boolean
    editable?: boolean
  }>(),
  {
    role: 'audience',
    initialSlideId: null,
    disabled: false,
    editable: true,
  },
)

const emit = defineEmits<{
  'select-slide': [slideId: string]
  'select-shape': [payload: { slideId: string; shapeId: string | null }]
  'present-second-screen': [projection: AudienceDeckProjection]
  'export-static-copy': [copy: StaticDeckCopy]
  'download-original': [deckId: string]
  operation: [operation: SlideOperation]
}>()

const rootRef = ref<HTMLElement | null>(null)
const preferredSlideId = ref<string | null>(props.initialSlideId)
const selectedShapeId = ref<string | null>(null)
const isFullscreen = ref(false)
const notesDraft = ref('')

watch(
  () => props.initialSlideId,
  (nextId) => {
    preferredSlideId.value = nextId ?? null
    selectedShapeId.value = null
  },
)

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

watch(
  activeSlide,
  (slide) => {
    notesDraft.value = props.role === 'presenter' ? (slide?.notes ?? '') : ''
  },
  { immediate: true },
)

const SAFE_BG_COLOR_RE = /^(?:#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|(?:rgb|rgba|hsl|hsla)\(\s*[\d.%,\s/]+\)|[a-zA-Z]{3,24})$/
const SAFE_GRADIENT_RE = /^(?:linear|radial|conic)-gradient\([a-zA-Z0-9#%,.\s()-]+\)$/

const stageStyle = computed<Record<string, string>>(() => {
  const style: Record<string, string> = {
    position: 'relative',
    width: `${renderTree.value.slideWidth}px`,
    height: `${renderTree.value.slideHeight}px`,
  }
  const bg = activeSlide.value?.background
  if (!bg || bg.kind === 'none' || !bg.value) {
    return style
  }
  if (bg.kind === 'solid' && SAFE_BG_COLOR_RE.test(bg.value.trim())) {
    style.backgroundColor = bg.value.trim()
  } else if (bg.kind === 'gradient' && SAFE_GRADIENT_RE.test(bg.value.trim())) {
    style.backgroundImage = bg.value.trim()
  } else if (bg.kind === 'image' && !isUnsafeUrl(bg.value)) {
    style.backgroundImage = `url("${bg.value.replace(/"/g, '%22')}")`
    style.backgroundSize = 'cover'
    style.backgroundPosition = 'center'
  }
  return style
})

const canEditPresenter = computed(() => props.role === 'presenter' && props.editable && !props.disabled)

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
  // Always strip speaker notes, hidden slides, animations, and unsupportedParts before crossing IPC.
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

function toggleFullscreen(): void {
  isFullscreen.value = !isFullscreen.value
  if (typeof document !== 'undefined') {
    if (isFullscreen.value && rootRef.value && typeof rootRef.value.requestFullscreen === 'function') {
      void rootRef.value.requestFullscreen().catch(() => {})
    } else if (!isFullscreen.value && document.fullscreenElement && typeof document.exitFullscreen === 'function') {
      void document.exitFullscreen().catch(() => {})
    }
  }
}

function handleAddSlide(): void {
  const nextId = `slide-${Date.now()}-${props.deck.slides.length + 1}`
  const newSlide: Slide = {
    slideId: nextId,
    hidden: false,
    notes: '',
    layout: 'content',
    background: { kind: 'solid', value: '#ffffff' },
    shapes: [],
  }
  emit('operation', {
    type: 'add_slide',
    slide: newSlide,
    insertIndex: activeSlideIndex.value >= 0 ? activeSlideIndex.value + 1 : props.deck.slides.length,
  })
}

function handleDuplicateSlide(): void {
  if (!activeSlide.value) {
    return
  }
  emit('operation', {
    type: 'duplicate_slide',
    slideId: activeSlide.value.slideId,
    newSlideId: `${activeSlide.value.slideId}-copy-${Date.now()}`,
  })
}

function handleDeleteSlide(): void {
  if (!activeSlide.value) {
    return
  }
  emit('operation', {
    type: 'delete_slide',
    slideId: activeSlide.value.slideId,
  })
}

function handleMoveSlide(delta: -1 | 1): void {
  if (!activeSlide.value || activeSlideIndex.value < 0) {
    return
  }
  const targetIndex = activeSlideIndex.value + delta
  if (targetIndex < 0 || targetIndex >= renderTree.value.slides.length) {
    return
  }
  emit('operation', {
    type: 'reorder_slide',
    slideId: activeSlide.value.slideId,
    targetIndex,
  })
}

function handleToggleHidden(): void {
  if (!activeSlide.value) {
    return
  }
  emit('operation', {
    type: 'set_slide_hidden',
    slideId: activeSlide.value.slideId,
    hidden: !activeSlide.value.hidden,
  })
}

function handleCommitNotes(): void {
  if (!activeSlide.value || props.role !== 'presenter') {
    return
  }
  if (notesDraft.value === (activeSlide.value.notes ?? '')) {
    return
  }
  emit('operation', {
    type: 'set_slide_notes',
    slideId: activeSlide.value.slideId,
    notes: notesDraft.value,
  })
}

function onKeyDown(event: KeyboardEvent): void {
  if (props.disabled) {
    return
  }
  const target = event.target as HTMLElement | null
  if (target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.isContentEditable)) {
    return
  }
  switch (event.key) {
    case 'ArrowRight':
    case 'PageDown':
      event.preventDefault()
      goRelative(1)
      break
    case 'ArrowLeft':
    case 'PageUp':
      event.preventDefault()
      goRelative(-1)
      break
    case 'Home':
      if (renderTree.value.slides.length > 0) {
        event.preventDefault()
        selectSlide(renderTree.value.slides[0].slideId)
      }
      break
    case 'End':
      if (renderTree.value.slides.length > 0) {
        event.preventDefault()
        selectSlide(renderTree.value.slides[renderTree.value.slides.length - 1].slideId)
      }
      break
    case 'Escape':
      if (isFullscreen.value) {
        event.preventDefault()
        toggleFullscreen()
      }
      break
  }
}

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', onKeyDown)
  }
})

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', onKeyDown)
  }
})
</script>

<template>
  <section
    ref="rootRef"
    class="vaulter-slides-viewer"
    :class="{ 'vaulter-slides-viewer--fullscreen': isFullscreen }"
    :data-deck-id="deck.deckId"
    :data-revision="deck.revision"
    :data-role="role"
    :data-fullscreen="isFullscreen ? 'true' : 'false'"
    tabindex="0"
  >
    <div v-if="disabled" class="vaulter-slides-disabled" role="status">
      <p>Slides viewer is disabled. Original file remains available for download.</p>
      <button type="button" @click="triggerDownloadOriginal">
        Download original
      </button>
    </div>

    <template v-else>
      <header class="vaulter-slides-toolbar">
        <div class="vaulter-slides-toolbar-group">
          <button
            type="button"
            :disabled="activeSlideIndex <= 0"
            @click="goRelative(-1)"
          >
            Previous
          </button>
          <span class="vaulter-slides-counter" data-testid="slide-counter">
            Slide {{ activeSlideIndex >= 0 ? activeSlideIndex + 1 : 0 }} / {{ renderTree.slides.length }}
          </span>
          <button
            type="button"
            :disabled="activeSlideIndex < 0 || activeSlideIndex >= renderTree.slides.length - 1"
            @click="goRelative(1)"
          >
            Next
          </button>
        </div>

        <div v-if="canEditPresenter" class="vaulter-slides-toolbar-group" data-testid="presenter-edit-controls">
          <button type="button" data-testid="btn-add-slide" @click="handleAddSlide">
            Add slide
          </button>
          <button type="button" data-testid="btn-duplicate-slide" :disabled="!activeSlide" @click="handleDuplicateSlide">
            Duplicate
          </button>
          <button type="button" data-testid="btn-delete-slide" :disabled="!activeSlide" @click="handleDeleteSlide">
            Delete slide
          </button>
          <button
            type="button"
            data-testid="btn-move-up"
            :disabled="activeSlideIndex <= 0"
            @click="handleMoveSlide(-1)"
          >
            Move up
          </button>
          <button
            type="button"
            data-testid="btn-move-down"
            :disabled="activeSlideIndex < 0 || activeSlideIndex >= renderTree.slides.length - 1"
            @click="handleMoveSlide(1)"
          >
            Move down
          </button>
          <button type="button" data-testid="btn-toggle-hidden" :disabled="!activeSlide" @click="handleToggleHidden">
            {{ activeSlide?.hidden ? 'Unhide slide' : 'Hide slide' }}
          </button>
        </div>

        <div class="vaulter-slides-toolbar-group">
          <button type="button" data-testid="btn-fullscreen" @click="toggleFullscreen">
            {{ isFullscreen ? 'Exit fullscreen' : 'Fullscreen' }}
          </button>
          <button
            v-if="role === 'presenter'"
            type="button"
            data-testid="btn-present-audience"
            @click="openAudienceScreen"
          >
            Present audience view
          </button>
          <button type="button" data-testid="btn-export-static" @click="triggerStaticExport">
            Export static copy
          </button>
          <button type="button" data-testid="btn-download-original" @click="triggerDownloadOriginal">
            Download original
          </button>
        </div>
      </header>

      <aside
        v-if="activeSlide && activeSlide.warnings.length > 0"
        class="vaulter-slides-warnings"
        role="alert"
      >
        <ul>
          <li
            v-for="(warning, idx) in activeSlide.warnings"
            :key="`${warning.code}-${warning.slideId ?? 'deck'}-${warning.shapeId ?? 'slide'}-${idx}`"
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
            class="vaulter-slides-nav-item"
            :data-slide-id="slide.slideId"
            :data-hidden="role === 'presenter' && slide.hidden ? 'true' : 'false'"
            :aria-current="slide.slideId === activeSlideId ? 'true' : undefined"
            @click="selectSlide(slide.slideId)"
          >
            <span>{{ slide.displayIndex + 1 }}</span>
            <span v-if="role === 'presenter' && slide.hidden">(hidden)</span>
          </button>
        </nav>

        <div class="vaulter-slides-stage-viewport">
          <div
            v-if="activeSlide"
            class="vaulter-slides-stage"
            :data-slide-id="activeSlide.slideId"
            :data-role="role"
            :style="stageStyle"
          >
            <LayerNode
              v-for="layer in activeSlide.layers"
              :key="layer.shapeId"
              :layer="layer"
              :selected-shape-id="selectedShapeId"
              @select-shape="selectShape"
            />
          </div>
        </div>
      </div>

      <footer
        v-if="role === 'presenter' && activeSlide"
        class="vaulter-slides-notes"
        data-testid="presenter-notes"
      >
        <h3>Speaker notes</h3>
        <textarea
          v-if="canEditPresenter"
          v-model="notesDraft"
          class="vaulter-slides-notes-editor"
          data-testid="presenter-notes-editor"
          rows="3"
          aria-label="Speaker notes"
          @blur="handleCommitNotes"
        />
        <p v-else>{{ activeSlide.notes }}</p>
      </footer>
    </template>
  </section>
</template>
