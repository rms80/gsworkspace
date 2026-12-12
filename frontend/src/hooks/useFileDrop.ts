import { useCallback, useEffect, useRef } from 'react'
import { v4 as uuidv4 } from 'uuid'
import { uploadImage, getImageDimensions } from '../api/images'
import { readFileAsDataUrl } from '../utils/fileRead'
import { uploadPdf, uploadPdfThumbnail } from '../api/pdfs'
import { uploadTextFile } from '../api/textfiles'
import { renderPdfPageToDataUrl } from '../utils/pdfThumbnail'
import { isVideoFile } from '../api/videos'
import { isModel3DFile, uploadModel3D, getModel3DFormat } from '../api/models3d'
import { isSplatFile, uploadSplat } from '../api/splats'
import { PDF_MINIMIZED_HEIGHT, MODEL3D_DEFAULT_WIDTH, MODEL3D_DEFAULT_HEIGHT, SPLAT_DEFAULT_WIDTH, SPLAT_DEFAULT_HEIGHT, getTextFileFormat, TEXT_FILE_EXTENSION_PATTERN } from '../constants/canvas'
import { ACTIVE_WORKSPACE } from '../api/workspace'

interface FileDropContext {
  activeSceneId: string | null
  isOffline: boolean
  startOperation: () => void
  endOperation: () => void
  addImageAt: (id: string, x: number, y: number, src: string, w: number, h: number, name?: string, ow?: number, oh?: number, fileSize?: number) => void
  handleUploadVideoAt: (file: File, x: number, y: number) => void
  addPdfAt: (id: string, x: number, y: number, src: string, w: number, h: number, name?: string, fileSize?: number, thumbnailSrc?: string) => void
  addTextFileAt: (id: string, x: number, y: number, src: string, w: number, h: number, name?: string, fileSize?: number, fileFormat?: string) => void
  addModel3DAt: (id: string, x: number, y: number, src: string, w: number, h: number, name?: string, fileSize?: number, format?: string) => void
  addSplatAt: (id: string, x: number, y: number, src: string, w: number, h: number, name?: string, fileSize?: number, format?: string) => void
}

