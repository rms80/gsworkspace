import { validateUuid } from '../utils/validation'
import { ACTIVE_WORKSPACE } from './workspace'
import { UploadSource, buildUploadForm, postUploadForm } from './upload'

const API_BASE = `/api/w/${ACTIVE_WORKSPACE}/items`

export interface UploadTextFileResult {
  success: boolean
  url: string
}

/**
 * Upload a text file (a file, or a data URL of one) to storage and return the public URL.
 */
export async function uploadTextFile(
  textFile: UploadSource,
  sceneId: string,
  itemId: string,
  filename: string = 'document.txt',
  fileFormat: string = 'txt'
): Promise<string> {
  validateUuid(sceneId, 'scene ID')
  validateUuid(itemId, 'item ID')
  const formData = await buildUploadForm('file', textFile, filename, { sceneId, itemId, filename, fileFormat })
  const result = await postUploadForm<UploadTextFileResult>(`${API_BASE}/upload-textfile`, formData, 'text file')
  return result.url
}
