import { validateUuid } from '../utils/validation'
import { ACTIVE_WORKSPACE } from './workspace'
import { UploadSource, buildUploadForm, postUploadForm } from './upload'

const API_BASE = `/api/w/${ACTIVE_WORKSPACE}/items`

export interface UploadPdfResult {
  success: boolean
  url: string
}

/**
 * Upload a PDF (a file, or a data URL of one) to storage and return the public URL.
 */
export async function uploadPdf(
  pdf: UploadSource,
  sceneId: string,
  itemId: string,
  filename: string = 'document.pdf'
): Promise<string> {
  validateUuid(sceneId, 'scene ID')
  validateUuid(itemId, 'item ID')
  const formData = await buildUploadForm('file', pdf, filename, { sceneId, itemId, filename })
  const result = await postUploadForm<UploadPdfResult>(`${API_BASE}/upload-pdf`, formData, 'PDF')
  return result.url
}

/**
 * Upload a PDF thumbnail (PNG data URL) to storage and return the public URL.
 */
export async function uploadPdfThumbnail(
  dataUrl: string,
  sceneId: string,
  itemId: string,
): Promise<string> {
  validateUuid(sceneId, 'scene ID')
  validateUuid(itemId, 'item ID')
  const formData = await buildUploadForm('file', dataUrl, 'thumbnail.png', { sceneId, itemId })
  const result = await postUploadForm<UploadPdfResult>(`${API_BASE}/upload-pdf-thumbnail`, formData, 'PDF thumbnail')
  return result.url
}
