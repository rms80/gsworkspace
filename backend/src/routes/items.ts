import { Router } from 'express'
import { save, saveFile, openAsFile, loadAsBuffer, getPublicUrl, list, del, getUploadTempDir, tempFilePath, LocalFile } from '../services/storage.js'
import { applyVideoEdits, probeVideo, parseTimer, parseRetime, reportProgress, ProgressCallback } from '../services/videoProcessing.js'
import { progressReporter } from '../middleware/keepAlive.js'
import { encodeH264 } from '../services/videoEncoder.js'
import { v4 as uuidv4, validate as uuidValidate } from 'uuid'
import sharp from 'sharp'
import ffmpeg from 'fluent-ffmpeg'
import ffmpegStatic from 'ffmpeg-static'
import ffprobeStatic from 'ffprobe-static'
import multer from 'multer'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'

// Configure ffmpeg/ffprobe to use the bundled binaries
if (ffmpegStatic) {
  ffmpeg.setFfmpegPath(ffmpegStatic)
}
if (ffprobeStatic?.path) {
  ffmpeg.setFfprobePath(ffprobeStatic.path)
}

// MIME types for text file formats
const TEXT_FILE_MIME_TYPES: Record<string, string> = {
  txt: 'text/plain', csv: 'text/csv', js: 'text/javascript', ts: 'text/typescript',
  tsx: 'text/typescript', cs: 'text/plain', cpp: 'text/plain', h: 'text/plain',
  c: 'text/plain', json: 'application/json', py: 'text/x-python',
  md: 'text/markdown', sh: 'text/x-shellscript', log: 'text/plain', ini: 'text/plain',
}

// Uploaded videos are stored as MP4: every other format is transcoded, and so is an MP4 larger
// than this (to bring big camera/screen recordings down to a size that's practical to play and edit)
const MP4_TRANSCODE_THRESHOLD_BYTES = 50 * 1024 * 1024

/**
 * Transcode a video file to MP4 (H.264/AAC) with faststart for streaming.
 */
async function transcodeToMp4(inputPath: string, outputPath: string, onProgress?: ProgressCallback): Promise<void> {
  // Progress is measured against the video's length; without one there's just none to report
  const duration = onProgress ? await probeVideo(inputPath).then((probe) => probe.duration, () => 0) : 0
  return encodeH264('standard', (videoOptions) => new Promise<void>((resolve, reject) => {
    const cmd = ffmpeg(inputPath)
    reportProgress(cmd, duration, onProgress)
    cmd
      .outputOptions([
        ...videoOptions,
        '-c:a', 'aac', '-b:a', '128k',
        '-movflags', '+faststart',
      ])
      .output(outputPath)
      .on('end', () => resolve())
      .on('error', (err) => reject(err))
      .run()
  }))
}

// Multipart uploads are written straight to a temp file as they arrive, never held in memory, so
// there is no size limit: a file is then moved (or streamed) into storage with saveFile
const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      try {
        cb(null, getUploadTempDir())
      } catch (error) {
        cb(error as Error, '')
      }
    },
    filename: (_req, _file, cb) => cb(null, `upload-${uuidv4()}`),
  }),
})

/** Deletes temp files that weren't moved into storage (saveFile takes the ones it saves) */
function removeTempFiles(...paths: Array<string | undefined>) {
  for (const p of paths) {
    if (!p) continue
    // Retried: on Windows a file can stay locked for a moment after the ffmpeg writing it is killed
    try { fs.rmSync(p, { force: true, maxRetries: 10, retryDelay: 100 }) } catch { /* ignore */ }
  }
}

/** The lower-case extension of a filename, or the fallback if it has none */
function extensionOf(filename: unknown, fallback: string): string {
  let ext = fallback
  if (typeof filename === 'string') {
    const dotIndex = filename.lastIndexOf('.')
    if (dotIndex >= 0) ext = filename.slice(dotIndex + 1).toLowerCase()
  }
  // Sanitize extension: strip any path separators
  return ext.replace(/[/\\]/g, '')
}

// Multipart form fields arrive as strings
const isTrue = (value: unknown) => value === true || value === 'true'

const router = Router({ mergeParams: true })

// Upload image: multipart/form-data with the image as `file` (any size), or JSON with it as a
// data URL in `imageData`
router.post('/upload-image', upload.single('file'), async (req, res) => {
  try {
    const { imageData, sceneId, itemId, filename } = req.body
    const isCrop = isTrue(req.body.isCrop)
    if (!sceneId || !itemId) {
      return res.status(400).json({ error: 'sceneId and itemId are required' })
    }
    if (!uuidValidate(sceneId) || !uuidValidate(itemId)) {
      return res.status(400).json({ error: 'Invalid scene ID or item ID format' })
    }

    // Determine file extension from filename or default to png
    const ext = extensionOf(filename || req.file?.originalname, 'png')

    // Save directly to scene folder with itemId
    const sceneFolder = `${(req.params as Record<string, string>).workspace}/${sceneId}`
    // When isCrop, write to the .crop.<ext> file the rest of the server expects
    // (crop-image produces this same naming).
    const key = isCrop
      ? `${sceneFolder}/${itemId}.crop.${ext}`
      : `${sceneFolder}/${itemId}.${ext}`

    if (req.file) {
      await saveFile(key, req.file.path, `image/${ext}`)
    } else {
      if (typeof imageData !== 'string') {
        return res.status(400).json({ error: 'No image provided' })
      }
      // Strip the `data:...;base64,` prefix leniently — some clients may not
      // know the exact MIME type (e.g. blobs extracted from a zip).
      const base64Data = imageData.replace(/^data:[^,]*;base64,/, '')
      await save(key, Buffer.from(base64Data, 'base64'), `image/${ext}`)
    }

    // Return the appropriate URL based on storage mode
    const url = getPublicUrl(key)

    res.json({ success: true, url })
  } catch (error) {
    console.error('Error uploading image:', error)
    res.status(500).json({ error: 'Failed to upload image' })
  } finally {
    removeTempFiles(req.file?.path)
  }
})

