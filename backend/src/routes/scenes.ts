import { Router } from 'express'
import { validate as uuidValidate } from 'uuid'
import {
  save,
  load,
  loadAsBuffer,
  list,
  listWithSizes,
  del,
  exists,
  getPublicUrl,
  getStorageMode,
} from '../services/storage.js'

const router = Router({ mergeParams: true })

const SCENE_FILE_VERSION = '1'

const TEXT_FILE_MIME_TYPES: Record<string, string> = {
  txt: 'text/plain', csv: 'text/csv', js: 'text/javascript', ts: 'text/typescript',
  tsx: 'text/typescript', cs: 'text/plain', cpp: 'text/plain', h: 'text/plain',
  c: 'text/plain', json: 'application/json', py: 'text/x-python',
  md: 'text/markdown', sh: 'text/x-shellscript', log: 'text/plain', ini: 'text/plain',
}

// Validate :id param is a valid UUID on all routes
router.param('id', (req, res, next, id) => {
  if (!uuidValidate(id)) {
    return res.status(400).json({ error: 'Invalid scene ID format' })
  }
  next()
})

/**
 * Validate that a URL is safe to fetch from.
 * Only allows: data URLs, our S3 bucket URLs, and local storage URLs.
 * Rejects external URLs to prevent SSRF attacks.
 */
function validateItemSrcUrl(url: string): { valid: boolean; reason?: string; type?: 'data' | 's3' | 'local' } {
  // Allow data URLs
  if (url.startsWith('data:')) {
    return { valid: true, type: 'data' }
  }

  // Check for path traversal in any URL
  if (url.includes('..') || url.includes('%2e%2e') || url.includes('%2E%2E')) {
    return { valid: false, reason: 'Path traversal detected' }
  }

  // Allow local storage URLs
  if (url.startsWith('/api/local-files/')) {
    return { valid: true, type: 'local' }
  }

  // Allow S3 URLs from our bucket only
  const bucketName = process.env.S3_BUCKET_NAME
  const region = process.env.AWS_REGION || 'us-east-1'
  if (bucketName) {
    const s3Prefix = `https://${bucketName}.s3.${region}.amazonaws.com/`
    if (url.startsWith(s3Prefix)) {
      return { valid: true, type: 's3' }
    }
  }

  // Reject all other URLs (external HTTP URLs)
  return { valid: false, reason: 'External URLs are not allowed' }
}

// Helper to extract storage key from a URL (S3 or local)
// Checks both formats regardless of current mode since URLs depend on when the file was uploaded
function getKeyFromUrl(url: string): string | null {
  // Strip query parameters first (e.g., cache-busting ?t=12345)
  const urlWithoutQuery = url.split('?')[0]

  // Check for local URLs first
  const localPrefix = '/api/local-files/'
  if (urlWithoutQuery.startsWith(localPrefix)) {
    return urlWithoutQuery.slice(localPrefix.length)
  }

  // Check for S3 URLs
  const bucketName = process.env.S3_BUCKET_NAME
  const region = process.env.AWS_REGION || 'us-east-1'
  const s3Prefix = `https://${bucketName}.s3.${region}.amazonaws.com/`
  if (urlWithoutQuery.startsWith(s3Prefix)) {
    return urlWithoutQuery.slice(s3Prefix.length)
  }

  return null
}

// Types for stored scene format
interface StoredItemBase {
  id: string
  x: number
  y: number
  width: number
  height: number
}

interface StoredTextItem extends StoredItemBase {
  type: 'text'
  fontSize: number
  text: string // inline text content
}

interface StoredImageItem extends StoredItemBase {
  type: 'image'
  file: string // reference to image file
  name?: string // editable label
  originalWidth?: number
  originalHeight?: number
  fileSize?: number
  scaleX?: number
  scaleY?: number
  rotation?: number
  cropRect?: { x: number; y: number; width: number; height: number }
  cropSrc?: string
}

interface StoredVideoItem extends StoredItemBase {
  type: 'video'
  file: string // reference to video file
  name?: string // editable label
  originalWidth?: number
  originalHeight?: number
  fileSize?: number
  scaleX?: number
  scaleY?: number
  rotation?: number
  loop?: boolean
  muted?: boolean
  playbackRate?: number
  speedFactor?: number
  removeAudio?: boolean
  cropRect?: { x: number; y: number; width: number; height: number }
  cropSrc?: string
  trim?: boolean
  trimStart?: number
  trimEnd?: number
  timer?: { right: number; top: number; fontSize: number; color: string }
  cropAspectLocked?: boolean
  retime?: { time: number; speed: number }[]
}

interface StoredPromptItem extends StoredItemBase {
  type: 'prompt'
  fontSize: number
  label: string
  text: string
  model: string
}

interface StoredImageGenPromptItem extends StoredItemBase {
  type: 'image-gen-prompt'
  fontSize: number
  label: string
  text: string
  model: string
}

interface StoredHtmlItem extends StoredItemBase {
  type: 'html'
  label: string
  file: string // reference to .html file
  zoom?: number
}

interface StoredHtmlGenPromptItem extends StoredItemBase {
  type: 'html-gen-prompt'
  fontSize: number
  label: string
  text: string
  model: string
}

interface StoredCodingRobotItem extends StoredItemBase {
  type: 'coding-robot'
  fontSize: number
  label: string
  text: string
  sessionId?: string | null
  agentSessionId?: string | null
  agent?: string
  agentModel?: string | null
  permissions?: string
  rootDirectory?: string
  chatHistoryFile?: string
  showActivity?: boolean
  activityPanelWidth?: number
  activeRequestId?: string
  dock?: { side: 'left' | 'right'; width: number; collapsed?: boolean } | null
}

interface StoredPdfItem extends StoredItemBase {
  type: 'pdf'
  file: string
  name?: string
  fileSize?: number
  minimized?: boolean
  thumbFile?: string
}

interface StoredTextFileItem extends StoredItemBase {
  type: 'text-file'
  file: string
  name?: string
  fileSize?: number
  minimized?: boolean
  fileFormat: string
  fontMono?: boolean
  fontSize?: number
  viewType?: string
}

interface StoredEmbedVideoItem extends StoredItemBase {
  type: 'embed-video'
  videoId: string
  provider: string
  label: string
  startTime?: number
}

