import { useState, useCallback } from 'react'
import { v4 as uuidv4 } from 'uuid'
import { uploadImage, getImageDimensions } from '../api/images'
import { readFileAsDataUrl } from '../utils/fileRead'
import { uploadVideo, getVideoDimensionsSafe, getVideoDimensionsFromUrl } from '../api/videos'
import { uploadPdf, uploadPdfThumbnail } from '../api/pdfs'
import { uploadTextFile } from '../api/textfiles'
import { uploadModel3D, getModel3DFormat } from '../api/models3d'
import { uploadSplat } from '../api/splats'
import { renderPdfPageToDataUrl } from '../utils/pdfThumbnail'
import { PDF_MINIMIZED_HEIGHT, MODEL3D_DEFAULT_WIDTH, MODEL3D_DEFAULT_HEIGHT, SPLAT_DEFAULT_WIDTH, SPLAT_DEFAULT_HEIGHT, getTextFileFormat } from '../constants/canvas'
import { ACTIVE_WORKSPACE } from '../api/workspace'

export type VideoPlaceholder = {
  id: string
  x: number
  y: number
  width: number
  height: number
  name: string
  /** Percent of the file sent so far; at 100 the server is storing (or transcoding) it */
  progress?: number
  /** Percent of the transcode done, once the server is transcoding it */
  processing?: number
}

interface UseItemUploadDeps {
  activeSceneId: string | null
  isOffline: boolean
  startOperation: () => void
  endOperation: () => void
  addImageItem: (id: string, src: string, width: number, height: number) => void
  addVideoItem: (id: string, src: string, width: number, height: number, name?: string, fileSize?: number) => void
  addVideoAt: (id: string, x: number, y: number, src: string, width: number, height: number, name?: string, fileSize?: number, originalWidth?: number, originalHeight?: number) => void
  addPdfAt: (id: string, x: number, y: number, src: string, width: number, height: number, name?: string, fileSize?: number, thumbnailSrc?: string) => void
  addTextFileAt: (id: string, x: number, y: number, src: string, width: number, height: number, name?: string, fileSize?: number, fileFormat?: string) => void
  addModel3DAt: (id: string, x: number, y: number, src: string, width: number, height: number, name?: string, fileSize?: number, format?: string) => void
  addSplatAt: (id: string, x: number, y: number, src: string, width: number, height: number, name?: string, fileSize?: number, format?: string) => void
}