// Upload PDF: multipart/form-data with the PDF as `file` (any size), or JSON with it as a data URL
// in `pdfData`
router.post('/upload-pdf', upload.single('file'), async (req, res) => {
  try {
    const { pdfData, sceneId, itemId } = req.body
    if (!sceneId || !itemId) {
      return res.status(400).json({ error: 'sceneId and itemId are required' })
    }
    if (!uuidValidate(sceneId) || !uuidValidate(itemId)) {
      return res.status(400).json({ error: 'Invalid scene ID or item ID format' })
    }

    const sceneFolder = `${(req.params as Record<string, string>).workspace}/${sceneId}`
    const key = `${sceneFolder}/${itemId}.pdf`

    if (req.file) {
      await saveFile(key, req.file.path, 'application/pdf')
    } else {
      if (typeof pdfData !== 'string') {
        return res.status(400).json({ error: 'No PDF provided' })
      }
      const base64Data = pdfData.replace(/^data:[^,]*;base64,/, '')
      await save(key, Buffer.from(base64Data, 'base64'), 'application/pdf')
    }

    const url = getPublicUrl(key)
    res.json({ success: true, url })
  } catch (error) {
    console.error('Error uploading PDF:', error)
    res.status(500).json({ error: 'Failed to upload PDF' })
  } finally {
    removeTempFiles(req.file?.path)
  }
})

// Upload text file (.txt, .csv, .js, .json, .py, .md, etc.): multipart/form-data with it as `file`
// (any size), or JSON with it as a data URL in `textData`
router.post('/upload-textfile', upload.single('file'), async (req, res) => {
  try {
    const { textData, sceneId, itemId, fileFormat } = req.body
    if (!sceneId || !itemId) {
      return res.status(400).json({ error: 'sceneId and itemId are required' })
    }
    if (!uuidValidate(sceneId) || !uuidValidate(itemId)) {
      return res.status(400).json({ error: 'Invalid scene ID or item ID format' })
    }

    const ext = extensionOf(`.${fileFormat || 'txt'}`, 'txt')
    const sceneFolder = `${(req.params as Record<string, string>).workspace}/${sceneId}`
    const key = `${sceneFolder}/${itemId}.${ext}`

    const contentType = TEXT_FILE_MIME_TYPES[ext] || 'text/plain'
    if (req.file) {
      await saveFile(key, req.file.path, contentType)
    } else {
      if (typeof textData !== 'string') {
        return res.status(400).json({ error: 'No text file provided' })
      }
      const base64Data = textData.replace(/^data:[^,]*;base64,/, '')
      await save(key, Buffer.from(base64Data, 'base64'), contentType)
    }

    const url = getPublicUrl(key)
    res.json({ success: true, url })
  } catch (error) {
    console.error('Error uploading text file:', error)
    res.status(500).json({ error: 'Failed to upload text file' })
  } finally {
    removeTempFiles(req.file?.path)
  }
})

// Upload PDF thumbnail: multipart/form-data with the PNG as `file`, or JSON with it as a data URL
// in `imageData`
router.post('/upload-pdf-thumbnail', upload.single('file'), async (req, res) => {
  try {
    const { imageData, sceneId, itemId } = req.body
    if (!sceneId || !itemId) {
      return res.status(400).json({ error: 'sceneId and itemId are required' })
    }
    if (!uuidValidate(sceneId) || !uuidValidate(itemId)) {
      return res.status(400).json({ error: 'Invalid scene ID or item ID format' })
    }

    const sceneFolder = `${(req.params as Record<string, string>).workspace}/${sceneId}`
    const key = `${sceneFolder}/${itemId}.thumb.png`

    if (req.file) {
      await saveFile(key, req.file.path, 'image/png')
    } else {
      if (typeof imageData !== 'string') {
        return res.status(400).json({ error: 'No thumbnail provided' })
      }
      const base64Data = imageData.replace(/^data:[^,]*;base64,/, '')
      await save(key, Buffer.from(base64Data, 'base64'), 'image/png')
    }

    const url = getPublicUrl(key)
    res.json({ success: true, url })
  } catch (error) {
    console.error('Error uploading PDF thumbnail:', error)
    res.status(500).json({ error: 'Failed to upload PDF thumbnail' })
  } finally {
    removeTempFiles(req.file?.path)
  }
})