interface StoredModel3DItem extends StoredItemBase {
  type: 'model3d'
  file: string
  name?: string
  fileSize?: number
  format: string
  minimized?: boolean
  cameraPosition?: [number, number, number]
  cameraTarget?: [number, number, number]
}

interface StoredSplatItem extends StoredItemBase {
  type: 'splat'
  file: string
  name?: string
  fileSize?: number
  format: string
  minimized?: boolean
  cameraPosition?: [number, number, number]
  cameraTarget?: [number, number, number]
  cameraUp?: [number, number, number]
  orthographic?: boolean
}

type StoredItem = StoredTextItem | StoredImageItem | StoredVideoItem | StoredPromptItem | StoredImageGenPromptItem | StoredHtmlItem | StoredHtmlGenPromptItem | StoredCodingRobotItem | StoredPdfItem | StoredTextFileItem | StoredEmbedVideoItem | StoredModel3DItem | StoredSplatItem

interface StoredScene {
  id: string
  name: string
  createdAt: string
  modifiedAt: string
  items: StoredItem[]
  version?: string
}

// Get scene timestamp only (lightweight check for conflict detection)
router.get('/:id/timestamp', async (req, res) => {
  try {
    const { id } = req.params
    const sceneFolder = `${(req.params as Record<string, string>).workspace}/${id}`

    // Load scene.json to get modifiedAt
    const sceneJson = await load(`${sceneFolder}/scene.json`)
    if (!sceneJson) {
      return res.status(404).json({ error: 'Scene not found' })
    }

    let storedScene: StoredScene
    try {
      storedScene = JSON.parse(sceneJson)
    } catch {
      return res.status(500).json({ error: 'Corrupted scene data' })
    }
    res.json({
      id: storedScene.id,
      modifiedAt: storedScene.modifiedAt,
    })
  } catch (error) {
    console.error('Error getting scene timestamp:', error)
    res.status(500).json({ error: 'Failed to get scene timestamp' })
  }
})

// Get content URL for a scene item
// Constructs the S3 URL for videos, images, or html content
router.get('/:id/content-url', (req, res) => {
  try {
    const { id } = req.params
    const { contentId, contentType, extension, isEdit } = req.query

    if (!contentId || !contentType) {
      return res.status(400).json({ error: 'contentId and contentType are required' })
    }

    const sceneFolder = `${(req.params as Record<string, string>).workspace}/${id}`
    let filename: string

    // Determine the file extension
    const ext = extension || (contentType === 'video' ? 'mp4' : contentType === 'image' ? 'png' : 'html')

    // Build filename based on content type and edit flag
    if (isEdit === 'true') {
      // Edited version (e.g., cropped video or image)
      filename = `${contentId}.crop.${ext}`
    } else {
      // Original version
      filename = `${contentId}.${ext}`
    }

    const url = getPublicUrl(`${sceneFolder}/${filename}`)
    res.json({ url })
  } catch (error) {
    console.error('Error getting content URL:', error)
    res.status(500).json({ error: 'Failed to get content URL' })
  }
})

// Get content data - returns the actual file data
// This avoids the need for proxy endpoints and complex URL handling
router.get('/:id/content-data', async (req, res) => {
  try {
    const { id } = req.params
    const { contentId, contentType, isEdit } = req.query

    if (!contentId || !contentType) {
      return res.status(400).json({ error: 'contentId and contentType are required' })
    }

    const sceneFolder = `${(req.params as Record<string, string>).workspace}/${id}`

    // Define possible extensions for each content type
    const extensions: Record<string, string[]> = {
      image: ['png', 'jpg', 'jpeg', 'gif', 'webp'],
      video: ['mp4', 'webm', 'mov', 'avi'],
      html: ['html'],
      pdf: ['pdf'],
      'text-file': ['txt', 'csv', 'js', 'ts', 'tsx', 'cs', 'cpp', 'h', 'c', 'json', 'py', 'md', 'sh', 'log', 'ini'],
    }

    const contentTypeExts = extensions[contentType as string] || ['png']

    // Try to find the file with various extensions
    let fileBuffer: Buffer | null = null
    let foundExt: string | null = null

    for (const ext of contentTypeExts) {
      // Build filename based on edit flag
      const filename = isEdit === 'true'
        ? `${contentId}.crop.${ext}`
        : `${contentId}.${ext}`

      const key = `${sceneFolder}/${filename}`
      const buffer = await loadAsBuffer(key)

      if (buffer) {
        fileBuffer = buffer
        foundExt = ext
        break
      }
    }

    if (!fileBuffer || !foundExt) {
      return res.status(404).json({ error: 'Content not found' })
    }

    // Set appropriate content type
    const mimeTypes: Record<string, string> = {
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      gif: 'image/gif',
      webp: 'image/webp',
      mp4: 'video/mp4',
      webm: 'video/webm',
      mov: 'video/quicktime',
      avi: 'video/x-msvideo',
      html: 'text/html',
      pdf: 'application/pdf',
      txt: 'text/plain',
      csv: 'text/csv',
      js: 'text/javascript',
      cs: 'text/plain',
      cpp: 'text/plain',
      h: 'text/plain',
      c: 'text/plain',
      json: 'application/json',
      ts: 'text/typescript',
      tsx: 'text/typescript',
      py: 'text/x-python',
      md: 'text/markdown',
      sh: 'text/x-shellscript',
      log: 'text/plain',
      ini: 'text/plain',
    }

    res.setHeader('Content-Type', mimeTypes[foundExt] || 'application/octet-stream')
    res.setHeader('Content-Length', fileBuffer.length)
    res.send(fileBuffer)
  } catch (error) {
    console.error('Error getting content data:', error)
    res.status(500).json({ error: 'Failed to get content data' })
  }
})

