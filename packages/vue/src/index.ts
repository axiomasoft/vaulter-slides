export { default as SlidesViewer } from './Viewer.vue'
export {
  SlidesApiError,
  createSlidesClient,
  type CommandReceipt,
  type CommitCommandRequest,
  type CreateExportRequest,
  type CreatePresentationRequest,
  type CreatedPresentation,
  type ExportJob,
  type ExportKind,
  type OpenedPresentation,
  type OutlineSlideItem,
  type PresentationOutline,
  type ProblemDetails,
  type SlidesClient,
  type SlidesClientOptions,
  type SlidesMarker,
} from './client.js'

export const SLIDES_VIEWER_KEY = 'vaulter/slides'
export const SLIDES_EXTENSIONS = ['pptx', 'ppt'] as const
export const SLIDES_MIME_TYPES = [
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.ms-powerpoint',
] as const
