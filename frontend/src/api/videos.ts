import { ACTIVE_WORKSPACE } from './workspace'
import type { RetimePoint, VideoTimer } from '../types'
import { postUploadForm, postUploadFormWithProgress, postWithProgress } from './upload'

const API_BASE = `/api/w/${ACTIVE_WORKSPACE}/items`

export interface UploadVideoResult {
  success: boolean
  url: string
  transcoded?: boolean
  /** Size of the stored file, which differs from the uploaded one's if it was transcoded */
  fileSize?: number
}

/**
 * Upload a video file to storage and return the result.
 * Uses multipart/form-data, streamed to disk on the server, so the file can be any size.
 * In offline mode, stores in IndexedDB and returns a blob URL.
 * The server stores videos as MP4: other formats, and MP4s over 50 MB, are transcoded.
 * @param onProgress - Called with how much of the file has been sent, from 0 to 1. At 1 the
 *   server still has to store (and maybe transcode) it before the upload finishes.
 * @param onProcessing - Called with how far along the server is with transcoding it, from 0 to 1
 */
export async function uploadVideo(
  file: File,
  sceneId: string,
  itemId: string,
  isOffline: boolean = false,
  isCrop: boolean = false,
  onProgress?: (fraction: number) => void,
  onProcessing?: (fraction: number) => void,
): Promise<UploadVideoResult> {
  if (isOffline) {
    // In offline mode, create a blob URL for local playback
    return { success: true, url: URL.createObjectURL(file) }
  }

  const formData = new FormData()
  formData.append('video', file)
  formData.append('sceneId', sceneId)
  formData.append('itemId', itemId)
  if (isCrop) formData.append('isCrop', 'true')

  const url = `${API_BASE}/upload-video`
  return onProgress
    ? postUploadFormWithProgress<UploadVideoResult>(url, formData, 'video', { onUpload: onProgress, onProcessing })
    : postUploadForm<UploadVideoResult>(url, formData, 'video')
}

/**
 * Process a video on the server (crop, speed change, audio removal, trim and/or timer) and save to storage.
 * After success, use getContentUrl(sceneId, videoId, 'video', 'mp4', true) to get the processed video URL.
 * @param extension - The original video file extension (e.g., 'mp4', 'mov', 'webm')
 */
export async function cropVideo(
  sceneId: string,
  videoId: string,
  cropRect?: { x: number; y: number; width: number; height: number },
  speed?: number,
  removeAudio?: boolean,
  trim?: { start: number; end: number },
  extension?: string,
  timer?: VideoTimer,
  /** Called with how far along the server is with rendering it, from 0 to 1 */
  onProgress?: (fraction: number) => void,
  /** Aborting it cancels the processing on the server (with onProgress only) */
  signal?: AbortSignal,
  /** An adaptive retime, in place of the other edits */
  retime?: RetimePoint[]
): Promise<{ fileSize: number }> {
  const requestBody = { sceneId, videoId, cropRect, speed, removeAudio, trim, extension, timer, retime }
  if (onProgress) {
    try {
      return await postWithProgress<{ fileSize: number }>(
        `${API_BASE}/crop-video`, requestBody, 'Failed to process video', { onProcessing: onProgress, signal }
      )
    } catch (err) {
      if (signal?.aborted) throw err
      console.error('cropVideo failed:', { error: err, request: { sceneId, videoId, cropRect, speed, removeAudio, trim, timer } })
      throw err
    }
  }
  const response = await fetch(`${API_BASE}/crop-video`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(requestBody),
  })
  if (!response.ok) {
    let errorDetail = response.statusText
    try {
      const errorJson = await response.json()
      errorDetail = errorJson.error || errorDetail
    } catch { /* ignore parse error */ }
    console.error('cropVideo failed:', {
      status: response.status,
      error: errorDetail,
      request: { sceneId, videoId, cropRect, speed, removeAudio, trim, timer },
    })
    throw new Error(`Failed to process video: ${errorDetail}`)
  }
  return response.json()
}

/**
 * Get video dimensions and file size from a file
 */
export function getVideoDimensions(file: File): Promise<{ width: number; height: number; fileSize: number }> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video')
    video.preload = 'metadata'

    video.onloadedmetadata = () => {
      URL.revokeObjectURL(video.src)
      resolve({
        width: video.videoWidth,
        height: video.videoHeight,
        fileSize: file.size,
      })
    }

    video.onerror = () => {
      URL.revokeObjectURL(video.src)
      reject(new Error('Failed to load video metadata'))
    }

    video.src = URL.createObjectURL(file)
  })
}