// Save a scene
router.post('/:id', async (req, res) => {
  try {
    const { id } = req.params
    const { name, createdAt, modifiedAt, items } = req.body

    const sceneFolder = `${(req.params as Record<string, string>).workspace}/${id}`
    const storedItems: StoredItem[] = []
    const stagingKeysToDelete: string[] = [] // Track staging files to clean up

    // Process each item
    for (const item of items) {
      if (item.type === 'text') {
        storedItems.push({
          id: item.id,
          type: 'text',
          x: item.x,
          y: item.y,
          width: item.width,
          height: item.height,
          fontSize: item.fontSize,
          text: item.text,
        })
      } else if (item.type === 'image') {
        // Determine file extension from source URL or default to png
        let imageExt = 'png'
        if (item.src.startsWith('data:image/')) {
          const match = item.src.match(/^data:image\/(\w+);/)
          if (match) imageExt = match[1]
        } else if (item.src.includes('.')) {
          const urlExt = item.src.split('.').pop()?.split('?')[0]
          if (urlExt && ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'].includes(urlExt)) {
            imageExt = urlExt
          }
        }
        const imageFile = `${item.id}.${imageExt}`
        let imageSaved = false

        // If src is a data URL, extract and save the image
        if (item.src.startsWith('data:')) {
          const matches = item.src.match(/^data:([^;]+);base64,(.+)$/)
          if (matches) {
            const contentType = matches[1]
            const base64Data = matches[2]
            await save(
              `${sceneFolder}/${imageFile}`,
              Buffer.from(base64Data, 'base64'),
              contentType
            )
            imageSaved = true
          }
        } else {
          // Validate URL before processing
          const validation = validateItemSrcUrl(item.src)
          if (!validation.valid) {
            console.error(`Rejected image URL for item ${item.id}: ${validation.reason}`)
          } else {
            if (validation.type === 's3') {
            } else if (validation.type === 'local') {
            }

            // Check if the image is already in this scene folder (skip re-upload)
            if (item.src.includes(`/${sceneFolder}/`)) {
              imageSaved = true
            } else {
              // Check if the image file already exists in the scene folder (from a previous save)
              const imageKey = `${sceneFolder}/${imageFile}`
              const alreadyExists = await exists(imageKey)
              if (alreadyExists) {
                imageSaved = true
              } else {
                // If src is a URL, fetch/load and save the image to the scene folder
                try {
                  let buffer: Buffer | null = null
                  let contentType = 'image/png'

                  // Handle local URLs by reading directly from storage
                  if (item.src.startsWith('/api/local-files/')) {
                    const localKey = item.src.slice('/api/local-files/'.length)
                    buffer = await loadAsBuffer(localKey)
                  } else if (validation.type === 's3') {
                    // Fetch from our S3 bucket URL
                    const response = await fetch(item.src)
                    if (response.ok) {
                      const arrayBuffer = await response.arrayBuffer()
                      contentType = response.headers.get('content-type') || 'image/png'
                      buffer = Buffer.from(arrayBuffer)
                    }
                  }

                  if (buffer) {
                    await save(imageKey, buffer, contentType)
                    imageSaved = true
                    // Track staging file for cleanup if it's from /temp/images/ folder
                    const stagingKey = getKeyFromUrl(item.src)
                    if (stagingKey && stagingKey.startsWith('temp/images/')) {
                      stagingKeysToDelete.push(stagingKey)
                    }
                  }
                } catch (err) {
                  console.error(`Failed to fetch image from ${item.src}:`, err)
                }
              }
            }
          }
        }

        // Only add to stored items if the image was successfully saved
        if (imageSaved) {
          // Extract just the filename from cropSrc URL if present
          let cropFile: string | undefined = undefined
          if (item.cropSrc) {
            const cropKey = getKeyFromUrl(item.cropSrc)
            if (cropKey) {
              cropFile = cropKey.split('/').pop() // Get just the filename
            }
          }
          storedItems.push({
            id: item.id,
            type: 'image',
            x: item.x,
            y: item.y,
            width: item.width,
            height: item.height,
            file: imageFile,
            name: item.name,
            originalWidth: item.originalWidth,
            originalHeight: item.originalHeight,
            fileSize: item.fileSize,
            scaleX: item.scaleX,
            scaleY: item.scaleY,
            rotation: item.rotation,
            cropRect: item.cropRect,
            cropSrc: cropFile,
          })
        } else {
          console.error(`Failed to save image ${item.id}, skipping from scene`)
        }
      } else if (item.type === 'video') {
        // Determine file extension from source URL or default to mp4
        let ext = 'mp4'
        if (item.src.startsWith('data:video/')) {
          const match = item.src.match(/^data:video\/(\w+);/)
          if (match) ext = match[1]
        } else if (item.src.includes('.')) {
          const urlExt = item.src.split('.').pop()?.split('?')[0]
          if (urlExt && ['mp4', 'webm', 'ogg', 'mov'].includes(urlExt)) {
            ext = urlExt
          }
        }
        const videoFile = `${item.id}.${ext}`
        let videoSaved = false

        // If src is a data URL, extract and save the video
        if (item.src.startsWith('data:')) {
          const matches = item.src.match(/^data:([^;]+);base64,(.+)$/)
          if (matches) {
            const contentType = matches[1]
            const base64Data = matches[2]
            await save(
              `${sceneFolder}/${videoFile}`,
              Buffer.from(base64Data, 'base64'),
              contentType
            )
            videoSaved = true
          }
        } else {
          // Validate URL before processing
          const validation = validateItemSrcUrl(item.src)
          if (!validation.valid) {
            console.error(`Rejected video URL for item ${item.id}: ${validation.reason}`)
          } else {
            if (validation.type === 's3') {
            } else if (validation.type === 'local') {
            }

            // Check if the video is already in this scene folder (skip re-upload)
            if (item.src.includes(`/${sceneFolder}/`)) {
              videoSaved = true
            } else {
              // Check if the video file already exists in the scene folder (from a previous save)
              const videoKey = `${sceneFolder}/${videoFile}`
              const alreadyExists = await exists(videoKey)
              if (alreadyExists) {
                videoSaved = true
              } else {
                // If src is a URL, fetch/load and save the video to the scene folder
                try {
                  let buffer: Buffer | null = null
                  let contentType = 'video/mp4'

                  // Handle local URLs by reading directly from storage
                  if (item.src.startsWith('/api/local-files/')) {
                    const localKey = item.src.slice('/api/local-files/'.length)
                    buffer = await loadAsBuffer(localKey)
                  } else if (validation.type === 's3') {
                    // Fetch from our S3 bucket URL
                    const response = await fetch(item.src)
                    if (response.ok) {
                      const arrayBuffer = await response.arrayBuffer()
                      contentType = response.headers.get('content-type') || 'video/mp4'
                      buffer = Buffer.from(arrayBuffer)
                    } else {
                      console.error(`Failed to fetch video ${item.id}: HTTP ${response.status} ${response.statusText}`)
                    }
                  }

                  if (buffer) {
                    await save(videoKey, buffer, contentType)
                    videoSaved = true
                    // Track staging file for cleanup if it's from /temp/videos/ folder
                    const stagingKey = getKeyFromUrl(item.src)
                    if (stagingKey && stagingKey.startsWith('temp/videos/')) {
                      stagingKeysToDelete.push(stagingKey)
                    }
                  }
                } catch (err) {
                  console.error(`Failed to fetch video from ${item.src}:`, err)
                }
              }
            }
          }
        }

        // Only add to stored items if the video was successfully saved
        if (!videoSaved) {
          console.error(`Video ${item.id} not saved. Full src:`, item.src)
        }
        if (videoSaved) {
          // Extract just the filename from cropSrc URL if present
          let cropFile: string | undefined = undefined
          if (item.cropSrc) {
            const cropKey = getKeyFromUrl(item.cropSrc)
            if (cropKey) {
              cropFile = cropKey.split('/').pop() // Get just the filename
            }
          }
          storedItems.push({
            id: item.id,
            type: 'video',
            x: item.x,
            y: item.y,
            width: item.width,
            height: item.height,
            file: videoFile,
            name: item.name,
            originalWidth: item.originalWidth,
            originalHeight: item.originalHeight,
            fileSize: item.fileSize,
            scaleX: item.scaleX,
            scaleY: item.scaleY,
            rotation: item.rotation,
            loop: item.loop,
            muted: item.muted,
            playbackRate: item.playbackRate,
            speedFactor: item.speedFactor,
            removeAudio: item.removeAudio,
            cropRect: item.cropRect,
            cropSrc: cropFile,
            trim: item.trim,
            trimStart: item.trimStart,
            trimEnd: item.trimEnd,
            timer: item.timer,
            cropAspectLocked: item.cropAspectLocked,
            retime: item.retime,
          })
        } else {
          console.error(`Failed to save video ${item.id}, skipping from scene`)
        }
      } else if (item.type === 'prompt') {
        storedItems.push({
          id: item.id,
          type: 'prompt',
          x: item.x,
          y: item.y,
          width: item.width,
          height: item.height,
          fontSize: item.fontSize,
          label: item.label,
          text: item.text,
          model: item.model || 'claude-sonnet',
        })
      } else if (item.type === 'image-gen-prompt') {
        storedItems.push({
          id: item.id,
          type: 'image-gen-prompt',
          x: item.x,
          y: item.y,
          width: item.width,
          height: item.height,
          fontSize: item.fontSize,
          label: item.label,
          text: item.text,
          model: item.model || 'gemini-imagen',
        })
      } else if (item.type === 'html-gen-prompt') {
        storedItems.push({
          id: item.id,
          type: 'html-gen-prompt',
          x: item.x,
          y: item.y,
          width: item.width,
          height: item.height,
          fontSize: item.fontSize,
          label: item.label,
          text: item.text,
          model: item.model || 'claude-sonnet',
        })
      } else if (item.type === 'coding-robot') {
        // Save chat history to a separate file
        const chatHistoryFile = `${item.id}.chat.json`
        if (item.chatHistory && item.chatHistory.length > 0) {
          await save(`${sceneFolder}/${chatHistoryFile}`, JSON.stringify(item.chatHistory, null, 2), 'application/json')
        }
        storedItems.push({
          id: item.id,
          type: 'coding-robot',
          x: item.x,
          y: item.y,
          width: item.width,
          height: item.height,
          fontSize: item.fontSize,
          label: item.label,
          text: item.text,
          sessionId: item.sessionId ?? null,
          agentSessionId: item.agentSessionId || undefined,
          agent: item.agent || undefined,
          agentModel: item.agentModel || undefined,
          permissions: item.permissions || undefined,
          rootDirectory: item.rootDirectory || undefined,
          chatHistoryFile: (item.chatHistory && item.chatHistory.length > 0) ? chatHistoryFile : undefined,
          showActivity: item.showActivity || undefined,
          activityPanelWidth: item.activityPanelWidth || undefined,
          activeRequestId: item.activeRequestId || undefined,
          dock: item.dock || undefined,
        })
      } else if (item.type === 'html') {
        const htmlFile = `${item.id}.html`
        await save(`${sceneFolder}/${htmlFile}`, item.html, 'text/html')
        storedItems.push({
          id: item.id,
          type: 'html',
          label: item.label || 'HTML',
          x: item.x,
          y: item.y,
          width: item.width,
          height: item.height,
          file: htmlFile,
          zoom: item.zoom,
        })
      } else if (item.type === 'pdf') {
        const pdfFile = `${item.id}.pdf`
        let pdfSaved = false

        if (item.src.startsWith('data:')) {
          const matches = item.src.match(/^data:([^;]+);base64,(.+)$/)
          if (matches) {
            const contentType = matches[1]
            const base64Data = matches[2]
            await save(
              `${sceneFolder}/${pdfFile}`,
              Buffer.from(base64Data, 'base64'),
              contentType
            )
            pdfSaved = true
          }
        } else {
          const validation = validateItemSrcUrl(item.src)
          if (!validation.valid) {
            console.error(`Rejected PDF URL for item ${item.id}: ${validation.reason}`)
          } else {
            if (item.src.includes(`/${sceneFolder}/`)) {
              pdfSaved = true
            } else {
              const pdfKey = `${sceneFolder}/${pdfFile}`
              const alreadyExists = await exists(pdfKey)
              if (alreadyExists) {
                pdfSaved = true
              } else {
                try {
                  let buffer: Buffer | null = null
                  const contentType = 'application/pdf'

                  if (item.src.startsWith('/api/local-files/')) {
                    const localKey = item.src.slice('/api/local-files/'.length)
                    buffer = await loadAsBuffer(localKey)
                  } else if (validation.type === 's3') {
                    const response = await fetch(item.src)
                    if (response.ok) {
                      const arrayBuffer = await response.arrayBuffer()
                      buffer = Buffer.from(arrayBuffer)
                    }
                  }

                  if (buffer) {
                    await save(pdfKey, buffer, contentType)
                    pdfSaved = true
                  }
                } catch (err) {
                  console.error(`Failed to fetch PDF from ${item.src}:`, err)
                }
              }
            }
          }
        }

        if (pdfSaved) {
          // Handle thumbnail
          let thumbFile: string | undefined = undefined
          if (item.thumbnailSrc) {
            const thumbFileName = `${item.id}.thumb.png`
            if (item.thumbnailSrc.startsWith('data:')) {
              const matches = item.thumbnailSrc.match(/^data:([^;]+);base64,(.+)$/)
              if (matches) {
                await save(
                  `${sceneFolder}/${thumbFileName}`,
                  Buffer.from(matches[2], 'base64'),
                  matches[1]
                )
                thumbFile = thumbFileName
              }
            } else {
              // URL — check if it already points to this scene folder
              if (item.thumbnailSrc.includes(`/${sceneFolder}/`)) {
                thumbFile = thumbFileName
              } else {
                const thumbKey = `${sceneFolder}/${thumbFileName}`
                const alreadyExists = await exists(thumbKey)
                if (alreadyExists) {
                  thumbFile = thumbFileName
                } else {
                  try {
                    let buffer: Buffer | null = null
                    if (item.thumbnailSrc.startsWith('/api/local-files/')) {
                      const localKey = item.thumbnailSrc.slice('/api/local-files/'.length)
                      buffer = await loadAsBuffer(localKey)
                    } else {
                      const validation = validateItemSrcUrl(item.thumbnailSrc)
                      if (validation.valid && validation.type === 's3') {
                        const response = await fetch(item.thumbnailSrc)
                        if (response.ok) {
                          buffer = Buffer.from(await response.arrayBuffer())
                        }
                      }
                    }
                    if (buffer) {
                      await save(thumbKey, buffer, 'image/png')
                      thumbFile = thumbFileName
                    }
                  } catch (err) {
                    console.error(`Failed to save PDF thumbnail for ${item.id}:`, err)
                  }
                }
              }
            }
          }

          storedItems.push({
            id: item.id,
            type: 'pdf',
            x: item.x,
            y: item.y,
            width: item.width,
            height: item.height,
            file: pdfFile,
            name: item.name,
            fileSize: item.fileSize,
            minimized: item.minimized,
            thumbFile,
          })
        } else {
          console.error(`Failed to save PDF ${item.id}, skipping from scene`)
        }
      } else if (item.type === 'text-file') {
        const ext = item.fileFormat || 'txt'
        const textFileFile = `${item.id}.${ext}`
        let textFileSaved = false

        if (item.src.startsWith('data:')) {
          const matches = item.src.match(/^data:([^;]+);base64,(.+)$/)
          if (matches) {
            const contentType = matches[1]
            const base64Data = matches[2]
            await save(
              `${sceneFolder}/${textFileFile}`,
              Buffer.from(base64Data, 'base64'),
              contentType
            )
            textFileSaved = true
          }
        } else {
          const validation = validateItemSrcUrl(item.src)
          if (!validation.valid) {
            console.error(`Rejected text file URL for item ${item.id}: ${validation.reason}`)
          } else {
            if (item.src.includes(`/${sceneFolder}/`)) {
              textFileSaved = true
            } else {
              const textFileKey = `${sceneFolder}/${textFileFile}`
              const alreadyExists = await exists(textFileKey)
              if (alreadyExists) {
                textFileSaved = true
              } else {
                try {
                  let buffer: Buffer | null = null
                  const contentType = TEXT_FILE_MIME_TYPES[ext] || 'text/plain'

                  if (item.src.startsWith('/api/local-files/')) {
                    const localKey = item.src.slice('/api/local-files/'.length)
                    buffer = await loadAsBuffer(localKey)
                  } else if (validation.type === 's3') {
                    const response = await fetch(item.src)
                    if (response.ok) {
                      const arrayBuffer = await response.arrayBuffer()
                      buffer = Buffer.from(arrayBuffer)
                    }
                  }

                  if (buffer) {
                    await save(textFileKey, buffer, contentType)
                    textFileSaved = true
                  }
                } catch (err) {
                  console.error(`Failed to fetch text file from ${item.src}:`, err)
                }
              }
            }
          }
        }

        if (textFileSaved) {
          storedItems.push({
            id: item.id,
            type: 'text-file',
            x: item.x,
            y: item.y,
            width: item.width,
            height: item.height,
            file: textFileFile,
            name: item.name,
            fileSize: item.fileSize,
            minimized: item.minimized,
            fileFormat: item.fileFormat || 'txt',
            fontMono: item.fontMono,
            fontSize: item.fontSize,
            viewType: item.viewType,
          })
        } else {
          console.error(`Failed to save text file ${item.id}, skipping from scene`)
        }
      } else if (item.type === 'embed-video') {
        storedItems.push({
          id: item.id,
          type: 'embed-video',
          x: item.x,
          y: item.y,
          width: item.width,
          height: item.height,
          videoId: item.videoId,
          provider: item.provider,
          label: item.label,
          ...(item.startTime != null && { startTime: item.startTime }),
        })
      } else if (item.type === 'model3d') {
        // 3D models are already uploaded via /upload-model3d, just store the reference
        const format = item.format || 'glb'
        const modelFile = `${item.id}.${format}`
        let modelSaved = false

        if (item.src) {
          const validation = validateItemSrcUrl(item.src)
          if (!validation.valid) {
            console.error(`Rejected 3D model URL for item ${item.id}: ${validation.reason}`)
          } else {
            if (item.src.includes(`/${sceneFolder}/`)) {
              modelSaved = true
            } else {
              const modelKey = `${sceneFolder}/${modelFile}`
              const alreadyExists = await exists(modelKey)
              if (alreadyExists) {
                modelSaved = true
              } else {
                try {
                  let buffer: Buffer | null = null
                  if (item.src.startsWith('/api/local-files/')) {
                    const localKey = item.src.slice('/api/local-files/'.length)
                    buffer = await loadAsBuffer(localKey)
                  } else if (validation.type === 's3') {
                    const response = await fetch(item.src)
                    if (response.ok) {
                      buffer = Buffer.from(await response.arrayBuffer())
                    }
                  }
                  if (buffer) {
                    await save(`${sceneFolder}/${modelFile}`, buffer, 'application/octet-stream')
                    modelSaved = true
                  }
                } catch (err) {
                  console.error(`Failed to fetch 3D model from ${item.src}:`, err)
                }
              }
            }
          }
        }

        if (modelSaved) {
          storedItems.push({
            id: item.id,
            type: 'model3d',
            x: item.x,
            y: item.y,
            width: item.width,
            height: item.height,
            file: modelFile,
            name: item.name,
            fileSize: item.fileSize,
            format,
            minimized: item.minimized,
            ...(item.cameraPosition && { cameraPosition: item.cameraPosition }),
            ...(item.cameraTarget && { cameraTarget: item.cameraTarget }),
          })
        } else {
          console.error(`Failed to save 3D model ${item.id}, skipping from scene`)
        }
      } else if (item.type === 'splat') {
        // Splats are already uploaded via /upload-splat, just store the reference
        const format = item.format || 'splat'
        const splatFile = `${item.id}.${format}`
        let splatSaved = false

        if (item.src) {
          const validation = validateItemSrcUrl(item.src)
          if (!validation.valid) {
            console.error(`Rejected splat URL for item ${item.id}: ${validation.reason}`)
          } else {
            if (item.src.includes(`/${sceneFolder}/`)) {
              splatSaved = true
            } else {
              const splatKey = `${sceneFolder}/${splatFile}`
              const alreadyExists = await exists(splatKey)
              if (alreadyExists) {
                splatSaved = true
              } else {
                try {
                  let buffer: Buffer | null = null
                  if (item.src.startsWith('/api/local-files/')) {
                    const localKey = item.src.slice('/api/local-files/'.length)
                    buffer = await loadAsBuffer(localKey)
                  } else if (validation.type === 's3') {
                    const response = await fetch(item.src)
                    if (response.ok) {
                      buffer = Buffer.from(await response.arrayBuffer())
                    }
                  }
                  if (buffer) {
                    await save(`${sceneFolder}/${splatFile}`, buffer, 'application/octet-stream')
                    splatSaved = true
                  }
                } catch (err) {
                  console.error(`Failed to fetch splat from ${item.src}:`, err)
                }
              }
            }
          }
        }

        if (splatSaved) {
          storedItems.push({
            id: item.id,
            type: 'splat',
            x: item.x,
            y: item.y,
            width: item.width,
            height: item.height,
            file: splatFile,
            name: item.name,
            fileSize: item.fileSize,
            format,
            minimized: item.minimized,
            ...(item.cameraPosition && { cameraPosition: item.cameraPosition }),
            ...(item.cameraTarget && { cameraTarget: item.cameraTarget }),
            ...(item.cameraUp && { cameraUp: item.cameraUp }),
            ...(item.orthographic && { orthographic: item.orthographic }),
          })
        } else {
          console.error(`Failed to save splat ${item.id}, skipping from scene`)
        }
      }
    }

    // Save scene.json
    const storedScene: StoredScene = {
      id,
      name,
      createdAt,
      modifiedAt,
      items: storedItems,
      version: SCENE_FILE_VERSION,
    }
    await save(`${sceneFolder}/scene.json`, JSON.stringify(storedScene, null, 2))

    // Clean up staging files (images/ and videos/ folders) after successful save
    if (stagingKeysToDelete.length > 0) {
      await Promise.all(
        stagingKeysToDelete.map(key =>
          del(key).catch(err =>
            console.error(`Failed to delete staging file ${key}:`, err)
          )
        )
      )
    }

    res.json({ success: true, id })
  } catch (error) {
    console.error('Error saving scene:', error)
    res.status(500).json({ error: 'Failed to save scene' })
  }
})

