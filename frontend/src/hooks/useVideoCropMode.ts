import { useState, useEffect, useCallback, useRef } from 'react'
import { CanvasItem, CropRect, VideoItem, VideoTimer } from '../types'
import { cropVideo } from '../api/videos'
import { getContentUrl } from '../api/scenes'

interface UseVideoCropModeParams {
  items: CanvasItem[]
  sceneId: string
  isOffline: boolean
  onUpdateItem: (id: string, changes: Partial<CanvasItem>) => void
}

export interface VideoCropMode {
  croppingVideoId: string | null
  pendingCropRect: CropRect | null
  pendingSpeed: number
  pendingRemoveAudio: boolean
  pendingTrim: boolean
  pendingTrimStart: number
  pendingTrimEnd: number
  /** The timer overlay being edited; null when it's off */
  pendingTimer: VideoTimer | null
  processingVideoId: string | null
  /** Percent of the processing done, once the server reports it */
  processingProgress: number | null
  /** Stops the edit being processed (on the server too) and goes back to editing it */
  cancelProcessing: () => void
  startCrop: (id: string, initialRect: CropRect, initialSpeed: number, initialRemoveAudio: boolean, initialTrim: boolean, initialTrimStart: number, initialTrimEnd: number) => void
  setPendingCropRect: (rect: CropRect | null) => void
  setPendingSpeed: (speed: number) => void
  setPendingRemoveAudio: (remove: boolean) => void
  setPendingTrim: (trim: boolean) => void
  setPendingTrimStart: (start: number) => void
  setPendingTrimEnd: (end: number) => void
  setPendingTimer: (timer: VideoTimer | null) => void
  applyCrop: () => void
  cancelCrop: () => void
  applyOrCancelCrop: () => void
}

const timersEqual = (a: VideoTimer | null, b: VideoTimer | null) => JSON.stringify(a) === JSON.stringify(b)

