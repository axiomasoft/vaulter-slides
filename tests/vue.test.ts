import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import type { Deck, SlideOperation } from '../packages/runtime/src/index.js'
import { SlidesApiError, SlidesViewer, createSlidesClient } from '../packages/vue/src/index.js'

function createSampleDeck(): Deck {
  return {
    deckId: 'deck-vue-1',
    revision: 'rev-1',
    title: 'Vue Viewer Deck',
    sourceFormat: 'pptx',
    slideWidth: 1280,
    slideHeight: 720,
    slides: [
      {
        slideId: 'slide-1',
        hidden: false,
        notes: 'SECRET_PRESENTER_NOTE',
        layout: 'title',
        background: { kind: 'gradient', value: 'linear-gradient(135deg, #ffffff, #e2e8f0)' },
        shapes: [
          {
            kind: 'text',
            shapeId: 'shape-title',
            layerOrder: 10,
            geometry: { x: 40, y: 60, width: 600, height: 80, rotation: 12 },
            runs: [
              {
                text: 'Bold Title',
                font: { family: 'MissingCorpFont', sizePt: 32, bold: true, italic: true, color: '#1e40af' },
              },
            ],
          },
          {
            kind: 'table',
            shapeId: 'shape-table',
            layerOrder: 20,
            geometry: { x: 40, y: 180, width: 400, height: 150 },
            rows: 2,
            cols: 2,
            cells: [
              { row: 0, col: 0, colSpan: 2, text: 'Merged Header', font: { family: 'MissingCorpFont', sizePt: 14, bold: true } },
              { row: 1, col: 0, text: 'A' },
              { row: 1, col: 1, text: 'B' },
            ],
          },
          {
            kind: 'group',
            shapeId: 'shape-grp',
            layerOrder: 30,
            geometry: { x: 500, y: 180, width: 300, height: 150 },
            children: [
              {
                kind: 'text',
                shapeId: 'shape-nested-child',
                layerOrder: 1,
                geometry: { x: 10, y: 10, width: 200, height: 40 },
                runs: [{ text: 'Inside Group', font: { family: 'Inter', sizePt: 16 } }],
              },
            ],
          },
        ],
      },
      {
        slideId: 'slide-hidden',
        hidden: true,
        notes: 'HIDDEN_ONLY_NOTE',
        background: { kind: 'solid', value: '#f1f5f9' },
        shapes: [],
      },
      {
        slideId: 'slide-2',
        hidden: false,
        notes: 'Slide two notes',
        background: { kind: 'solid', value: '#ffffff' },
        shapes: [
          {
            kind: 'text',
            shapeId: 'shape-s2',
            layerOrder: 1,
            geometry: { x: 50, y: 50, width: 300, height: 50 },
            runs: [{ text: 'Second Slide', font: { family: 'Inter', sizePt: 24 } }],
          },
        ],
      },
    ],
  }
}