// Get raw scene.json (no transformation)
router.get('/:id/raw', async (req, res) => {
  try {
    const { id } = req.params
    const sceneFolder = `${(req.params as Record<string, string>).workspace}/${id}`

    const sceneJson = await load(`${sceneFolder}/scene.json`)
    if (!sceneJson) {
      return res.status(404).json({ error: 'Scene not found' })
    }

    res.type('application/json').send(sceneJson)
  } catch (error) {
    console.error('Error loading raw scene:', error)
    res.status(500).json({ error: 'Failed to load raw scene' })
  }
})

// Load a scene
router.get('/:id', async (req, res) => {
  try {
    const { id } = req.params
    const sceneFolder = `${(req.params as Record<string, string>).workspace}/${id}`

    // Load scene.json
    const sceneJson = await load(`${sceneFolder}/scene.json`)
    if (!sceneJson) {
      return res.status(404).json({ error: 'Scene not found' })
    }

    let storedScene: StoredScene
    try {
      storedScene = JSON.parse(sceneJson)
    } catch {
      return res.status(500).json({ error: 'Corrupted scene data' })
    }

    // Reconstruct items with full data
    const items = await Promise.all(
      storedScene.items.map(async (item) => {
        if (item.type === 'text') {
          return {
            id: item.id,
            type: 'text' as const,
            x: item.x,
            y: item.y,
            width: item.width,
            height: item.height,
            fontSize: item.fontSize,
            text: item.text,
          }
        } else if (item.type === 'image') {
          // For images, return the public URL
          const imageUrl = getPublicUrl(`${sceneFolder}/${item.file}`)
          // Reconstruct cropSrc URL from filename if present
          const cropSrcUrl = item.cropSrc ? getPublicUrl(`${sceneFolder}/${item.cropSrc}`) : undefined
          return {
            id: item.id,
            type: 'image' as const,
            x: item.x,
            y: item.y,
            width: item.width,
            height: item.height,
            src: imageUrl,
            name: item.name,
            originalWidth: item.originalWidth,
            originalHeight: item.originalHeight,
            fileSize: item.fileSize,
            scaleX: item.scaleX,
            scaleY: item.scaleY,
            rotation: item.rotation,
            cropRect: item.cropRect,
            cropSrc: cropSrcUrl,
          }
        } else if (item.type === 'video') {
          // For videos, return the public URL
          const videoUrl = getPublicUrl(`${sceneFolder}/${item.file}`)
          // Reconstruct cropSrc URL from filename if present
          const cropSrcUrl = item.cropSrc ? getPublicUrl(`${sceneFolder}/${item.cropSrc}`) : undefined
          return {
            id: item.id,
            type: 'video' as const,
            x: item.x,
            y: item.y,
            width: item.width,
            height: item.height,
            src: videoUrl,
            name: item.name,
            originalWidth: item.originalWidth,
            originalHeight: item.originalHeight,
            fileSize: item.fileSize,
            scaleX: item.scaleX,
            scaleY: item.scaleY,
            rotation: item.rotation,
            loop: item.loop,
            muted: item.muted,
            playbackRate: item.playbackRate,
            speedFactor: item.speedFactor,
            removeAudio: item.removeAudio,
            cropRect: item.cropRect,
            cropSrc: cropSrcUrl,
            trim: item.trim,
            trimStart: item.trimStart,
            trimEnd: item.trimEnd,
            timer: item.timer,
            cropAspectLocked: item.cropAspectLocked,
            retime: item.retime,
          }
        } else if (item.type === 'prompt') {
          return {
            id: item.id,
            type: 'prompt' as const,
            x: item.x,
            y: item.y,
            width: item.width,
            height: item.height,
            fontSize: item.fontSize,
            label: item.label,
            text: item.text,
            model: item.model || 'claude-sonnet',
          }
        } else if (item.type === 'image-gen-prompt') {
          return {
            id: item.id,
            type: 'image-gen-prompt' as const,
            x: item.x,
            y: item.y,
            width: item.width,
            height: item.height,
            fontSize: item.fontSize,
            label: item.label,
            text: item.text,
            model: item.model || 'gemini-imagen',
          }
        } else if (item.type === 'html-gen-prompt') {
          return {
            id: item.id,
            type: 'html-gen-prompt' as const,
            x: item.x,
            y: item.y,
            width: item.width,
            height: item.height,
            fontSize: item.fontSize,
            label: item.label,
            text: item.text,
            model: item.model || 'claude-sonnet',
          }
        } else if (item.type === 'coding-robot') {
          // Load chat history from file if it exists
          let chatHistory: Array<{ role: string; content: string; timestamp?: string }> = []
          if (item.chatHistoryFile) {
            const chatJson = await load(`${sceneFolder}/${item.chatHistoryFile}`)
            if (chatJson) {
              try {
                chatHistory = JSON.parse(chatJson)
              } catch {
                console.error(`Failed to parse chat history for ${item.id}`)
              }
            }
          }
          return {
            id: item.id,
            type: 'coding-robot' as const,
            x: item.x,
            y: item.y,
            width: item.width,
            height: item.height,
            fontSize: item.fontSize,
            label: item.label,
            text: item.text,
            chatHistory,
            sessionId: item.sessionId ?? null,
            agentSessionId: item.agentSessionId ?? null,
            agent: item.agent,
            agentModel: item.agentModel ?? null,
            permissions: item.permissions,
            rootDirectory: item.rootDirectory,
            showActivity: item.showActivity,
            activityPanelWidth: item.activityPanelWidth,
            activeRequestId: item.activeRequestId,
            dock: item.dock ?? null,
          }
        } else if (item.type === 'pdf') {
          const pdfUrl = getPublicUrl(`${sceneFolder}/${item.file}`)
          const thumbnailSrc = item.thumbFile ? getPublicUrl(`${sceneFolder}/${item.thumbFile}`) : undefined
          return {
            id: item.id,
            type: 'pdf' as const,
            x: item.x,
            y: item.y,
            width: item.width,
            height: item.height,
            src: pdfUrl,
            name: item.name,
            fileSize: item.fileSize,
            minimized: item.minimized,
            thumbnailSrc,
          }
        } else if (item.type === 'text-file') {
          const textFileUrl = getPublicUrl(`${sceneFolder}/${item.file}`)
          return {
            id: item.id,
            type: 'text-file' as const,
            x: item.x,
            y: item.y,
            width: item.width,
            height: item.height,
            src: textFileUrl,
            name: item.name,
            fileSize: item.fileSize,
            minimized: item.minimized,
            fileFormat: item.fileFormat,
            fontMono: item.fontMono,
            fontSize: item.fontSize,
            viewType: item.viewType,
          }
        } else if (item.type === 'embed-video') {
          return {
            id: item.id,
            type: 'embed-video' as const,
            x: item.x,
            y: item.y,
            width: item.width,
            height: item.height,
            videoId: item.videoId,
            provider: item.provider,
            label: item.label,
            ...(item.startTime != null && { startTime: item.startTime }),
          }
        } else if (item.type === 'model3d') {
          const modelUrl = getPublicUrl(`${sceneFolder}/${item.file}`)
          return {
            id: item.id,
            type: 'model3d' as const,
            x: item.x,
            y: item.y,
            width: item.width,
            height: item.height,
            src: modelUrl,
            name: item.name,
            fileSize: item.fileSize,
            format: item.format,
            minimized: item.minimized,
            ...(item.cameraPosition && { cameraPosition: item.cameraPosition }),
            ...(item.cameraTarget && { cameraTarget: item.cameraTarget }),
          }
        } else if (item.type === 'splat') {
          const splatUrl = getPublicUrl(`${sceneFolder}/${item.file}`)
          return {
            id: item.id,
            type: 'splat' as const,
            x: item.x,
            y: item.y,
            width: item.width,
            height: item.height,
            src: splatUrl,
            name: item.name,
            fileSize: item.fileSize,
            format: item.format,
            minimized: item.minimized,
            ...(item.cameraPosition && { cameraPosition: item.cameraPosition }),
            ...(item.cameraTarget && { cameraTarget: item.cameraTarget }),
            ...(item.cameraUp && { cameraUp: item.cameraUp }),
            ...(item.orthographic && { orthographic: item.orthographic }),
          }
        } else {
          // For HTML items, load the HTML file
          const html = await load(`${sceneFolder}/${item.file}`)
          return {
            id: item.id,
            type: 'html' as const,
            label: item.label || 'HTML',
            x: item.x,
            y: item.y,
            width: item.width,
            height: item.height,
            html: html || '',
            zoom: item.zoom,
          }
        }
      })
    )

    res.json({
      id: storedScene.id,
      name: storedScene.name,
      createdAt: storedScene.createdAt,
      modifiedAt: storedScene.modifiedAt,
      items,
      version: storedScene.version,
    })
  } catch (error) {
    console.error('Error loading scene:', error)
    res.status(500).json({ error: 'Failed to load scene' })
  }
})