export function useFileDrop({
  activeSceneId, isOffline, startOperation, endOperation,
  addImageAt, handleUploadVideoAt, addPdfAt, addTextFileAt, addModel3DAt, addSplatAt,
}: FileDropContext) {
  const pendingDropFilesRef = useRef<File[]>([])

  // Process pending drop files when a scene becomes active
  useEffect(() => {
    if (!activeSceneId || pendingDropFilesRef.current.length === 0) return

    const files = pendingDropFilesRef.current
    pendingDropFilesRef.current = []

    // Process each file
    const processFiles = async () => {
      let offsetIndex = 0
      const centerX = 400
      const centerY = 300

      for (const file of files) {
        if (file.type.startsWith('image/')) {
          const x = centerX + offsetIndex * 20
          const y = centerY + offsetIndex * 20
          offsetIndex++
          void (async () => {
            let dims: { width: number; height: number }
            try {
              dims = await getImageDimensions(file)
            } catch (err) {
              console.error('Failed to read image:', err)
              return
            }
            // Scale down large images
            const maxDim = 800
            let width = dims.width
            let height = dims.height
            if (width > maxDim || height > maxDim) {
              const scale = maxDim / Math.max(width, height)
              width = Math.round(width * scale)
              height = Math.round(height * scale)
            }
            const name = file.name.replace(/\.[^/.]+$/, '')

            // Generate item ID upfront so it matches the uploaded file
            const itemId = uuidv4()

            try {
              startOperation()
              const s3Url = await uploadImage(file, activeSceneId!, itemId, file.name || `dropped-${Date.now()}.png`)
              endOperation()
              addImageAt(itemId, x, y, s3Url, width, height, name, dims.width, dims.height, file.size)
            } catch (err) {
              endOperation()
              console.error('Failed to upload image:', err)
              try {
                addImageAt(itemId, x, y, await readFileAsDataUrl(file), width, height, name, dims.width, dims.height, file.size)
              } catch (readErr) {
                console.error('Failed to read image:', readErr)
              }
            }
          })()
        } else if (isVideoFile(file)) {
          // Delegate to handleUploadVideoAt which handles placeholders
          handleUploadVideoAt(file, centerX + offsetIndex * 20, centerY + offsetIndex * 20)
          offsetIndex++
        } else if (file.type === 'application/pdf') {
          const x = centerX + offsetIndex * 20
          const y = centerY + offsetIndex * 20
          offsetIndex++
          void (async () => {
            const name = file.name.replace(/\.[^/.]+$/, '')
            const itemId = uuidv4()
            try {
              startOperation()
              const s3Url = await uploadPdf(file, activeSceneId!, itemId, file.name || `document-${Date.now()}.pdf`)
              let thumbnailSrc: string | undefined
              try {
                const proxyUrl = `/api/w/${ACTIVE_WORKSPACE}/scenes/${activeSceneId}/content-data?contentId=${itemId}&contentType=pdf`
                const thumb = await renderPdfPageToDataUrl(proxyUrl, 1, PDF_MINIMIZED_HEIGHT * 4)
                thumbnailSrc = await uploadPdfThumbnail(thumb.dataUrl, activeSceneId!, itemId)
              } catch (thumbErr) {
                console.error('Failed to generate/upload PDF thumbnail:', thumbErr)
              }
              endOperation()
              addPdfAt(itemId, x, y, s3Url, 600, 700, name, file.size, thumbnailSrc)
            } catch (err) {
              endOperation()
              console.error('Failed to upload PDF:', err)
              try {
                addPdfAt(itemId, x, y, await readFileAsDataUrl(file), 600, 700, name, file.size)
              } catch (readErr) {
                console.error('Failed to read PDF:', readErr)
              }
            }
          })()
        } else if (isModel3DFile(file)) {
          const itemId = uuidv4()
          const fileName = file.name
          const fileSize = file.size
          const format = getModel3DFormat(fileName)
          const name = fileName.replace(/\.[^/.]+$/, '')
          try {
            startOperation()
            const result = await uploadModel3D(file, activeSceneId!, itemId)
            endOperation()
            addModel3DAt(itemId, centerX + offsetIndex * 20, centerY + offsetIndex * 20,
              result.url, MODEL3D_DEFAULT_WIDTH, MODEL3D_DEFAULT_HEIGHT, name, fileSize, format)
          } catch (err) {
            endOperation()
            console.error('Failed to upload 3D model:', err)
          }
          offsetIndex++
        } else if (isSplatFile(file)) {
          const itemId = uuidv4()
          const fileName = file.name
          const fileSize = file.size
          const name = fileName.replace(/\.[^/.]+$/, '')
          try {
            startOperation()
            const result = await uploadSplat(file, activeSceneId!, itemId)
            endOperation()
            addSplatAt(itemId, centerX + offsetIndex * 20, centerY + offsetIndex * 20,
              result.url, SPLAT_DEFAULT_WIDTH, SPLAT_DEFAULT_HEIGHT, name, fileSize, result.format)
          } catch (err) {
            endOperation()
            console.error('Failed to upload splat:', err)
          }
          offsetIndex++
        } else if (file.type === 'text/plain' || file.type === 'text/csv' || TEXT_FILE_EXTENSION_PATTERN.test(file.name)) {
          const x = centerX + offsetIndex * 20
          const y = centerY + offsetIndex * 20
          offsetIndex++
          void (async () => {
            const fileFormat = getTextFileFormat(file.name) || 'txt'
            const name = file.name
            const itemId = uuidv4()
            try {
              startOperation()
              const s3Url = await uploadTextFile(file, activeSceneId!, itemId, file.name || `document-${Date.now()}.${fileFormat}`, fileFormat)
              endOperation()
              addTextFileAt(itemId, x, y, s3Url, 600, 500, name, file.size, fileFormat)
            } catch (err) {
              endOperation()
              console.error('Failed to upload text file:', err)
              try {
                addTextFileAt(itemId, x, y, await readFileAsDataUrl(file), 600, 500, name, file.size, fileFormat)
              } catch (readErr) {
                console.error('Failed to read text file:', readErr)
              }
            }
          })()
        }
      }
    }

    processFiles()
  }, [activeSceneId, isOffline, startOperation, endOperation, addImageAt, handleUploadVideoAt, addPdfAt, addTextFileAt, addModel3DAt, addSplatAt])

  const handleEmptyStateDrop = useCallback((e: React.DragEvent, addScene: () => Promise<void>) => {
    e.preventDefault()
    const files = Array.from(e.dataTransfer.files)
    const mediaFiles = files.filter(f => f.type.startsWith('image/') || isVideoFile(f) || isModel3DFile(f) || isSplatFile(f))
    if (mediaFiles.length === 0) return

    // Store files and create a new scene
    pendingDropFilesRef.current = mediaFiles
    addScene()
  }, [])

  return { handleEmptyStateDrop }
}