export function useItemUpload(deps: UseItemUploadDeps) {
  const {
    activeSceneId, isOffline, startOperation, endOperation,
    addImageItem, addVideoItem, addVideoAt, addPdfAt, addTextFileAt, addModel3DAt, addSplatAt,
  } = deps

  const [videoPlaceholders, setVideoPlaceholders] = useState<VideoPlaceholder[]>([])

  // Reports a video upload's progress on its placeholder: the upload, or then the transcode
  const placeholderReporter = useCallback((itemId: string, field: 'progress' | 'processing') => {
    let lastPercent = -1
    return (fraction: number) => {
      const percent = Math.floor(fraction * 100)
      if (percent === lastPercent) return
      lastPercent = percent
      setVideoPlaceholders(prev => prev.map(p => (p.id === itemId ? { ...p, [field]: percent } : p)))
    }
  }, [])
  const placeholderProgress = useCallback((itemId: string) => placeholderReporter(itemId, 'progress'), [placeholderReporter])
  const placeholderProcessing = useCallback((itemId: string) => placeholderReporter(itemId, 'processing'), [placeholderReporter])

  const handleAddImage = useCallback(async (file: File) => {
    if (!activeSceneId) return

    // Generate item ID upfront so it matches the uploaded file
    const itemId = uuidv4()

    let dims: { width: number; height: number }
    try {
      dims = await getImageDimensions(file)
    } catch (err) {
      console.error('Failed to read image:', err)
      return
    }
    try {
      startOperation()
      const s3Url = await uploadImage(file, activeSceneId, itemId, file.name || 'image.png')
      endOperation()
      addImageItem(itemId, s3Url, dims.width, dims.height)
    } catch (err) {
      endOperation()
      console.error('Failed to upload image:', err)
      // Fall back to data URL
      try {
        addImageItem(itemId, await readFileAsDataUrl(file), dims.width, dims.height)
      } catch (readErr) {
        console.error('Failed to read image:', readErr)
      }
    }
  }, [activeSceneId, addImageItem, startOperation, endOperation])

  const handleAddVideo = useCallback(async (file: File) => {
    try {
      // Try to get dimensions client-side (fails for non-browser-native formats like MKV)
      let dimensions = await getVideoDimensionsSafe(file)

      if (!dimensions && isOffline) {
        alert('This video format is not supported in offline mode. Please use MP4 or WebM.')
        return
      }

      // Generate item ID upfront so it matches the uploaded file
      const itemId = uuidv4()

      // Show placeholder while uploading (assume 1920x1280, scaled to 640x427)
      const placeholderW = 640
      const placeholderH = 427
      const placeholderX = 100 + Math.random() * 200
      const placeholderY = 100 + Math.random() * 200
      const placeholderName = file.name.replace(/\.[^/.]+$/, '')
      setVideoPlaceholders(prev => [...prev, { id: itemId, x: placeholderX, y: placeholderY, width: placeholderW, height: placeholderH, name: placeholderName }])

      startOperation()
      try {
        const result = await uploadVideo(file, activeSceneId!, itemId, isOffline, false, placeholderProgress(itemId), placeholderProcessing(itemId))
        endOperation()

        // If client-side dims failed (e.g. MKV), get them from the transcoded URL
        if (!dimensions) {
          const urlDims = await getVideoDimensionsFromUrl(result.url)
          dimensions = { ...urlDims, fileSize: file.size }
        }

        const name = file.name.replace(/\.[^/.]+$/, '')
        addVideoItem(itemId, result.url, dimensions.width, dimensions.height, name, result.fileSize ?? dimensions.fileSize)
      } catch (error) {
        endOperation()
        console.error('Failed to add video:', error)
        alert('Failed to add video. Please try again.')
      } finally {
        setVideoPlaceholders(prev => prev.filter(p => p.id !== itemId))
      }
    } catch (error) {
      console.error('Failed to add video:', error)
      alert('Failed to add video. Please try again.')
    }
  }, [isOffline, activeSceneId, addVideoItem, startOperation, endOperation, placeholderProgress, placeholderProcessing])

  const handleAddTextFile = useCallback(async (file: File) => {
    if (!activeSceneId) return

    const itemId = uuidv4()
    const name = file.name
    const fileSize = file.size
    const fileFormat = getTextFileFormat(file.name) || 'txt'
    const x = 400 + Math.random() * 200
    const y = 300 + Math.random() * 200
    try {
      startOperation()
      const s3Url = await uploadTextFile(file, activeSceneId, itemId, file.name || `document-${Date.now()}.${fileFormat}`, fileFormat)
      endOperation()
      addTextFileAt(itemId, x, y, s3Url, 600, 500, name, fileSize, fileFormat)
    } catch (err) {
      endOperation()
      console.error('Failed to upload text file:', err)
      try {
        addTextFileAt(itemId, x, y, await readFileAsDataUrl(file), 600, 500, name, fileSize, fileFormat)
      } catch (readErr) {
        console.error('Failed to read text file:', readErr)
      }
    }
  }, [activeSceneId, addTextFileAt, startOperation, endOperation])

  const handleAddPdf = useCallback(async (file: File) => {
    if (!activeSceneId) return

    const itemId = uuidv4()
    const name = file.name.replace(/\.[^/.]+$/, '')
    const fileSize = file.size
    const x = 400 + Math.random() * 200
    const y = 300 + Math.random() * 200
    try {
      startOperation()
      const s3Url = await uploadPdf(file, activeSceneId, itemId, file.name || 'document.pdf')
      // Generate and upload thumbnail via content-data proxy (avoids CORS with S3)
      let thumbnailSrc: string | undefined
      try {
        const proxyUrl = `/api/w/${ACTIVE_WORKSPACE}/scenes/${activeSceneId}/content-data?contentId=${itemId}&contentType=pdf`
        const thumb = await renderPdfPageToDataUrl(proxyUrl, 1, PDF_MINIMIZED_HEIGHT * 4)
        thumbnailSrc = await uploadPdfThumbnail(thumb.dataUrl, activeSceneId, itemId)
      } catch (thumbErr) {
        console.error('Failed to generate/upload PDF thumbnail:', thumbErr)
      }
      endOperation()
      addPdfAt(itemId, x, y, s3Url, 600, 700, name, fileSize, thumbnailSrc)
    } catch (err) {
      endOperation()
      console.error('Failed to upload PDF:', err)
      try {
        addPdfAt(itemId, x, y, await readFileAsDataUrl(file), 600, 700, name, fileSize)
      } catch (readErr) {
        console.error('Failed to read PDF:', readErr)
      }
    }
  }, [activeSceneId, addPdfAt, startOperation, endOperation])

  const handleAddModel3D = useCallback(async (file: File) => {
    if (!activeSceneId) return

    const itemId = uuidv4()
    const name = file.name.replace(/\.[^/.]+$/, '')
    const fileSize = file.size
    const format = getModel3DFormat(file.name)

    try {
      startOperation()
      const result = await uploadModel3D(file, activeSceneId, itemId)
      endOperation()
      addModel3DAt(itemId, 400 + Math.random() * 200, 300 + Math.random() * 200,
        result.url, MODEL3D_DEFAULT_WIDTH, MODEL3D_DEFAULT_HEIGHT, name, fileSize, format)
    } catch (err) {
      endOperation()
      console.error('Failed to upload 3D model:', err)
    }
  }, [activeSceneId, addModel3DAt, startOperation, endOperation])

  const handleAddSplat = useCallback(async (file: File) => {
    if (!activeSceneId) return

    const itemId = uuidv4()
    const name = file.name.replace(/\.[^/.]+$/, '')
    const fileSize = file.size

    try {
      startOperation()
      const result = await uploadSplat(file, activeSceneId, itemId)
      endOperation()
      addSplatAt(itemId, 400 + Math.random() * 200, 300 + Math.random() * 200,
        result.url, SPLAT_DEFAULT_WIDTH, SPLAT_DEFAULT_HEIGHT, name, fileSize, result.format)
    } catch (err) {
      endOperation()
      console.error('Failed to upload splat:', err)
    }
  }, [activeSceneId, addSplatAt, startOperation, endOperation])

  // Upload a video at a specific canvas position (called by InfiniteCanvas drop handler)
  const handleUploadVideoAt = useCallback(async (file: File, x: number, y: number) => {
    try {
      let dimensions = await getVideoDimensionsSafe(file)

      if (!dimensions && isOffline) {
        console.warn('Skipping unsupported video format in offline mode:', file.name)
        return
      }

      // Generate item ID upfront so it matches the uploaded file
      const itemId = uuidv4()

      // Show placeholder while uploading (assume 1920x1280, scaled to 640x427)
      const placeholderW = 640
      const placeholderH = 427
      const placeholderName = file.name.replace(/\.[^/.]+$/, '')
      setVideoPlaceholders(prev => [...prev, { id: itemId, x: x - placeholderW / 2, y, width: placeholderW, height: placeholderH, name: placeholderName }])

      startOperation()
      try {
        const result = await uploadVideo(file, activeSceneId!, itemId, isOffline, false, placeholderProgress(itemId), placeholderProcessing(itemId))
        endOperation()

        if (!dimensions) {
          const urlDims = await getVideoDimensionsFromUrl(result.url)
          dimensions = { ...urlDims, fileSize: file.size }
        }

        const name = file.name.replace(/\.[^/.]+$/, '')
        addVideoAt(itemId, x, y, result.url, dimensions.width, dimensions.height, name, result.fileSize ?? dimensions.fileSize)
      } catch (err) {
        console.error('Video upload failed:', file.name, err)
        endOperation()
      } finally {
        setVideoPlaceholders(prev => prev.filter(p => p.id !== itemId))
      }
    } catch (error) {
      console.error('Failed to process video:', error)
    }
  }, [isOffline, activeSceneId, addVideoAt, startOperation, endOperation, placeholderProgress, placeholderProcessing])

  return {
    videoPlaceholders,
    handleAddImage,
    handleAddVideo,
    handleAddPdf,
    handleAddTextFile,
    handleAddModel3D,
    handleAddSplat,
    handleUploadVideoAt,
  }
}
