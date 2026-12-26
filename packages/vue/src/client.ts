import type {
  AudienceDeckProjection,
  Deck,
  PresentationRole,
  PresenterDeckProjection,
  Slide,
  SlideOperation,
} from '@vaulter/slides-runtime'

export interface SlidesMarker {
  readonly generation: number
  readonly position: number
  readonly sha256: string
}

export interface CreatedPresentation {
  readonly node: {
    readonly id: string
    readonly name: string
    readonly parent_id: string | null
    readonly document_type: string
  }
  readonly document_id: string
  readonly marker: SlidesMarker
  readonly etag: string
  readonly deck: PresenterDeckProjection
}

export interface OpenedPresentation<R extends PresentationRole = PresentationRole> {
  readonly node_id: string
  readonly document_id: string
  readonly role: R
  readonly marker: SlidesMarker
  readonly etag: string
  readonly deck: R extends 'audience' ? AudienceDeckProjection : PresenterDeckProjection
  readonly commands: readonly string[]
}

export interface OutlineSlideItem {
  readonly slide_id: string
  readonly index?: number
  readonly audience_index?: number
  readonly hidden?: boolean
  readonly layout: string | null
  readonly title: string
  readonly text_excerpt: string
  readonly shape_count: number
  readonly notes?: string
}

export interface PresentationOutline {
  readonly node_id: string
  readonly document_id: string
  readonly role: PresentationRole
  readonly marker: SlidesMarker
  readonly etag: string
  readonly slide_count: number
  readonly hidden_slide_count?: number
  readonly notes_index_text?: string
  readonly slides: readonly OutlineSlideItem[]
}

export interface CommitCommandRequest {
  readonly command_id: string
  readonly expected_generation?: number | null
  readonly operation: SlideOperation
}

export interface CommandReceipt {
  readonly state: 'running' | 'committed' | 'rejected' | 'expired'
  readonly command_id: string
  readonly receipt_id: string | null
  readonly marker?: SlidesMarker
  readonly etag?: string
  readonly inverse?: SlideOperation
  readonly deck?: PresenterDeckProjection
  readonly error_code?: string
}

export type ExportKind = 'export_pptx' | 'export_static_copy'

export interface CreateExportRequest {
  readonly kind: ExportKind
  readonly request_key: string
  readonly role?: PresentationRole
  readonly options?: Readonly<Record<string, unknown>>
}

export interface ExportJob {
  readonly id: string
  readonly kind: ExportKind | 'import_pptx' | 'export_pdf'
  readonly state: 'queued' | 'running' | 'succeeded' | 'failed'
  readonly request_key: string
  readonly output_blob_id: string | null
  readonly diagnostics: Readonly<Record<string, unknown>>
}

export interface CreatePresentationRequest {
  readonly name: string
  readonly parent_id?: string | null
  readonly template_node_id?: string | null
  readonly deck?: Partial<Deck>
  readonly slides?: readonly Slide[]
}

export interface ProblemDetails {
  readonly type?: string
  readonly title?: string
  readonly status?: number
  readonly code?: string
  readonly detail?: string
  readonly retryable?: boolean
  readonly request_id?: string
  readonly meta?: Readonly<Record<string, unknown>>
}

export class SlidesApiError extends Error {
  readonly status: number
  readonly code: string
  readonly detail: string
  readonly retryable: boolean
  readonly requestId: string | null
  readonly meta: Readonly<Record<string, unknown>>

  constructor(status: number, problem: ProblemDetails = {}) {
    const code = problem.code ?? 'request_failed'
    const detail = typeof problem.detail === 'string' && problem.detail.length > 0 ? problem.detail : code
    super(detail)
    this.name = 'SlidesApiError'
    this.status = status
    this.code = code
    this.detail = detail
    this.retryable = Boolean(problem.retryable)
    this.requestId = typeof problem.request_id === 'string' ? problem.request_id : null
    this.meta = problem.meta ?? {}
  }
}

export interface SlidesClientOptions {
  readonly baseUrl?: string
  readonly fetch?: typeof fetch
  readonly headers?: () => HeadersInit
}

export interface SlidesClient {
  create(driveId: string, body: CreatePresentationRequest, idempotencyKey?: string): Promise<CreatedPresentation>
  open<R extends PresentationRole = 'presenter'>(nodeId: string, role?: R): Promise<OpenedPresentation<R>>
  outline(nodeId: string, role?: PresentationRole): Promise<PresentationOutline>
  commit(nodeId: string, command: CommitCommandRequest, etag: string): Promise<CommandReceipt>
  commandStatus(nodeId: string, commandId: string): Promise<CommandReceipt>
  createExport(nodeId: string, request: CreateExportRequest): Promise<ExportJob>
  exportStatus(nodeId: string, jobId: string): Promise<ExportJob>
  exportDownloadUrl(nodeId: string, jobId: string): string
  downloadExport(nodeId: string, jobId: string): Promise<Blob>
}