function cropRectsEqual(a: CropRect | null, b: CropRect | null): boolean {
  if (!a || !b) return a === b
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

/**
 * Extract the file extension from a video src URL
 */
function getVideoExtension(src: string): string {
  // Try to get from URL path
  if (src.includes('.')) {
    const match = src.match(/\.(\w+)(?:\?|$)/)
    if (match && ['mp4', 'webm', 'ogg', 'mov', 'avi', 'mkv'].includes(match[1].toLowerCase())) {
      return match[1].toLowerCase()
    }
  }
  // Try to get from data URL
  if (src.startsWith('data:video/')) {
    const match = src.match(/data:video\/(\w+)/)
    if (match) {
      return match[1]
    }
  }
  // Default to mp4
  return 'mp4'
}

export function useVideoCropMode({
  items,
  sceneId,
  isOffline,
  onUpdateItem,
}: UseVideoCropModeParams): VideoCropMode {
  const [croppingVideoId, setCroppingVideoId] = useState<string | null>(null)
  const [pendingCropRect, setPendingCropRect] = useState<CropRect | null>(null)
  const [initialCropRect, setInitialCropRect] = useState<CropRect | null>(null)
  const [pendingSpeed, setPendingSpeed] = useState<number>(1)
  const [initialSpeed, setInitialSpeed] = useState<number>(1)
  const [pendingRemoveAudio, setPendingRemoveAudio] = useState<boolean>(false)
  const [initialRemoveAudio, setInitialRemoveAudio] = useState<boolean>(false)
  const [pendingTrim, setPendingTrim] = useState<boolean>(false)
  const [initialTrim, setInitialTrim] = useState<boolean>(false)
  const [pendingTrimStart, setPendingTrimStart] = useState<number>(0)
  const [initialTrimStart, setInitialTrimStart] = useState<number>(0)
  const [pendingTrimEnd, setPendingTrimEnd] = useState<number>(0)
  const [initialTrimEnd, setInitialTrimEnd] = useState<number>(0)
  const [pendingTimer, setPendingTimer] = useState<VideoTimer | null>(null)
  const [initialTimer, setInitialTimer] = useState<VideoTimer | null>(null)
  const [processingVideoId, setProcessingVideoId] = useState<string | null>(null)
  const [processingProgress, setProcessingProgress] = useState<number | null>(null)
  // The edit being processed: what to stop, and what to put back, if it's cancelled
  const processingRef = useRef<{
    itemId: string
    request: AbortController
    /** The item's settings from before the edit was applied */
    itemBefore: Partial<VideoItem>
    /** The editor's state when the edit was applied */
    editor: {
      cropRect: CropRect; initialCropRect: CropRect | null
      speed: number; initialSpeed: number
      removeAudio: boolean; initialRemoveAudio: boolean
      trim: boolean; initialTrim: boolean
      trimStart: number; initialTrimStart: number
      trimEnd: number; initialTrimEnd: number
      timer: VideoTimer | null; initialTimer: VideoTimer | null
    }
  } | null>(null)

  const startCrop = useCallback((id: string, initialRect: CropRect, speed: number, removeAudio: boolean, trim: boolean, trimStart: number, trimEnd: number) => {
    setCroppingVideoId(id)
    setPendingCropRect(initialRect)
    setInitialCropRect(initialRect)
    setPendingSpeed(speed)
    setInitialSpeed(speed)
    setPendingRemoveAudio(removeAudio)
    setInitialRemoveAudio(removeAudio)
    setPendingTrim(trim)
    setInitialTrim(trim)
    setPendingTrimStart(trimStart)
    setInitialTrimStart(trimStart)
    setPendingTrimEnd(trimEnd)
    setInitialTrimEnd(trimEnd)
    const item = items.find((i) => i.id === id)
    const timer = item?.type === 'video' ? item.timer ?? null : null
    setPendingTimer(timer)
    setInitialTimer(timer)
  }, [items])

  const applyCrop = useCallback(() => {
    if (!croppingVideoId || !pendingCropRect) {
      setCroppingVideoId(null)
      setPendingCropRect(null)
      return
    }

    const item = items.find((i) => i.id === croppingVideoId)
    if (!item || item.type !== 'video') {
      setCroppingVideoId(null)
      setPendingCropRect(null)
      return
    }

    const videoItem = item as VideoItem
    const origW = videoItem.originalWidth ?? videoItem.width
    const origH = videoItem.originalHeight ?? videoItem.height
    const scaleX = videoItem.scaleX ?? 1
    const scaleY = videoItem.scaleY ?? 1

    // Display scale: how big is one source pixel on screen
    const currentSourceW = videoItem.cropRect?.width ?? origW
    const currentSourceH = videoItem.cropRect?.height ?? origH
    const baseDisplayScaleX = videoItem.width / currentSourceW
    const baseDisplayScaleY = videoItem.height / currentSourceH
    const displayScaleX = baseDisplayScaleX * scaleX
    const displayScaleY = baseDisplayScaleY * scaleY

    // New item dimensions based on the crop region
    const newWidth = pendingCropRect.width * baseDisplayScaleX
    const newHeight = pendingCropRect.height * baseDisplayScaleY

    // New position accounting for the crop offset
    const offsetX = videoItem.x - (videoItem.cropRect?.x ?? 0) * displayScaleX
    const offsetY = videoItem.y - (videoItem.cropRect?.y ?? 0) * displayScaleY
    const newX = offsetX + pendingCropRect.x * displayScaleX
    const newY = offsetY + pendingCropRect.y * displayScaleY

    const itemId = croppingVideoId
    const cropRect = pendingCropRect

    // Check if crop rect actually changed from original
    const cropRectChanged = !cropRectsEqual(cropRect, initialCropRect)
    const speedChanged = pendingSpeed !== initialSpeed
    const removeAudioChanged = pendingRemoveAudio !== initialRemoveAudio
    const trimChanged = pendingTrim !== initialTrim
    const trimStartChanged = pendingTrimStart !== initialTrimStart
    const trimEndChanged = pendingTrimEnd !== initialTrimEnd
    const timerChanged = !timersEqual(pendingTimer, initialTimer)
    const timer = pendingTimer ?? undefined

    const itemBefore: Partial<VideoItem> = {
      x: videoItem.x, y: videoItem.y, width: videoItem.width, height: videoItem.height,
      cropRect: videoItem.cropRect, speedFactor: videoItem.speedFactor, removeAudio: videoItem.removeAudio,
      trim: videoItem.trim, trimStart: videoItem.trimStart, trimEnd: videoItem.trimEnd, timer: videoItem.timer,
    }
    const editor = {
      cropRect, initialCropRect,
      speed: pendingSpeed, initialSpeed,
      removeAudio: pendingRemoveAudio, initialRemoveAudio,
      trim: pendingTrim, initialTrim,
      trimStart: pendingTrimStart, initialTrimStart,
      trimEnd: pendingTrimEnd, initialTrimEnd,
      timer: pendingTimer, initialTimer,
    }

    // Update item with crop rect, speed, removeAudio, trim and timer immediately (for UI display)
    onUpdateItem(itemId, {
      x: newX,
      y: newY,
      width: newWidth,
      height: newHeight,
      cropRect,
      speedFactor: pendingSpeed !== 1 ? pendingSpeed : undefined,
      removeAudio: pendingRemoveAudio || undefined,
      trim: pendingTrim || undefined,
      trimStart: pendingTrim ? pendingTrimStart : undefined,
      trimEnd: pendingTrim ? pendingTrimEnd : undefined,
      timer,
    })

    setCroppingVideoId(null)
    setPendingCropRect(null)
    setInitialCropRect(null)
    setPendingSpeed(1)
    setInitialSpeed(1)
    setPendingRemoveAudio(false)
    setInitialRemoveAudio(false)
    setPendingTrim(false)
    setInitialTrim(false)
    setPendingTrimStart(0)
    setInitialTrimStart(0)
    setPendingTrimEnd(0)
    setInitialTrimEnd(0)
    setPendingTimer(null)
    setInitialTimer(null)

    // Skip server-side processing in offline mode
    if (isOffline) {
      return
    }

    // Only call server if something changed
    if (!cropRectChanged && !speedChanged && !removeAudioChanged && !trimChanged && !trimStartChanged && !trimEndChanged && !timerChanged) {
      return
    }

    // Show processing spinner and call server
    setProcessingVideoId(itemId)
    setProcessingProgress(null)
    const request = new AbortController()
    processingRef.current = { itemId, request, itemBefore, editor }
    const onProgress = (fraction: number) => {
      if (!request.signal.aborted) setProcessingProgress(Math.floor(fraction * 100))
    }
    const finished = () => {
      if (processingRef.current?.request === request) processingRef.current = null
      setProcessingVideoId(null)
    }

    // Send ALL current settings to server, not just what changed
    // The server processes the video from scratch each time, so it needs complete state
    // Check if cropRect represents an actual crop (not full image)
    const isFullImage =
      Math.abs(cropRect.x) < 1 &&
      Math.abs(cropRect.y) < 1 &&
      Math.abs(cropRect.width - origW) < 1 &&
      Math.abs(cropRect.height - origH) < 1
    const cropRectToSend = isFullImage ? undefined : cropRect
    const speedToSend = pendingSpeed !== 1 ? pendingSpeed : undefined
    const removeAudioToSend = pendingRemoveAudio || undefined
    const trimToSend = pendingTrim ? { start: pendingTrimStart, end: pendingTrimEnd } : undefined
    const extensionToSend = getVideoExtension(videoItem.src)

    cropVideo(sceneId, itemId, cropRectToSend, speedToSend, removeAudioToSend, trimToSend, extensionToSend, timer, onProgress, request.signal)
      .then(async (result) => {
        if (request.signal.aborted) return
        // Get the URL for the processed video using the content-url endpoint
        const cropUrl = await getContentUrl(sceneId, itemId, 'video', 'mp4', true)
        // Add cache-busting timestamp to force browser to fetch fresh video
        const cacheBustedUrl = `${cropUrl}${cropUrl.includes('?') ? '&' : '?'}t=${Date.now()}`
        if (request.signal.aborted) return
        onUpdateItem(itemId, { cropSrc: cacheBustedUrl, cropSrcFileSize: result.fileSize })
        finished()
      })
      .catch((err) => {
        // Cancelled: cancelProcessing has already put things back
        if (request.signal.aborted) return
        console.error('Failed to create server-side video processing:', err)
        finished()
      })
  }, [croppingVideoId, pendingCropRect, initialCropRect, pendingSpeed, initialSpeed, pendingRemoveAudio, initialRemoveAudio, pendingTrim, initialTrim, pendingTrimStart, initialTrimStart, pendingTrimEnd, initialTrimEnd, pendingTimer, initialTimer, items, sceneId, isOffline, onUpdateItem])

  const cancelProcessing = useCallback(() => {
    const processing = processingRef.current
    if (!processing) return
    processingRef.current = null
    // Ends the request, which has the server stop the render and discard what it had written
    processing.request.abort()
    setProcessingVideoId(null)
    setProcessingProgress(null)

    // Back to how the item was, and into the editor as it was left
    onUpdateItem(processing.itemId, processing.itemBefore)
    const { editor } = processing
    setCroppingVideoId(processing.itemId)
    setPendingCropRect(editor.cropRect)
    setInitialCropRect(editor.initialCropRect)
    setPendingSpeed(editor.speed)
    setInitialSpeed(editor.initialSpeed)
    setPendingRemoveAudio(editor.removeAudio)
    setInitialRemoveAudio(editor.initialRemoveAudio)
    setPendingTrim(editor.trim)
    setInitialTrim(editor.initialTrim)
    setPendingTrimStart(editor.trimStart)
    setInitialTrimStart(editor.initialTrimStart)
    setPendingTrimEnd(editor.trimEnd)
    setInitialTrimEnd(editor.initialTrimEnd)
    setPendingTimer(editor.timer)
    setInitialTimer(editor.initialTimer)
  }, [onUpdateItem])

  const cancelCrop = useCallback(() => {
    setCroppingVideoId(null)
    setPendingCropRect(null)
    setInitialCropRect(null)
    setPendingSpeed(1)
    setInitialSpeed(1)
    setPendingRemoveAudio(false)
    setInitialRemoveAudio(false)
    setPendingTrim(false)
    setInitialTrim(false)
    setPendingTrimStart(0)
    setInitialTrimStart(0)
    setPendingTrimEnd(0)
    setInitialTrimEnd(0)
    setPendingTimer(null)
    setInitialTimer(null)
  }, [])

  // Apply crop if modified (crop, speed, removeAudio, or trim changed), otherwise cancel
  const applyOrCancelCrop = useCallback(() => {
    const cropChanged = !cropRectsEqual(pendingCropRect, initialCropRect)
    const speedChanged = pendingSpeed !== initialSpeed
    const removeAudioChanged = pendingRemoveAudio !== initialRemoveAudio
    const trimChanged = pendingTrim !== initialTrim || pendingTrimStart !== initialTrimStart || pendingTrimEnd !== initialTrimEnd
    const timerChanged = !timersEqual(pendingTimer, initialTimer)
    if (!cropChanged && !speedChanged && !removeAudioChanged && !trimChanged && !timerChanged) {
      cancelCrop()
    } else {
      applyCrop()
    }
  }, [pendingCropRect, initialCropRect, pendingSpeed, initialSpeed, pendingRemoveAudio, initialRemoveAudio, pendingTrim, initialTrim, pendingTrimStart, initialTrimStart, pendingTrimEnd, initialTrimEnd, pendingTimer, initialTimer, cancelCrop, applyCrop])

  // Keyboard handler for crop mode (Enter to apply, Escape to cancel)
  useEffect(() => {
    if (!croppingVideoId) return

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        applyCrop()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        cancelCrop()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [croppingVideoId, applyCrop, cancelCrop])

  return {
    croppingVideoId,
    pendingCropRect,
    pendingSpeed,
    pendingRemoveAudio,
    pendingTrim,
    pendingTrimStart,
    pendingTrimEnd,
    pendingTimer,
    processingVideoId,
    processingProgress,
    cancelProcessing,
    startCrop,
    setPendingCropRect,
    setPendingSpeed,
    setPendingRemoveAudio,
    setPendingTrim,
    setPendingTrimStart,
    setPendingTrimEnd,
    setPendingTimer,
    applyCrop,
    cancelCrop,
    applyOrCancelCrop,
  }
}