// List all scenes (returns metadata only)
router.get('/', async (req, res) => {
  try {
    // List all scene.json files
    const allKeys = await list(`${(req.params as Record<string, string>).workspace}/`)
    const sceneJsonKeys = allKeys.filter((key) => key.endsWith('/scene.json'))

    // Load metadata for each scene
    const scenes = await Promise.all(
      sceneJsonKeys.map(async (key) => {
        const sceneJson = await load(key)
        if (!sceneJson) return null
        let scene: StoredScene
        try {
          scene = JSON.parse(sceneJson)
        } catch {
          return null
        }
        return {
          id: scene.id,
          name: scene.name,
          createdAt: scene.createdAt,
          modifiedAt: scene.modifiedAt,
          itemCount: scene.items.length,
        }
      })
    )

    res.json(scenes.filter(Boolean))
  } catch (error) {
    console.error('Error listing scenes:', error)
    res.status(500).json({ error: 'Failed to list scenes' })
  }
})

/**
 * Scan a scene folder for data files that aren't referenced by scene.json.
 * Reference detection: a candidate filename appearing as a substring of
 * scene.json (works for both stored filenames and embedded URLs).
 *
 * Note: history.json is intentionally NOT consulted. History embeds full
 * serialized items (including media URLs) for every deleted object, so any
 * recently-deleted item's file would otherwise appear "referenced" and never
 * be reclaimable. After Compact, undoing a delete will surface a broken
 * media reference — accepted as the cost of reclaiming space.
 */
