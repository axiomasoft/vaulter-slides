export { default as SlidesViewer } from './Viewer.vue'

export const SLIDES_VIEWER_KEY = 'vaulter/slides'
export const SLIDES_EXTENSIONS = ['pptx'] as const
export const SLIDES_MIME_TYPES = [
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
] as const