describe('SlidesViewer.vue', () => {
  it('renders absolute/rotated layers, rich text runs, O(1) rowspan/colspan tables, recursive groups, and strips presenter data for audience', () => {
    const wrapper = mount(SlidesViewer, {
      props: {
        deck: createSampleDeck(),
        role: 'audience',
        availableFonts: ['Inter'],
        fontFallbacks: { MissingCorpFont: 'Liberation Sans' },
      },
    })

    // Audience hides hidden slide and speaker notes
    expect(wrapper.text()).not.toContain('SECRET_PRESENTER_NOTE')
    expect(wrapper.text()).not.toContain('HIDDEN_ONLY_NOTE')
    expect(wrapper.find('[data-testid="presenter-notes"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="slide-counter"]').text()).toContain('Slide 1 / 2')

    // Absolute positioning and rotation applied
    const titleLayer = wrapper.find('[data-shape-id="shape-title"]')
    expect(titleLayer.attributes('style')).toContain('position: absolute')
    expect(titleLayer.attributes('style')).toContain('rotate(12deg)')

    // Rich text run styles and font fallback applied
    const run = titleLayer.find('.vaulter-slides-run')
    expect(run.attributes('data-font-substituted')).toBe('true')
    expect(run.attributes('style')).toContain('Liberation Sans')
    expect(run.attributes('style')).toContain('font-weight: 700')
    expect(run.attributes('style')).toContain('font-style: italic')

    // Table colspan merges row 0 into 1 cell and resolves fallback font
    const rows = wrapper.findAll('.vaulter-slides-table tr')
    expect(rows).toHaveLength(2)
    expect(rows[0].findAll('td')).toHaveLength(1)
    expect(rows[0].find('td').attributes('colspan')).toBe('2')
    expect(rows[0].find('td').attributes('style')).toContain('Liberation Sans')
    expect(rows[1].findAll('td')).toHaveLength(2)

    // Nested group child rendered recursively
    const nestedChild = wrapper.find('[data-shape-id="shape-nested-child"]')
    expect(nestedChild.exists()).toBe(true)
    expect(nestedChild.text()).toContain('Inside Group')

    wrapper.unmount()
  })

  it('supports presenter controls, speaker notes editing, reactive initialSlideId, keyboard navigation, and fullscreen toggle', async () => {
    const wrapper = mount(SlidesViewer, {
      props: {
        deck: createSampleDeck(),
        role: 'presenter',
        initialSlideId: 'slide-1',
      },
    })

    // Presenter sees all 3 slides and notes editor
    expect(wrapper.find('[data-testid="slide-counter"]').text()).toContain('Slide 1 / 3')
    const notesEditor = wrapper.find('[data-testid="presenter-notes-editor"]')
    expect(notesEditor.exists()).toBe(true)
    await notesEditor.setValue('Updated speaker note')
    await notesEditor.trigger('blur')

    // Add slide & toggle hidden emit typed SlideOperations
    await wrapper.find('[data-testid="btn-add-slide"]').trigger('click')
    await wrapper.find('[data-testid="btn-toggle-hidden"]').trigger('click')

    const emittedOps = (wrapper.emitted('operation') ?? []).map((args) => args[0] as SlideOperation)
    expect(emittedOps.some((op) => op.type === 'set_slide_notes' && op.notes === 'Updated speaker note')).toBe(true)
    expect(emittedOps.some((op) => op.type === 'add_slide')).toBe(true)
    expect(emittedOps.some((op) => op.type === 'set_slide_hidden' && op.hidden === true)).toBe(true)

    // Reactive initialSlideId prop update switches active slide
    await wrapper.setProps({ initialSlideId: 'slide-2' })
    expect(wrapper.find('.vaulter-slides-stage').attributes('data-slide-id')).toBe('slide-2')

    // Fullscreen toggle
    await wrapper.find('[data-testid="btn-fullscreen"]').trigger('click')
    expect(wrapper.find('.vaulter-slides-viewer').attributes('data-fullscreen')).toBe('true')

    // Keyboard navigation
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.vaulter-slides-stage').attributes('data-slide-id')).toBe('slide-hidden')

    wrapper.unmount()
  })
})

describe('createSlidesClient', () => {
  it('sends If-Match, X-Vaulter-If-Match, Idempotency-Key, X-XSRF-TOKEN and parses RFC 9457 SlidesApiError', async () => {
    document.cookie = 'XSRF-TOKEN=encoded%2Btoken'
    const calls: Array<{ url: string; init: RequestInit }> = []
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init: init ?? {} })
      if (String(input).endsWith('/commands')) {
        return new Response(
          JSON.stringify({
            type: 'https://vaulter.axiomasoft.dev/problems/slides/precondition_failed',
            title: 'Precondition Failed',
            status: 412,
            code: 'precondition_failed',
            detail: 'ETag mismatch',
            retryable: true,
            request_id: 'req-123',
            meta: { actual_position: 4 },
          }),
          { status: 412, headers: { 'Content-Type': 'application/problem+json' } },
        )
      }
      return new Response(
        JSON.stringify({
          data: {
            node_id: 'node-1',
            document_id: 'doc-1',
            role: 'audience',
            marker: { generation: 0, position: 1, sha256: 'abc' },
            etag: '"node-1.0.1"',
            deck: { role: 'audience', deckId: 'd1', revision: 'rev-1', title: 'T', slideWidth: 1280, slideHeight: 720, slides: [] },
            commands: [],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })

    const client = createSlidesClient({
      baseUrl: '/api/vaulter-slides/v1',
      fetch: mockFetch as unknown as typeof fetch,
    })

    const opened = await client.open('node-1', 'audience')
    expect(opened.role).toBe('audience')
    expect(calls[0].url).toBe('/api/vaulter-slides/v1/presentations/node-1?role=audience')

    let caught: unknown
    try {
      await client.commit(
        'node-1',
        {
          command_id: 'cmd-1',
          operation: { type: 'set_slide_notes', slideId: 's1', notes: 'hi' },
        },
        '"node-1.0.1"',
      )
    } catch (err) {
      caught = err
    }

    expect(caught).toBeInstanceOf(SlidesApiError)
    const apiErr = caught as SlidesApiError
    expect(apiErr.status).toBe(412)
    expect(apiErr.code).toBe('precondition_failed')
    expect(apiErr.detail).toBe('ETag mismatch')
    expect(apiErr.retryable).toBe(true)
    expect(apiErr.requestId).toBe('req-123')

    const commitHeaders = new Headers(calls[1].init.headers)
    expect(commitHeaders.get('If-Match')).toBe('"node-1.0.1"')
    expect(commitHeaders.get('X-Vaulter-If-Match')).toBe('"node-1.0.1"')
    expect(commitHeaders.get('Idempotency-Key')).toBe('cmd-1')
    expect(commitHeaders.get('X-XSRF-TOKEN')).toBe('encoded+token')
  })
})