async function findUnreferencedFiles(
  sceneFolder: string
): Promise<Array<{ key: string; filename: string; size: number }>> {
  // Always-kept operational files (never candidates for deletion)
  const ALWAYS_KEEP = new Set(['scene.json', 'history.json'])

  const entries = await listWithSizes(`${sceneFolder}/`)

  const sceneJson = (await load(`${sceneFolder}/scene.json`)) || ''

  const unreferenced: Array<{ key: string; filename: string; size: number }> = []
  for (const entry of entries) {
    // Get just the filename portion of the key
    const filename = entry.key.slice(sceneFolder.length + 1)
    // Skip nested files (shouldn't exist, but be safe)
    if (filename.includes('/')) continue
    if (ALWAYS_KEEP.has(filename)) continue
    if (sceneJson.includes(filename)) continue
    unreferenced.push({ key: entry.key, filename, size: entry.size })
  }
  return unreferenced
}

// The size of a scene's folder, and how much of it is files the scene doesn't use
router.get('/:id/size', async (req, res) => {
  try {
    const { id } = req.params
    const sceneFolder = `${(req.params as Record<string, string>).workspace}/${id}`
    const entries = await listWithSizes(`${sceneFolder}/`)
    if (!entries.some((e) => e.key === `${sceneFolder}/scene.json`)) {
      return res.status(404).json({ error: 'Scene not found' })
    }
    const totalBytes = entries.reduce((sum, e) => sum + e.size, 0)
    const unusedBytes = (await findUnreferencedFiles(sceneFolder)).reduce((sum, f) => sum + f.size, 0)
    res.json({ totalBytes, unusedBytes })
  } catch (error) {
    console.error('Error measuring scene folder:', error)
    res.status(500).json({ error: 'Failed to measure scene folder' })
  }
})