function readXsrfToken(): string | undefined {
  if (typeof document === 'undefined' || typeof document.cookie !== 'string') {
    return undefined
  }
  const cookie = document.cookie
    .split('; ')
    .find((entry) => entry.startsWith('XSRF-TOKEN='))
  if (!cookie) {
    return undefined
  }
  try {
    return decodeURIComponent(cookie.slice('XSRF-TOKEN='.length))
  } catch {
    return undefined
  }
}

export function createSlidesClient(options: SlidesClientOptions = {}): SlidesClient {
  const baseUrl = (options.baseUrl ?? '/api/vaulter-slides/v1').replace(/\/+$/, '')
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis)

  const requestJson = async <T>(
    path: string,
    init: {
      method?: 'GET' | 'POST'
      body?: unknown
      etag?: string
      idempotencyKey?: string
    } = {},
  ): Promise<T> => {
    const method = init.method ?? (init.body !== undefined ? 'POST' : 'GET')
    const headers = new Headers(options.headers?.())
    headers.set('Accept', 'application/json')

    if (init.etag) {
      headers.set('If-Match', init.etag)
      headers.set('X-Vaulter-If-Match', init.etag)
    }
    if (init.idempotencyKey) {
      headers.set('Idempotency-Key', init.idempotencyKey)
    }
    if (init.body !== undefined) {
      headers.set('Content-Type', 'application/json')
      const xsrf = readXsrfToken()
      if (xsrf && !headers.has('X-XSRF-TOKEN')) {
        headers.set('X-XSRF-TOKEN', xsrf)
      }
    }

    const response = await fetchImpl(`${baseUrl}${path}`, {
      method,
      credentials: 'same-origin',
      headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    })

    const rawText = await response.text()
    let parsed: { data?: T } & ProblemDetails = {}
    if (rawText.length > 0) {
      try {
        parsed = JSON.parse(rawText) as { data?: T } & ProblemDetails
      } catch {
        throw new SlidesApiError(response.status, {
          code: 'invalid_response',
          detail: 'Server returned non-JSON response.',
        })
      }
    }

    if (!response.ok || parsed.data === undefined) {
      throw new SlidesApiError(response.status, parsed)
    }

    return parsed.data
  }

  const exportDownloadUrl = (nodeId: string, jobId: string): string =>
    `${baseUrl}/presentations/${encodeURIComponent(nodeId)}/exports/${encodeURIComponent(jobId)}/download`

  return {
    create: (driveId, body, idempotencyKey) =>
      requestJson<CreatedPresentation>(`/drives/${encodeURIComponent(driveId)}/presentations`, {
        method: 'POST',
        body,
        idempotencyKey,
      }),

    open: <R extends PresentationRole = 'presenter'>(nodeId: string, role?: R) => {
      const resolvedRole = role ?? ('presenter' as R)
      return requestJson<OpenedPresentation<R>>(
        `/presentations/${encodeURIComponent(nodeId)}?role=${encodeURIComponent(resolvedRole)}`,
      )
    },

    outline: (nodeId, role = 'presenter') =>
      requestJson<PresentationOutline>(
        `/presentations/${encodeURIComponent(nodeId)}/outline?role=${encodeURIComponent(role)}`,
      ),

    commit: (nodeId, command, etag) =>
      requestJson<CommandReceipt>(`/presentations/${encodeURIComponent(nodeId)}/commands`, {
        method: 'POST',
        body: command,
        etag,
        idempotencyKey: command.command_id,
      }),

    commandStatus: (nodeId, commandId) =>
      requestJson<CommandReceipt>(
        `/presentations/${encodeURIComponent(nodeId)}/commands/${encodeURIComponent(commandId)}`,
      ),

    createExport: (nodeId, request) =>
      requestJson<ExportJob>(`/presentations/${encodeURIComponent(nodeId)}/exports`, {
        method: 'POST',
        body: request,
        idempotencyKey: request.request_key,
      }),

    exportStatus: (nodeId, jobId) =>
      requestJson<ExportJob>(
        `/presentations/${encodeURIComponent(nodeId)}/exports/${encodeURIComponent(jobId)}`,
      ),

    exportDownloadUrl,

    downloadExport: async (nodeId, jobId) => {
      const headers = new Headers(options.headers?.())
      const response = await fetchImpl(exportDownloadUrl(nodeId, jobId), {
        method: 'GET',
        credentials: 'same-origin',
        headers,
      })
      if (!response.ok) {
        let problem: ProblemDetails = { code: 'download_failed', detail: 'Export download failed.' }
        try {
          problem = (await response.json()) as ProblemDetails
        } catch {
          // ignore parse failure on binary/non-json error body
        }
        throw new SlidesApiError(response.status, problem)
      }
      return response.blob()
    },
  }
}