// Upload video (multipart/form-data, any size) — transcodes everything but small MP4s to MP4.
// The upload is on disk throughout: it's transcoded file to file and moved into storage.
router.post('/upload-video', upload.single('video'), async (req, res) => {
  const file = req.file
  // Where a transcode is written, beside the upload
  const outputPath = file ? `${file.path}-transcoded.mp4` : undefined

  try {
    if (!file || !outputPath) {
      return res.status(400).json({ error: 'No video file provided' })
    }

    // Use client-provided sceneId and itemId to save directly to scene folder
    const sceneId = req.body.sceneId
    const itemId = req.body.itemId
    if (!sceneId || !itemId) {
      return res.status(400).json({ error: 'sceneId and itemId are required' })
    }
    if (!uuidValidate(sceneId) || !uuidValidate(itemId)) {
      return res.status(400).json({ error: 'Invalid scene ID or item ID format' })
    }
    const isCrop = isTrue(req.body.isCrop)

    const sceneFolder = `${(req.params as Record<string, string>).workspace}/${sceneId}`
    const filename = file.originalname
    const ext = extensionOf(filename, 'mp4')

    // crop-video always outputs .crop.mp4, so the crop slot is always mp4 and
    // never needs transcoding on upload.
    const needsTranscode = !isCrop && (ext !== 'mp4' || file.size > MP4_TRANSCODE_THRESHOLD_BYTES)

    if (needsTranscode) {
      console.log(`Transcoding video (${ext} -> mp4): ${filename}, size: ${file.size} bytes`)
      await transcodeToMp4(file.path, outputPath, progressReporter(res))
      const transcodedSize = fs.statSync(outputPath).size

      // An MP4 is only re-encoded to make it smaller: if that didn't work (it was already well
      // compressed), keep the original
      const keepOriginal = ext === 'mp4' && transcodedSize >= file.size
      const fileSize = keepOriginal ? file.size : transcodedSize

      // Save directly to scene folder with itemId
      const key = `${sceneFolder}/${itemId}.mp4`
      await saveFile(key, keepOriginal ? file.path : outputPath, 'video/mp4')
      console.log(keepOriginal
        ? `Video uploaded as-is (transcoding didn't shrink it: ${transcodedSize} bytes): ${key}, size: ${fileSize} bytes`
        : `Video transcoded and uploaded: ${key}, size: ${fileSize} bytes`)

      const url = getPublicUrl(key)
      res.json({ success: true, url, transcoded: !keepOriginal, fileSize })
    } else {
      // A small MP4 (or pre-rendered crop) — save as-is
      const contentType = file.mimetype
      const cropExt = isCrop ? 'mp4' : ext
      const key = isCrop
        ? `${sceneFolder}/${itemId}.crop.${cropExt}`
        : `${sceneFolder}/${itemId}.${ext}`

      console.log(`Uploading video: ${key}, size: ${file.size} bytes`)
      await saveFile(key, file.path, contentType || 'video/mp4')
      console.log(`Video uploaded successfully: ${key}`)

      const url = getPublicUrl(key)
      res.json({ success: true, url, fileSize: file.size })
    }
  } catch (error) {
    console.error('Error uploading video:', error)
    res.status(500).json({ error: 'Failed to upload video' })
  } finally {
    removeTempFiles(file?.path, outputPath)
  }
})

// MIME types for 3D model formats
const MODEL3D_MIME_TYPES: Record<string, string> = {
  glb: 'model/gltf-binary',
  gltf: 'model/gltf+json',
  obj: 'text/plain',
  stl: 'model/stl',
  fbx: 'application/octet-stream',
}

// Upload 3D model (multipart/form-data, any size) — stored as-is, no transcoding
router.post('/upload-model3d', upload.single('model'), async (req, res) => {
  try {
    const file = req.file
    if (!file) {
      return res.status(400).json({ error: 'No model file provided' })
    }

    const sceneId = req.body.sceneId
    const itemId = req.body.itemId
    if (!sceneId || !itemId) {
      return res.status(400).json({ error: 'sceneId and itemId are required' })
    }
    if (!uuidValidate(sceneId) || !uuidValidate(itemId)) {
      return res.status(400).json({ error: 'Invalid scene ID or item ID format' })
    }

    const sceneFolder = `${(req.params as Record<string, string>).workspace}/${sceneId}`
    const filename = file.originalname

    const ext = extensionOf(filename, 'glb')

    const key = `${sceneFolder}/${itemId}.${ext}`
    const contentType = MODEL3D_MIME_TYPES[ext] || 'application/octet-stream'

    console.log(`Uploading 3D model: ${key}, size: ${file.size} bytes`)
    await saveFile(key, file.path, contentType)
    console.log(`3D model uploaded successfully: ${key}`)

    const url = getPublicUrl(key)
    res.json({ success: true, url })
  } catch (error) {
    console.error('Error uploading 3D model:', error)
    res.status(500).json({ error: 'Failed to upload 3D model' })
  } finally {
    removeTempFiles(req.file?.path)
  }
})

// MIME types for Gaussian splat formats
const SPLAT_MIME_TYPES: Record<string, string> = {
  splat: 'application/octet-stream',
  ksplat: 'application/octet-stream',
  ply: 'application/octet-stream',
}

// Upload Gaussian splat (multipart/form-data, any size) — stored as-is
router.post('/upload-splat', upload.single('splat'), async (req, res) => {
  try {
    const file = req.file
    if (!file) {
      return res.status(400).json({ error: 'No splat file provided' })
    }

    const sceneId = req.body.sceneId
    const itemId = req.body.itemId
    if (!sceneId || !itemId) {
      return res.status(400).json({ error: 'sceneId and itemId are required' })
    }
    if (!uuidValidate(sceneId) || !uuidValidate(itemId)) {
      return res.status(400).json({ error: 'Invalid scene ID or item ID format' })
    }

    const sceneFolder = `${(req.params as Record<string, string>).workspace}/${sceneId}`
    const filename = file.originalname

    const ext = extensionOf(filename, 'splat')

    const key = `${sceneFolder}/${itemId}.${ext}`
    const contentType = SPLAT_MIME_TYPES[ext] || 'application/octet-stream'

    console.log(`Uploading splat: ${key}, size: ${file.size} bytes`)
    await saveFile(key, file.path, contentType)
    console.log(`Splat uploaded successfully: ${key}`)

    const url = getPublicUrl(key)
    res.json({ success: true, url })
  } catch (error) {
    console.error('Error uploading splat:', error)
    res.status(500).json({ error: 'Failed to upload splat' })
  } finally {
    removeTempFiles(req.file?.path)
  }
})

interface CropRectInput {
  x: number
  y: number
  width: number
  height: number
}

/** Loads an image item's original file from its scene folder, trying common extensions. */
async function loadSourceImage(sceneFolder: string, imageId: string): Promise<{ buffer: Buffer; ext: string } | null> {
  for (const ext of ['png', 'jpg', 'jpeg', 'gif', 'webp']) {
    const buffer = await loadAsBuffer(`${sceneFolder}/${imageId}.${ext}`)
    if (buffer) return { buffer, ext }
  }
  return null
}

/**
 * Crops an image buffer. GIFs are cropped with ffmpeg (palette-preserving, keeps animation);
 * everything else is cropped with sharp and output as PNG.
 */