/**
 * Try to get video dimensions from a file. Returns null on failure
 * (e.g. for MKV or other formats the browser can't parse).
 */
export async function getVideoDimensionsSafe(file: File): Promise<{ width: number; height: number; fileSize: number } | null> {
  try {
    return await getVideoDimensions(file)
  } catch {
    return null
  }
}

/**
 * Get video dimensions from a URL (works for transcoded MP4s with faststart).
 * Creates a temporary <video> element and waits for loadedmetadata.
 */
export function getVideoDimensionsFromUrl(url: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video')
    video.preload = 'metadata'
    video.crossOrigin = 'anonymous'

    video.onloadedmetadata = () => {
      resolve({
        width: video.videoWidth,
        height: video.videoHeight,
      })
      video.src = ''
    }

    video.onerror = () => {
      reject(new Error('Failed to load video metadata from URL'))
      video.src = ''
    }

    video.src = url
  })
}

export interface ConvertMediaResult {
  url: string
  newItemId: string
  width: number
  height: number
  fileSize: number
}

/**
 * Convert a media item between video and GIF formats on the server.
 * @param sceneId - The scene containing the item
 * @param itemId - The source item ID
 * @param targetFormat - 'gif' to convert video→GIF, 'mp4' to convert GIF→video
 * @param isEdit - Whether to use the edited (.crop) version of the source
 * @param extension - The source file extension (e.g., 'mp4', 'gif', 'webm')
 */
/** Video → GIF settings: output frame rate, uniform scale factor, nearest-neighbour sampling when scaling up */
export interface GifConversionOptions {
  fps: number
  scale: number
  nearest: boolean
}

export async function convertMedia(
  sceneId: string,
  itemId: string,
  targetFormat: 'gif' | 'mp4',
  isEdit: boolean,
  extension: string,
  gifOptions?: GifConversionOptions
): Promise<ConvertMediaResult> {
  const response = await fetch(`${API_BASE}/convert-media`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sceneId, itemId, targetFormat, isEdit, extension, gifOptions }),
  })
  if (!response.ok) {
    let errorDetail = response.statusText
    try {
      const errorJson = await response.json()
      errorDetail = errorJson.error || errorDetail
    } catch { /* ignore parse error */ }
    throw new Error(`Failed to convert media: ${errorDetail}`)
  }
  return response.json()
}

export interface VideoGifPreview {
  url: string
  previewId: string
  width: number
  height: number
  frames: number
  /** Source video duration, in seconds */
  duration: number
  fileSize: number
}

/**
 * Render a video → GIF conversion at full quality as a temporary preview. Aborting the request
 * stops the render. Save it with commitGifPreview, or remove it with discardGifPreview.
 */
export async function renderVideoGifPreview(
  sceneId: string,
  itemId: string,
  isEdit: boolean,
  extension: string,
  gifOptions: GifConversionOptions,
  signal?: AbortSignal
): Promise<VideoGifPreview> {
  const response = await fetch(`${API_BASE}/video-gif-preview`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sceneId, itemId, isEdit, extension, gifOptions }),
    signal,
  })
  if (!response.ok) {
    let errorDetail = response.statusText
    try {
      const errorJson = await response.json()
      errorDetail = errorJson.error || errorDetail
    } catch { /* ignore parse error */ }
    throw new Error(errorDetail)
  }
  return response.json()
}

/** Save a temporary GIF preview as the file of a new image item */
export async function commitGifPreview(
  sceneId: string,
  previewId: string
): Promise<{ url: string; newItemId: string; fileSize: number }> {
  const response = await fetch(`${API_BASE}/commit-gif-preview`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sceneId, previewId }),
  })
  if (!response.ok) {
    let errorDetail = response.statusText
    try {
      const errorJson = await response.json()
      errorDetail = errorJson.error || errorDetail
    } catch { /* ignore parse error */ }
    throw new Error(`Failed to save GIF: ${errorDetail}`)
  }
  return response.json()
}

/** Video extensions recognized beyond MIME type detection */
const VIDEO_EXTENSIONS = new Set([
  'mp4', 'webm', 'ogg', 'ogv', 'mkv', 'avi', 'mov', 'wmv', 'flv', 'm4v', 'ts', 'mts',
])

/**
 * Check if a file is a video, using both MIME type and file extension.
 * Needed because .mkv files may get an empty or generic MIME type in some browsers.
 */
export function isVideoFile(file: File): boolean {
  if (file.type.startsWith('video/')) return true
  const ext = file.name.split('.').pop()?.toLowerCase()
  return ext ? VIDEO_EXTENSIONS.has(ext) : false
}