// List unreferenced data files in a scene folder
router.get('/:id/unreferenced', async (req, res) => {
  try {
    const { id } = req.params
    const sceneFolder = `${(req.params as Record<string, string>).workspace}/${id}`

    // Verify scene exists
    const sceneJson = await load(`${sceneFolder}/scene.json`)
    if (!sceneJson) {
      return res.status(404).json({ error: 'Scene not found' })
    }

    const files = await findUnreferencedFiles(sceneFolder)
    const totalBytes = files.reduce((sum, f) => sum + f.size, 0)
    res.json({ files, totalBytes })
  } catch (error) {
    console.error('Error scanning for unreferenced files:', error)
    res.status(500).json({ error: 'Failed to scan scene folder' })
  }
})

// Delete unreferenced files from a scene folder, and clear the undo history.
// History is wiped because its delete-records embed full item data (including
// media URLs); leaving history would let undo restore items pointing at files
// we just deleted.
//
// Re-scans server-side and only deletes files still confirmed as unreferenced
// (defends against races where scene.json changed between scan and compact).
router.post('/:id/compact', async (req, res) => {
  try {
    const { id } = req.params
    const sceneFolder = `${(req.params as Record<string, string>).workspace}/${id}`

    // Verify scene exists
    const sceneJson = await load(`${sceneFolder}/scene.json`)
    if (!sceneJson) {
      return res.status(404).json({ error: 'Scene not found' })
    }

    const files = await findUnreferencedFiles(sceneFolder)
    const deletedKeys: string[] = []
    let bytesDeleted = 0

    await Promise.all(
      files.map(async (f) => {
        try {
          await del(f.key)
          deletedKeys.push(f.key)
          bytesDeleted += f.size
        } catch (err) {
          console.error(`Failed to delete ${f.key}:`, err)
        }
      })
    )

    // Clear undo history so it can't reintroduce items pointing at deleted media
    try {
      await del(`${sceneFolder}/history.json`)
    } catch (err) {
      console.error('Failed to clear history.json during compact:', err)
    }

    res.json({ deletedCount: deletedKeys.length, bytesDeleted })
  } catch (error) {
    console.error('Error compacting scene:', error)
    res.status(500).json({ error: 'Failed to compact scene' })
  }
})