async function cropImageBuffer(
  buffer: Buffer,
  ext: string,
  cropRect: CropRectInput
): Promise<{ buffer: Buffer; ext: 'gif' | 'png'; contentType: string }> {
  const cropX = Math.round(cropRect.x)
  const cropY = Math.round(cropRect.y)
  const cropW = Math.round(cropRect.width)
  const cropH = Math.round(cropRect.height)

  if (ext !== 'gif') {
    const croppedBuffer = await sharp(buffer)
      .extract({ left: cropX, top: cropY, width: cropW, height: cropH })
      .png()
      .toBuffer()
    return { buffer: croppedBuffer, ext: 'png', contentType: 'image/png' }
  }

  const tempDir = os.tmpdir()
  const tempId = uuidv4()
  const gifInputPath = path.join(tempDir, `gif-crop-input-${tempId}.gif`)
  const gifOutputPath = path.join(tempDir, `gif-crop-output-${tempId}.gif`)

  try {
    fs.writeFileSync(gifInputPath, buffer)
    await new Promise<void>((resolve, reject) => {
      ffmpeg(gifInputPath)
        .complexFilter([
          `[0:v]crop=${cropW}:${cropH}:${cropX}:${cropY},split[s0][s1]`,
          '[s0]palettegen[p]',
          '[s1][p]paletteuse',
        ])
        .output(gifOutputPath)
        .on('end', () => resolve())
        .on('error', (err) => reject(err))
        .run()
    })
    return { buffer: fs.readFileSync(gifOutputPath), ext: 'gif', contentType: 'image/gif' }
  } finally {
    try { if (fs.existsSync(gifInputPath)) fs.unlinkSync(gifInputPath) } catch { /* ignore */ }
    try { if (fs.existsSync(gifOutputPath)) fs.unlinkSync(gifOutputPath) } catch { /* ignore */ }
  }
}

/**
 * Resizes an image buffer to exactly width×height. GIFs are scaled with ffmpeg (keeps animation);
 * everything else with sharp, output as PNG. `nearest` uses nearest-neighbour sampling,
 * otherwise Lanczos.
 */
async function resizeImageBuffer(
  buffer: Buffer,
  ext: string,
  width: number,
  height: number,
  nearest: boolean
): Promise<{ buffer: Buffer; ext: 'gif' | 'png'; contentType: string }> {
  if (ext !== 'gif') {
    const resized = await sharp(buffer)
      .resize(width, height, { fit: 'fill', kernel: nearest ? 'nearest' : 'lanczos3' })
      .png()
      .toBuffer()
    return { buffer: resized, ext: 'png', contentType: 'image/png' }
  }

  const tempDir = os.tmpdir()
  const tempId = uuidv4()
  const gifInputPath = path.join(tempDir, `gif-resize-input-${tempId}.gif`)
  const gifOutputPath = path.join(tempDir, `gif-resize-output-${tempId}.gif`)

  try {
    fs.writeFileSync(gifInputPath, buffer)
    await new Promise<void>((resolve, reject) => {
      ffmpeg(gifInputPath)
        .complexFilter([
          `[0:v]scale=${width}:${height}:flags=${nearest ? 'neighbor' : 'lanczos'},split[s0][s1]`,
          '[s0]palettegen[p]',
          // Nearest keeps the source colours, so dithering would only add noise
          nearest ? '[s1][p]paletteuse=dither=none' : '[s1][p]paletteuse',
        ])
        .output(gifOutputPath)
        .on('end', () => resolve())
        .on('error', (err) => reject(err))
        .run()
    })
    return { buffer: fs.readFileSync(gifOutputPath), ext: 'gif', contentType: 'image/gif' }
  } finally {
    try { if (fs.existsSync(gifInputPath)) fs.unlinkSync(gifInputPath) } catch { /* ignore */ }
    try { if (fs.existsSync(gifOutputPath)) fs.unlinkSync(gifOutputPath) } catch { /* ignore */ }
  }
}

const MAX_RESIZE_DIMENSION = 16384
const MAX_RESIZE_PIXELS = 100_000_000

function isValidCropRect(cropRect: unknown): cropRect is CropRectInput {
  if (!cropRect || typeof cropRect !== 'object') return false
  const { x, y, width, height } = cropRect as Record<string, unknown>
  return [x, y, width, height].every((v) => typeof v === 'number' && Number.isFinite(v)) &&
    (width as number) >= 1 && (height as number) >= 1
}

// Crop an image and save the cropped version
router.post('/crop-image', async (req, res) => {
  try {
    const { sceneId, imageId, cropRect } = req.body
    if (!sceneId || !imageId) {
      return res.status(400).json({ error: 'sceneId and imageId are required' })
    }
    if (!cropRect) {
      return res.status(400).json({ error: 'cropRect is required' })
    }

    // Construct the source image key from scene and image IDs
    const sceneFolder = `${(req.params as Record<string, string>).workspace}/${sceneId}`

    const source = await loadSourceImage(sceneFolder, imageId)
    if (!source) {
      return res.status(404).json({ error: 'Source image not found' })
    }

    const cropped = await cropImageBuffer(source.buffer, source.ext, cropRect)
    const outputKey = `${sceneFolder}/${imageId}.crop.${cropped.ext}`
    await save(outputKey, cropped.buffer, cropped.contentType)

    const url = getPublicUrl(outputKey)
    res.json({ success: true, url, fileSize: cropped.buffer.length })
  } catch (error) {
    console.error('Error cropping image:', error)
    res.status(500).json({ error: 'Failed to crop image' })
  }
})