// Delete a scene
router.delete('/:id', async (req, res) => {
  try {
    const { id } = req.params
    const sceneFolder = `${(req.params as Record<string, string>).workspace}/${id}`

    // List all files in the scene folder
    const allKeys = await list(`${sceneFolder}/`)

    // Delete all files in the scene folder
    await Promise.all(allKeys.map((key) => del(key)))

    res.json({ success: true })
  } catch (error) {
    console.error('Error deleting scene:', error)
    res.status(500).json({ error: 'Failed to delete scene' })
  }
})

// Load history for a scene
router.get('/:id/history', async (req, res) => {
  try {
    const { id } = req.params
    const sceneFolder = `${(req.params as Record<string, string>).workspace}/${id}`

    const historyJson = await load(`${sceneFolder}/history.json`)
    if (!historyJson) {
      // No history yet, return empty
      return res.json({ records: [], currentIndex: -1 })
    }

    let history
    try {
      history = JSON.parse(historyJson)
    } catch {
      return res.status(500).json({ error: 'Corrupted history data' })
    }
    res.json(history)
  } catch (error) {
    console.error('Error loading history:', error)
    res.status(500).json({ error: 'Failed to load history' })
  }
})

// Save history for a scene
router.post('/:id/history', async (req, res) => {
  try {
    const { id } = req.params
    const { records, currentIndex } = req.body
    const sceneFolder = `${(req.params as Record<string, string>).workspace}/${id}`

    await save(
      `${sceneFolder}/history.json`,
      JSON.stringify({ records, currentIndex }, null, 2)
    )

    res.json({ success: true })
  } catch (error) {
    console.error('Error saving history:', error)
    res.status(500).json({ error: 'Failed to save history' })
  }
})

export default router