// Bake an image's crop: save the cropped pixels as the original file of a new image item.
// The source image is left untouched so the pre-bake item can still be restored (undo).
router.post('/bake-crop', async (req, res) => {
  try {
    const { sceneId, imageId, newImageId, cropRect } = req.body
    if (!sceneId || !imageId || !newImageId) {
      return res.status(400).json({ error: 'sceneId, imageId and newImageId are required' })
    }
    if (!uuidValidate(sceneId) || !uuidValidate(imageId) || !uuidValidate(newImageId)) {
      return res.status(400).json({ error: 'Invalid scene ID or image ID format' })
    }
    if (!isValidCropRect(cropRect)) {
      return res.status(400).json({ error: 'A valid cropRect is required' })
    }

    const sceneFolder = `${(req.params as Record<string, string>).workspace}/${sceneId}`
    const source = await loadSourceImage(sceneFolder, imageId)
    if (!source) {
      return res.status(404).json({ error: 'Source image not found' })
    }

    const cropped = await cropImageBuffer(source.buffer, source.ext, cropRect)
    const outputKey = `${sceneFolder}/${newImageId}.${cropped.ext}`
    await save(outputKey, cropped.buffer, cropped.contentType)

    res.json({ success: true, url: getPublicUrl(outputKey), fileSize: cropped.buffer.length })
  } catch (error) {
    console.error('Error baking image crop:', error)
    res.status(500).json({ error: 'Failed to bake image crop' })
  }
})

// Resize an image to an exact resolution, saved as the original file of a new image item.
// The source image is left untouched so the pre-resize item can still be restored (undo).
router.post('/resize-image', async (req, res) => {
  try {
    const { sceneId, imageId, newImageId, width, height, nearest } = req.body
    if (!sceneId || !imageId || !newImageId) {
      return res.status(400).json({ error: 'sceneId, imageId and newImageId are required' })
    }
    if (!uuidValidate(sceneId) || !uuidValidate(imageId) || !uuidValidate(newImageId)) {
      return res.status(400).json({ error: 'Invalid scene ID or image ID format' })
    }
    if (!Number.isInteger(width) || !Number.isInteger(height) ||
        width < 1 || height < 1 || width > MAX_RESIZE_DIMENSION || height > MAX_RESIZE_DIMENSION ||
        width * height > MAX_RESIZE_PIXELS) {
      return res.status(400).json({
        error: `width and height must be whole numbers from 1 to ${MAX_RESIZE_DIMENSION}, at most ${MAX_RESIZE_PIXELS} pixels in total`,
      })
    }

    const sceneFolder = `${(req.params as Record<string, string>).workspace}/${sceneId}`
    const source = await loadSourceImage(sceneFolder, imageId)
    if (!source) {
      return res.status(404).json({ error: 'Source image not found' })
    }

    const resized = await resizeImageBuffer(source.buffer, source.ext, width, height, !!nearest)
    const outputKey = `${sceneFolder}/${newImageId}.${resized.ext}`
    await save(outputKey, resized.buffer, resized.contentType)

    res.json({ success: true, url: getPublicUrl(outputKey), fileSize: resized.buffer.length })
  } catch (error) {
    console.error('Error resizing image:', error)
    res.status(500).json({ error: 'Failed to resize image' })
  }
})

// --- Create GIF from image frames ---

const GIF_PREVIEW_PREFIX = 'temp/gif-previews/'
const GIF_PREVIEW_MAX_DIMENSION = 640
const GIF_PREVIEW_MAX_AGE_MS = 60 * 60 * 1000
const GIF_MAX_DIMENSION = 4096
const GIF_MAX_FRAMES = 500
const GIF_MIN_DELAY_MS = 20
const GIF_MAX_DELAY_MS = 60000
const GIF_PREVIEW_ID_RE = /^\d+-[0-9a-f-]{36}$/

// Prepared frames (cropped + fitted PNGs), so preview updates that only change timing are fast.
// Image files are immutable per item id, so entries never go stale. Map order gives LRU eviction.
const gifFrameCache = new Map<string, Buffer>()
const GIF_FRAME_CACHE_MAX = 64

interface GifFrameInput {
  imageId: string
  cropRect?: CropRectInput
}

/** Loads an image (first frame for animated sources), applies its crop and fits it into width×height */
async function prepareGifFrame(sceneFolder: string, frame: GifFrameInput, width: number, height: number): Promise<Buffer> {
  const cacheKey = JSON.stringify([sceneFolder, frame.imageId, frame.cropRect ?? null, width, height])
  const cached = gifFrameCache.get(cacheKey)
  if (cached) {
    gifFrameCache.delete(cacheKey)
    gifFrameCache.set(cacheKey, cached)
    return cached
  }

  const source = await loadSourceImage(sceneFolder, frame.imageId)
  if (!source) throw Object.assign(new Error(`Source image not found: ${frame.imageId}`), { status: 404 })

  let pipeline = sharp(source.buffer)
  if (frame.cropRect) {
    const { x, y, width: cw, height: ch } = frame.cropRect
    pipeline = pipeline.extract({ left: Math.round(x), top: Math.round(y), width: Math.round(cw), height: Math.round(ch) })
  }
  const buffer = await pipeline
    .resize(width, height, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .ensureAlpha()
    .png()
    .toBuffer()

  gifFrameCache.set(cacheKey, buffer)
  while (gifFrameCache.size > GIF_FRAME_CACHE_MAX) {
    gifFrameCache.delete(gifFrameCache.keys().next().value!)
  }
  return buffer
}

/** Deletes GIF previews older than GIF_PREVIEW_MAX_AGE_MS (abandoned sessions). Best effort. */
async function cleanupOldGifPreviews(): Promise<void> {
  try {
    const cutoff = Date.now() - GIF_PREVIEW_MAX_AGE_MS
    for (const key of await list(GIF_PREVIEW_PREFIX)) {
      const created = parseInt(key.slice(GIF_PREVIEW_PREFIX.length), 10)
      if (Number.isFinite(created) && created < cutoff) await del(key)
    }
  } catch (err) {
    console.error('Failed to clean up old GIF previews:', err)
  }
}

// Build an animated GIF from image items, one frame per image with its own display time.
// Frames use each image's crop and are fitted (letterboxed, transparent) into width×height.
// preview=true writes a small temporary preview (returns previewId); otherwise the GIF is saved
// as the original file of a new image item (newImageId).
router.post('/create-gif', async (req, res) => {
  try {
    const { sceneId, frames, delays, width, height, preview, newImageId } = req.body
    if (!sceneId || !uuidValidate(sceneId)) {
      return res.status(400).json({ error: 'A valid sceneId is required' })
    }
    if (!Array.isArray(frames) || frames.length === 0 || frames.length > GIF_MAX_FRAMES ||
        !frames.every((f: GifFrameInput) => f && typeof f.imageId === 'string' && uuidValidate(f.imageId) &&
          (f.cropRect === undefined || isValidCropRect(f.cropRect)))) {
      return res.status(400).json({ error: `frames must be 1 to ${GIF_MAX_FRAMES} images with valid IDs` })
    }
    if (!Array.isArray(delays) || delays.length !== frames.length ||
        !delays.every((d: unknown) => Number.isInteger(d) && (d as number) >= GIF_MIN_DELAY_MS && (d as number) <= GIF_MAX_DELAY_MS)) {
      return res.status(400).json({ error: `delays must give each frame a whole number of ms from ${GIF_MIN_DELAY_MS} to ${GIF_MAX_DELAY_MS}` })
    }
    if (!Number.isInteger(width) || !Number.isInteger(height) ||
        width < 1 || height < 1 || width > GIF_MAX_DIMENSION || height > GIF_MAX_DIMENSION) {
      return res.status(400).json({ error: `width and height must be whole numbers from 1 to ${GIF_MAX_DIMENSION}` })
    }
    if (!preview && (!newImageId || !uuidValidate(newImageId))) {
      return res.status(400).json({ error: 'A valid newImageId is required' })
    }

    // Previews are scaled down so they regenerate quickly
    const previewScale = preview ? Math.min(1, GIF_PREVIEW_MAX_DIMENSION / Math.max(width, height)) : 1
    const outW = Math.max(1, Math.round(width * previewScale))
    const outH = Math.max(1, Math.round(height * previewScale))

    const sceneFolder = `${(req.params as Record<string, string>).workspace}/${sceneId}`
    const frameBuffers = await Promise.all(
      (frames as GifFrameInput[]).map((f) => prepareGifFrame(sceneFolder, f, outW, outH))
    )
    const gif = await sharp(frameBuffers, { join: { animated: true } })
      .gif({ delay: delays, loop: 0 })
      .toBuffer()

    if (preview) {
      await cleanupOldGifPreviews()
      const previewId = `${Date.now()}-${uuidv4()}`
      const key = `${GIF_PREVIEW_PREFIX}${previewId}.gif`
      await save(key, gif, 'image/gif')
      return res.json({ success: true, url: getPublicUrl(key), previewId })
    }

    const key = `${sceneFolder}/${newImageId}.gif`
    await save(key, gif, 'image/gif')
    res.json({ success: true, url: getPublicUrl(key), width: outW, height: outH, fileSize: gif.length })
  } catch (error) {
    const status = (error as { status?: number }).status
    if (status === 404) {
      return res.status(404).json({ error: (error as Error).message })
    }
    console.error('Error creating GIF:', error)
    res.status(500).json({ error: 'Failed to create GIF' })
  }
})

// Discard a temporary GIF preview
router.post('/discard-gif-preview', async (req, res) => {
  try {
    const { previewId } = req.body
    if (typeof previewId !== 'string' || !GIF_PREVIEW_ID_RE.test(previewId)) {
      return res.status(400).json({ error: 'Invalid previewId' })
    }
    await del(`${GIF_PREVIEW_PREFIX}${previewId}.gif`)
    res.json({ success: true })
  } catch (error) {
    console.error('Error discarding GIF preview:', error)
    res.status(500).json({ error: 'Failed to discard GIF preview' })
  }
})

// Process a video (crop, speed change, trim, timer; or an adaptive retime) and save. The video is read and written as files,
// never loaded into memory, so it can be any size.
router.post('/crop-video', async (req, res) => {
  const intermediatePath = tempFilePath('video-intermediate', 'mp4')
  const outputPath = tempFilePath('video-output', 'mp4')
  let input: LocalFile | null = null
  // The client going away before the response (it cancelled) stops the render
  const cancelled = new AbortController()
  res.on('close', () => {
    if (!res.writableFinished) cancelled.abort()
  })

  try {
    const { sceneId, videoId, cropRect, speed, removeAudio, trim, extension } = req.body
    console.log('crop-video request:', { sceneId, videoId, cropRect, speed, removeAudio, trim, extension, timer: req.body.timer, retime: req.body.retime })
    if (!sceneId || !videoId) {
      return res.status(400).json({ error: 'sceneId and videoId are required' })
    }
    if (!uuidValidate(sceneId) || !uuidValidate(videoId)) {
      return res.status(400).json({ error: 'Invalid scene ID or video ID format' })
    }
    const hasTrim = trim && (trim.start > 0 || trim.end > 0)
    const timer = parseTimer(req.body.timer)
    const retime = parseRetime(req.body.retime)
    if (!cropRect && (!speed || speed === 1) && !removeAudio && !hasTrim && !timer && !retime) {
      console.log('crop-video rejected: no cropRect, speed is 1 or undefined, removeAudio is false, no trim, no timer, and no retime')
      return res.status(400).json({ error: 'cropRect, speed change, removeAudio, trim, timer, or retime is required' })
    }

    // The source video's file, from the scene and video IDs (extension defaults to mp4)
    const sourceExt = extensionOf(`.${extension || 'mp4'}`, 'mp4')
    const sceneFolder = `${(req.params as Record<string, string>).workspace}/${sceneId}`
    const sourceKey = `${sceneFolder}/${videoId}.${sourceExt}`
    input = await openAsFile(sourceKey)
    if (!input) {
      return res.status(400).json({ error: `Source video not found: ${sourceKey}` })
    }

    await applyVideoEdits(
      input.path, outputPath, intermediatePath, { cropRect, speed, removeAudio, trim, timer, retime },
      progressReporter(res), cancelled.signal
    )
    // Cancelled just as it finished: the edited file already stored is left as it was
    if (cancelled.signal.aborted) throw new Error('Cancelled')
    const fileSize = fs.statSync(outputPath).size

    // Save to storage with .crop suffix
    const outputKey = `${sceneFolder}/${videoId}.crop.mp4`
    await saveFile(outputKey, outputPath, 'video/mp4')

    res.json({ success: true, fileSize })
  } catch (error) {
    if (cancelled.signal.aborted) {
      console.log('crop-video cancelled by the client')
      return
    }
    console.error('Error processing video:', error)
    res.status(500).json({ error: 'Failed to process video' })
  } finally {
    input?.release()
    removeTempFiles(intermediatePath, outputPath)
  }
})

interface GifOptionsInput {
  fps?: number
  scale?: number
  nearest?: boolean
}

/** Validates optional video → GIF settings; returns an error message, or null when valid */
function validateGifOptions(gifOptions: GifOptionsInput | undefined): string | null {
  const fps = gifOptions?.fps
  const scale = gifOptions?.scale
  if (fps !== undefined && !(Number.isFinite(fps) && fps >= 1 && fps <= 50)) {
    return 'gifOptions.fps must be from 1 to 50'
  }
  if (scale !== undefined && !(Number.isFinite(scale) && scale >= 0.05 && scale <= 8)) {
    return 'gifOptions.scale must be from 0.05 to 8'
  }
  return null
}

/**
 * Video → GIF: palette-preserving conversion, optionally resampled to a frame rate and scaled.
 * Calls onCommand with the ffmpeg command so callers can kill it.
 */
function encodeGif(
  inputFile: string,
  outputFile: string,
  gifOptions: GifOptionsInput | undefined,
  onCommand?: (command: ffmpeg.FfmpegCommand) => void,
): Promise<void> {
  const preFilters: string[] = []
  if (gifOptions?.fps !== undefined) preFilters.push(`fps=${gifOptions.fps}`)
  const scale = gifOptions?.scale
  if (scale !== undefined && scale !== 1) {
    // Nearest-neighbour only applies when scaling up; scaling down is always smooth
    const flags = scale > 1 && gifOptions?.nearest ? 'neighbor' : 'lanczos'
    preFilters.push(`scale=w='max(1,round(iw*${scale}))':h='max(1,round(ih*${scale}))':flags=${flags}`)
  }
  return new Promise<void>((resolve, reject) => {
    const command = ffmpeg(inputFile)
      .complexFilter([
        `[0:v]${preFilters.length > 0 ? preFilters.join(',') + ',' : ''}split[s0][s1]`,
        '[s0]palettegen[p]',
        '[s1][p]paletteuse',
      ])
      .output(outputFile)
      .on('end', () => resolve())
      .on('error', (err) => reject(err))
    onCommand?.(command)
    command.run()
  })
}

// Opened video sources for Convert to GIF previews, reused while the settings change.
// Map order gives LRU eviction; entries also expire so edits made later are picked up.
// Entries are released, never deleted: with local storage the file is the stored video itself.
const GIF_PREVIEW_SOURCE_TTL_MS = 5 * 60 * 1000
const GIF_PREVIEW_SOURCE_MAX = 4
const gifPreviewSources = new Map<string, { file: string; duration: number; usedAt: number; release: () => void }>()

function pruneGifPreviewSources(): void {
  const cutoff = Date.now() - GIF_PREVIEW_SOURCE_TTL_MS
  for (const [key, source] of gifPreviewSources) {
    if (source.usedAt < cutoff || gifPreviewSources.size > GIF_PREVIEW_SOURCE_MAX) {
      try { source.release() } catch { /* ignore */ }
      gifPreviewSources.delete(key)
    }
  }
}

// Render a video → GIF conversion at full quality as a temporary preview (returns previewId).
// /commit-gif-preview then saves it as a new image item, so creating doesn't re-encode.
router.post('/video-gif-preview', async (req, res) => {
  let command: ffmpeg.FfmpegCommand | null = null
  // Stop encoding if the client gives up (settings changed, or the panel closed)
  res.on('close', () => {
    if (!res.writableFinished) command?.kill('SIGKILL')
  })
  const outputFile = path.join(os.tmpdir(), `video-gif-preview-${uuidv4()}.gif`)

  try {
    const { sceneId, itemId, isEdit, extension, gifOptions } = req.body
    if (!sceneId || !itemId || !extension) {
      return res.status(400).json({ error: 'sceneId, itemId and extension are required' })
    }
    if (!uuidValidate(sceneId) || !uuidValidate(itemId)) {
      return res.status(400).json({ error: 'Invalid scene ID or item ID format' })
    }
    if (!/^[a-z0-9]{1,5}$/i.test(extension)) {
      return res.status(400).json({ error: 'Invalid extension' })
    }
    const optionsError = validateGifOptions(gifOptions)
    if (optionsError) return res.status(400).json({ error: optionsError })

    const sceneFolder = `${(req.params as Record<string, string>).workspace}/${sceneId}`
    const sourceKey = `${sceneFolder}/${itemId}${isEdit ? '.crop' : ''}.${extension}`

    pruneGifPreviewSources()
    let source = gifPreviewSources.get(sourceKey)
    if (source) {
      gifPreviewSources.delete(sourceKey)
    } else {
      const opened = await openAsFile(sourceKey)
      if (!opened) {
        return res.status(404).json({ error: 'Source file not found' })
      }
      try {
        const { duration } = await probeVideo(opened.path)
        source = { file: opened.path, duration, usedAt: 0, release: opened.release }
      } catch (error) {
        opened.release()
        throw error
      }
    }
    source.usedAt = Date.now()
    gifPreviewSources.set(sourceKey, source)

    await encodeGif(source.file, outputFile, gifOptions, (c) => { command = c })
    if (res.destroyed) return

    const gif = fs.readFileSync(outputFile)
    const { width, height, pages } = await sharp(gif).metadata()
    await cleanupOldGifPreviews()
    const previewId = `${Date.now()}-${uuidv4()}`
    const key = `${GIF_PREVIEW_PREFIX}${previewId}.gif`
    await save(key, gif, 'image/gif')
    res.json({
      success: true, url: getPublicUrl(key), previewId,
      width, height, frames: pages ?? 1, duration: source.duration, fileSize: gif.length,
    })
  } catch (error) {
    if (!res.writableEnded && !res.destroyed) {
      console.error('Error rendering GIF preview:', error)
      res.status(500).json({ error: 'Failed to render GIF preview' })
    }
  } finally {
    try { fs.unlinkSync(outputFile) } catch { /* ignore */ }
  }
})

// Save a temporary GIF preview as the original file of a new image item, removing the preview
router.post('/commit-gif-preview', async (req, res) => {
  try {
    const { sceneId, previewId } = req.body
    if (!sceneId || !uuidValidate(sceneId)) {
      return res.status(400).json({ error: 'A valid sceneId is required' })
    }
    if (typeof previewId !== 'string' || !GIF_PREVIEW_ID_RE.test(previewId)) {
      return res.status(400).json({ error: 'Invalid previewId' })
    }
    const previewKey = `${GIF_PREVIEW_PREFIX}${previewId}.gif`
    const gif = await loadAsBuffer(previewKey)
    if (!gif) {
      return res.status(404).json({ error: 'Preview not found' })
    }

    const sceneFolder = `${(req.params as Record<string, string>).workspace}/${sceneId}`
    const newItemId = uuidv4()
    const key = `${sceneFolder}/${newItemId}.gif`
    await save(key, gif, 'image/gif')
    await del(previewKey)
    res.json({ success: true, url: getPublicUrl(key), newItemId, fileSize: gif.length })
  } catch (error) {
    console.error('Error committing GIF preview:', error)
    res.status(500).json({ error: 'Failed to save GIF' })
  }
})

// Convert media between video and GIF formats
router.post('/convert-media', async (req, res) => {
  const tempDir = os.tmpdir()
  const tempId = uuidv4()
  const outputPath = path.join(tempDir, `convert-output-${tempId}`)
  let input: LocalFile | null = null

  try {
    const { sceneId, itemId, targetFormat, isEdit, extension, gifOptions } = req.body
    if (!sceneId || !itemId) {
      return res.status(400).json({ error: 'sceneId and itemId are required' })
    }
    if (!uuidValidate(sceneId) || !uuidValidate(itemId)) {
      return res.status(400).json({ error: 'Invalid scene ID or item ID format' })
    }
    if (targetFormat !== 'gif' && targetFormat !== 'mp4') {
      return res.status(400).json({ error: 'targetFormat must be "gif" or "mp4"' })
    }
    if (!extension) {
      return res.status(400).json({ error: 'extension is required' })
    }
    if (!/^[a-z0-9]{1,5}$/i.test(extension)) {
      return res.status(400).json({ error: 'Invalid extension' })
    }
    // Optional video → GIF settings: frame rate, uniform scale, nearest-neighbour upscaling
    const optionsError = validateGifOptions(gifOptions)
    if (optionsError) return res.status(400).json({ error: optionsError })

    const sceneFolder = `${(req.params as Record<string, string>).workspace}/${sceneId}`
    const sourceKey = `${sceneFolder}/${itemId}${isEdit ? '.crop' : ''}.${extension}`

    // The source file, read in place rather than loaded into memory
    input = await openAsFile(sourceKey)
    if (!input) {
      return res.status(404).json({ error: 'Source file not found' })
    }
    const inputFile = input.path
    const outputExt = targetFormat === 'gif' ? 'gif' : 'mp4'
    const outputFile = `${outputPath}.${outputExt}`

    if (targetFormat === 'gif') {
      await encodeGif(inputFile, outputFile, gifOptions)
    } else {
      // GIF → MP4: H.264 encode
      await encodeH264('standard', (videoOptions) => new Promise<void>((resolve, reject) => {
        ffmpeg(inputFile)
          .outputOptions([...videoOptions, '-movflags', '+faststart'])
          .noAudio()
          .output(outputFile)
          .on('end', () => resolve())
          .on('error', (err) => reject(err))
          .run()
      }))
    }

    // Get output dimensions using ffprobe
    const { width, height } = await new Promise<{ width: number; height: number }>((resolve, reject) => {
      ffmpeg.ffprobe(outputFile, (err, metadata) => {
        if (err) return reject(err)
        const videoStream = metadata.streams.find(s => s.codec_type === 'video')
        if (!videoStream?.width || !videoStream?.height) {
          return reject(new Error('Could not determine output dimensions'))
        }
        resolve({ width: videoStream.width, height: videoStream.height })
      })
    })

    // Save converted file with new item ID
    const newItemId = uuidv4()
    const outputKey = `${sceneFolder}/${newItemId}.${outputExt}`
    const outputBuffer = fs.readFileSync(outputFile)
    const contentType = targetFormat === 'gif' ? 'image/gif' : 'video/mp4'
    await save(outputKey, outputBuffer, contentType)

    const url = getPublicUrl(outputKey)

    res.json({ success: true, url, newItemId, width, height, fileSize: outputBuffer.length })
  } catch (error) {
    console.error('Error converting media:', error)
    res.status(500).json({ error: 'Failed to convert media' })
  } finally {
    input?.release()
    removeTempFiles(`${outputPath}.gif`, `${outputPath}.mp4`)
  }
})

export default router
