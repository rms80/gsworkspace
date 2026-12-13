import { useState, useRef, useEffect, useCallback } from 'react'
import { CropRect, VideoItem, VideoTimer } from '../../../types'
import VideoTimerBox, { defaultTimer } from './VideoTimerBox'

interface VideoCropOverlayProps {
  item: VideoItem
  cropRect: CropRect
  speed: number
  removeAudio: boolean
  trim: boolean
  trimStart: number
  trimEnd: number
  /** The timer overlay; null when it's off */
  timer: VideoTimer | null
  stageScale: number
  stagePos: { x: number; y: number }
  onCropChange: (crop: CropRect) => void
  onSpeedChange: (speed: number) => void
  onRemoveAudioChange: (remove: boolean) => void
  onTrimChange: (trim: boolean) => void
  onTrimStartChange: (start: number) => void
  onTrimEndChange: (end: number) => void
  onTimerChange: (timer: VideoTimer | null) => void
  /** The aspect ratio lock was switched: it's remembered with the video */
  onAspectLockChange: (locked: boolean) => void
}

const SPEED_OPTIONS = [
  { value: 0.25, label: '0.25x' },
  { value: 0.5, label: '0.5x' },
  { value: 1, label: '1x' },
  { value: 1.5, label: '1.5x' },
  { value: 2, label: '2x' },
  { value: 3, label: '3x' },
  { value: 4, label: '4x' },
  { value: 10, label: '10x' },
  { value: 20, label: '20x' },
]

const ASPECT_RATIO_PRESETS = [
  { label: '1:1', value: 1 },
  { label: '3:2', value: 3 / 2 },
  { label: '4:3', value: 4 / 3 },
  { label: '16:9', value: 16 / 9 },
]

// Global variable to store copied crop region (shared across image and video crop)
declare global {
  interface Window {
    __copiedCropRect?: CropRect | null
  }
}
const getCopiedCropRect = () => window.__copiedCropRect ?? null
const setCopiedCropRect = (rect: CropRect | null) => { window.__copiedCropRect = rect }

const MIN_CROP_SIZE = 10
const HANDLE_SIZE = 10

type HandlePosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'top' | 'bottom' | 'left' | 'right'

function clampCrop(crop: CropRect, maxW: number, maxH: number): CropRect {
  let { x, y, width, height } = crop
  width = Math.max(MIN_CROP_SIZE, width)
  height = Math.max(MIN_CROP_SIZE, height)
  x = Math.max(0, Math.min(x, maxW - MIN_CROP_SIZE))
  y = Math.max(0, Math.min(y, maxH - MIN_CROP_SIZE))
  width = Math.min(width, maxW - x)
  height = Math.min(height, maxH - y)
  return { x, y, width, height }
}

interface DragState {
  type: 'handle' | 'body'
  handlePos?: HandlePosition
  startMouseX: number
  startMouseY: number
  startCrop: CropRect
}

/**
 * HTML-based video crop overlay.
 * Shows the video at low opacity with the crop region at full opacity.
 */
export default function VideoCropOverlay({
  item,
  cropRect,
  speed,
  removeAudio,
  trim,
  trimStart,
  trimEnd,
  timer,
  stageScale,
  stagePos,
  onCropChange,
  onSpeedChange,
  onRemoveAudioChange,
  onTrimChange,
  onTrimStartChange,
  onTrimEndChange,
  onTimerChange,
  onAspectLockChange,
}: VideoCropOverlayProps) {
  const dragStateRef = useRef<DragState | null>(null)

  // The timer overlay: whether it's selected (showing its handles and colours), and its settings
  // from before it was last switched off, to come back to
  const [timerSelected, setTimerSelected] = useState(false)
  const lastTimerRef = useRef<VideoTimer | null>(timer)
  if (timer) lastTimerRef.current = timer
  // The lock is remembered with the video; reopened, it holds the crop's ratio as it is
  const [lockAspectRatio, setLockAspectRatio] = useState(!!item.cropAspectLocked)
  useEffect(() => {
    if (lockAspectRatio !== !!item.cropAspectLocked) onAspectLockChange(lockAspectRatio)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lockAspectRatio])
  const aspectRatioRef = useRef(cropRect.width / cropRect.height)
  const [showAspectMenu, setShowAspectMenu] = useState(false)
  const aspectMenuRef = useRef<HTMLDivElement>(null)

  // Close menu when clicking outside
  useEffect(() => {
    if (!showAspectMenu) return
    const handleClickOutside = (e: MouseEvent) => {
      if (aspectMenuRef.current && !aspectMenuRef.current.contains(e.target as Node)) {
        setShowAspectMenu(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [showAspectMenu])

  // Video playback state
  const videoRef = useRef<HTMLVideoElement>(null)
  const bgVideoRef = useRef<HTMLVideoElement>(null)
  const [isPlaying, setIsPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)

  // Timeline ref for trim marker dragging
  const timelineRef = useRef<HTMLDivElement>(null)
  const trimDragRef = useRef<'start' | 'end' | null>(null)

  // Local state for input fields - only commit on blur/Enter
  const [inputValues, setInputValues] = useState({
    x: String(Math.round(cropRect.x)),
    y: String(Math.round(cropRect.y)),
    width: String(Math.round(cropRect.width)),
    height: String(Math.round(cropRect.height)),
  })

  // Local state for trim input fields
  const [trimInputValues, setTrimInputValues] = useState({
    start: trimStart.toFixed(1),
    end: trimEnd.toFixed(1),
  })

  // Sync input values when cropRect changes from dragging
  useEffect(() => {
    setInputValues({
      x: String(Math.round(cropRect.x)),
      y: String(Math.round(cropRect.y)),
      width: String(Math.round(cropRect.width)),
      height: String(Math.round(cropRect.height)),
    })
  }, [cropRect.x, cropRect.y, cropRect.width, cropRect.height])

  // Sync trim input values when trim times change externally
  useEffect(() => {
    setTrimInputValues({
      start: trimStart.toFixed(1),
      end: trimEnd.toFixed(1),
    })
  }, [trimStart, trimEnd])

  // When trim is enabled and trimEnd is 0, set it to video duration
  useEffect(() => {
    if (trim && duration > 0 && trimEnd === 0) {
      onTrimEndChange(duration)
    }
  }, [trim, duration, trimEnd, onTrimEndChange])

  // Trim input handlers
  const handleTrimInputChange = (field: 'start' | 'end', value: string) => {
    setTrimInputValues(prev => ({ ...prev, [field]: value }))
  }

  const commitTrimInput = (field: 'start' | 'end') => {
    const value = parseFloat(trimInputValues[field])
    if (!isNaN(value) && value >= 0) {
      if (field === 'start') {
        // Ensure start is not greater than end
        const clampedValue = Math.min(value, trimEnd > 0 ? trimEnd : duration)
        onTrimStartChange(clampedValue)
      } else {
        // Ensure end is not less than start
        const clampedValue = Math.max(value, trimStart)
        onTrimEndChange(clampedValue)
      }
    }
  }

  const handleTrimInputKeyDown = (e: React.KeyboardEvent, field: 'start' | 'end') => {
    if (e.key === 'Enter') {
      e.preventDefault()
      commitTrimInput(field)
      ;(e.target as HTMLInputElement).blur()
    }
  }

  // Set trim start/end from current playback position
  const setTrimStartFromPlayhead = () => {
    onTrimStartChange(currentTime)
  }

  const setTrimEndFromPlayhead = () => {
    onTrimEndChange(currentTime)
  }

  // Trim marker drag handlers
  const handleTrimMarkerMouseDown = (marker: 'start' | 'end') => (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    trimDragRef.current = marker
  }

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!trimDragRef.current || !timelineRef.current || !duration) return

      const rect = timelineRef.current.getBoundingClientRect()
      const x = e.clientX - rect.left
      const percent = Math.max(0, Math.min(1, x / rect.width))
      const time = percent * duration

      if (trimDragRef.current === 'start') {
        // Clamp start to not exceed end
        const clampedTime = Math.min(time, trimEnd)
        onTrimStartChange(clampedTime)
      } else {
        // Clamp end to not be less than start
        const clampedTime = Math.max(time, trimStart)
        onTrimEndChange(clampedTime)
      }
    }

    const handleMouseUp = () => {
      trimDragRef.current = null
    }

    window.addEventListener('mousemove', handleMouseMove)
    window.addEventListener('mouseup', handleMouseUp)

    return () => {
      window.removeEventListener('mousemove', handleMouseMove)
      window.removeEventListener('mouseup', handleMouseUp)
    }
  }, [duration, trimStart, trimEnd, onTrimStartChange, onTrimEndChange])

  // Video playback event handlers
  useEffect(() => {
    const video = videoRef.current
    const bgVideo = bgVideoRef.current
    if (!video) return

    const handleTimeUpdate = () => setCurrentTime(video.currentTime)
    const handleDurationChange = () => setDuration(video.duration)
    const handlePlay = () => setIsPlaying(true)
    const handlePause = () => setIsPlaying(false)
    const handleEnded = () => setIsPlaying(false)

    // Sync background video time with main video
    const syncBgVideo = () => {
      if (bgVideo && Math.abs(bgVideo.currentTime - video.currentTime) > 0.1) {
        bgVideo.currentTime = video.currentTime
      }
    }

    video.addEventListener('timeupdate', handleTimeUpdate)
    video.addEventListener('timeupdate', syncBgVideo)
    video.addEventListener('durationchange', handleDurationChange)
    video.addEventListener('play', handlePlay)
    video.addEventListener('pause', handlePause)
    video.addEventListener('ended', handleEnded)

    return () => {
      video.removeEventListener('timeupdate', handleTimeUpdate)
      video.removeEventListener('timeupdate', syncBgVideo)
      video.removeEventListener('durationchange', handleDurationChange)
      video.removeEventListener('play', handlePlay)
      video.removeEventListener('pause', handlePause)
      video.removeEventListener('ended', handleEnded)
    }
  }, [])

  const togglePlay = () => {
    const video = videoRef.current
    const bgVideo = bgVideoRef.current
    if (!video) return

    if (isPlaying) {
      video.pause()
      bgVideo?.pause()
    } else {
      video.play()
      bgVideo?.play()
    }
  }

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const video = videoRef.current
    const bgVideo = bgVideoRef.current
    if (!video) return
    const newTime = parseFloat(e.target.value)

    // // Snap to trim points when within 1 second
    // if (trim) {
    //   const snapThreshold = 1
    //   if (Math.abs(newTime - trimStart) < snapThreshold) {
    //     newTime = trimStart
    //   } else if (Math.abs(newTime - trimEnd) < snapThreshold) {
    //     newTime = trimEnd
    //   }
    // }

    video.currentTime = newTime
    if (bgVideo) bgVideo.currentTime = newTime
  }

  const formatTime = (seconds: number): string => {
    if (!isFinite(seconds)) return '0:00.0'
    const mins = Math.floor(seconds / 60)
    const secs = (seconds % 60).toFixed(1)
    return `${mins}:${secs.padStart(4, '0')}`
  }

  // Original video dimensions
  const origW = item.originalWidth ?? item.width
  const origH = item.originalHeight ?? item.height
  const scaleX = item.scaleX ?? 1
  const scaleY = item.scaleY ?? 1

  // Display scale: how big is one source pixel on screen
  const currentSourceW = item.cropRect?.width ?? origW
  const currentSourceH = item.cropRect?.height ?? origH
  const baseDisplayScaleX = item.width / currentSourceW
  const baseDisplayScaleY = item.height / currentSourceH
  const displayScaleX = baseDisplayScaleX * scaleX
  const displayScaleY = baseDisplayScaleY * scaleY

  // Full video display dimensions
  const fullDisplayW = origW * displayScaleX
  const fullDisplayH = origH * displayScaleY

  // Offset: position so that current crop region aligns with item position
  const offsetX = item.x - (item.cropRect?.x ?? 0) * displayScaleX
  const offsetY = item.y - (item.cropRect?.y ?? 0) * displayScaleY

  // Crop rect in display coordinates
  const cx = cropRect.x * displayScaleX
  const cy = cropRect.y * displayScaleY
  const cw = cropRect.width * displayScaleX
  const ch = cropRect.height * displayScaleY

  // Convert to screen coordinates
  const screenLeft = offsetX * stageScale + stagePos.x
  const screenTop = offsetY * stageScale + stagePos.y
  const screenFullW = fullDisplayW * stageScale
  const screenFullH = fullDisplayH * stageScale
  const screenCx = cx * stageScale
  const screenCy = cy * stageScale
  const screenCw = cw * stageScale
  const screenCh = ch * stageScale

  // Keep refs for callbacks
  const cropRectRef = useRef(cropRect)
  cropRectRef.current = cropRect
  const displayScaleXRef = useRef(displayScaleX)
  displayScaleXRef.current = displayScaleX
  const displayScaleYRef = useRef(displayScaleY)
  displayScaleYRef.current = displayScaleY
  const onCropChangeRef = useRef(onCropChange)
  onCropChangeRef.current = onCropChange
  const lockAspectRatioRef = useRef(lockAspectRatio)
  lockAspectRatioRef.current = lockAspectRatio

  const handleMouseMove = useCallback((e: MouseEvent) => {
    const ds = dragStateRef.current
    if (!ds) return
    e.preventDefault()

    const dx = (e.clientX - ds.startMouseX) / stageScale / displayScaleXRef.current
    const dy = (e.clientY - ds.startMouseY) / stageScale / displayScaleYRef.current

    if (ds.type === 'body') {
      let nx = ds.startCrop.x + dx
      let ny = ds.startCrop.y + dy
      nx = Math.max(0, Math.min(nx, origW - ds.startCrop.width))
      ny = Math.max(0, Math.min(ny, origH - ds.startCrop.height))
      onCropChangeRef.current({ ...ds.startCrop, x: nx, y: ny })
    } else if (ds.type === 'handle' && ds.handlePos) {
      let { x: bx, y: by, width: bw, height: bh } = ds.startCrop
      const ar = aspectRatioRef.current
      const locked = lockAspectRatioRef.current

      switch (ds.handlePos) {
        case 'top-left':
          bw -= dx; bh -= dy
          if (locked) {
            // Use the larger change to determine new size
            const newW = ds.startCrop.width - dx
            const newH = ds.startCrop.height - dy
            if (Math.abs(dx) > Math.abs(dy)) {
              bh = newW / ar
            } else {
              bw = newH * ar
            }
          }
          bx = ds.startCrop.x + ds.startCrop.width - bw
          by = ds.startCrop.y + ds.startCrop.height - bh
          break
        case 'top-right':
          bw += dx; bh -= dy
          if (locked) {
            const newW = ds.startCrop.width + dx
            const newH = ds.startCrop.height - dy
            if (Math.abs(dx) > Math.abs(dy)) {
              bh = newW / ar
            } else {
              bw = newH * ar
            }
          }
          by = ds.startCrop.y + ds.startCrop.height - bh
          break
        case 'bottom-left':
          bw -= dx; bh += dy
          if (locked) {
            const newW = ds.startCrop.width - dx
            const newH = ds.startCrop.height + dy
            if (Math.abs(dx) > Math.abs(dy)) {
              bh = newW / ar
            } else {
              bw = newH * ar
            }
          }
          bx = ds.startCrop.x + ds.startCrop.width - bw
          break
        case 'bottom-right':
          bw += dx; bh += dy
          if (locked) {
            const newW = ds.startCrop.width + dx
            const newH = ds.startCrop.height + dy
            if (Math.abs(dx) > Math.abs(dy)) {
              bh = newW / ar
            } else {
              bw = newH * ar
            }
          }
          break
        case 'top':
          bh -= dy
          if (locked) bw = bh * ar
          by = ds.startCrop.y + ds.startCrop.height - bh
          // Center horizontally when locked
          if (locked) bx = ds.startCrop.x + (ds.startCrop.width - bw) / 2
          break
        case 'bottom':
          bh += dy
          if (locked) bw = bh * ar
          // Center horizontally when locked
          if (locked) bx = ds.startCrop.x + (ds.startCrop.width - bw) / 2
          break
        case 'left':
          bw -= dx
          if (locked) bh = bw / ar
          bx = ds.startCrop.x + ds.startCrop.width - bw
          // Center vertically when locked
          if (locked) by = ds.startCrop.y + (ds.startCrop.height - bh) / 2
          break
        case 'right':
          bw += dx
          if (locked) bh = bw / ar
          // Center vertically when locked
          if (locked) by = ds.startCrop.y + (ds.startCrop.height - bh) / 2
          break
      }
      onCropChangeRef.current(clampCrop({ x: bx, y: by, width: bw, height: bh }, origW, origH))
    }
  }, [origW, origH, stageScale])

  const handleMouseUp = useCallback(() => {
    dragStateRef.current = null
    document.removeEventListener('mousemove', handleMouseMove)
    document.removeEventListener('mouseup', handleMouseUp)
  }, [handleMouseMove])

  useEffect(() => {
    return () => {
      document.removeEventListener('mousemove', handleMouseMove)
      document.removeEventListener('mouseup', handleMouseUp)
    }
  }, [handleMouseMove, handleMouseUp])

  const startDrag = (e: React.MouseEvent, type: 'body' | 'handle', handlePos?: HandlePosition) => {
    e.stopPropagation()
    // Prevent the browser starting a text/element selection - it highlights the crop region and
    // can turn into a native drag that swallows the mousemove events
    e.preventDefault()
    // preventDefault also stops focus moving, so commit any field being edited
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    dragStateRef.current = {
      type,
      handlePos,
      startMouseX: e.clientX,
      startMouseY: e.clientY,
      startCrop: { ...cropRect },
    }
    document.addEventListener('mousemove', handleMouseMove)
    document.addEventListener('mouseup', handleMouseUp)
  }

  const handlePositions: { pos: HandlePosition; left: number; top: number; cursor: string }[] = [
    { pos: 'top-left', left: screenCx, top: screenCy, cursor: 'nwse-resize' },
    { pos: 'top-right', left: screenCx + screenCw, top: screenCy, cursor: 'nesw-resize' },
    { pos: 'bottom-left', left: screenCx, top: screenCy + screenCh, cursor: 'nesw-resize' },
    { pos: 'bottom-right', left: screenCx + screenCw, top: screenCy + screenCh, cursor: 'nwse-resize' },
    { pos: 'top', left: screenCx + screenCw / 2, top: screenCy, cursor: 'ns-resize' },
    { pos: 'bottom', left: screenCx + screenCw / 2, top: screenCy + screenCh, cursor: 'ns-resize' },
    { pos: 'left', left: screenCx, top: screenCy + screenCh / 2, cursor: 'ew-resize' },
    { pos: 'right', left: screenCx + screenCw, top: screenCy + screenCh / 2, cursor: 'ew-resize' },
  ]

  // Input change handler - only update local state
  const handleInputChange = (field: 'x' | 'y' | 'width' | 'height', value: string) => {
    setInputValues((prev) => ({ ...prev, [field]: value }))
  }

  // Commit input value to crop rect
  const commitInput = (field: 'x' | 'y' | 'width' | 'height') => {
    const num = parseInt(inputValues[field], 10)
    if (isNaN(num)) {
      // Reset to current crop value if invalid
      setInputValues((prev) => ({
        ...prev,
        [field]: String(Math.round(cropRect[field])),
      }))
      return
    }

    let newCrop = { ...cropRect }

    if (field === 'width') {
      newCrop.width = num
      if (lockAspectRatio) {
        newCrop.height = Math.round(num / aspectRatioRef.current)
      }
    } else if (field === 'height') {
      newCrop.height = num
      if (lockAspectRatio) {
        newCrop.width = Math.round(num * aspectRatioRef.current)
      }
    } else {
      newCrop[field] = num
    }

    onCropChange(clampCrop(newCrop, origW, origH))
  }

  // Handle Enter key in input fields
  const handleInputKeyDown = (e: React.KeyboardEvent, field: 'x' | 'y' | 'width' | 'height') => {
    if (e.key === 'Enter') {
      e.preventDefault()
      e.stopPropagation()
      commitInput(field)
      ;(e.target as HTMLInputElement).blur()
    }
  }

  const handleLockToggle = () => {
    if (!lockAspectRatio) {
      // When locking, capture current aspect ratio
      aspectRatioRef.current = cropRect.width / cropRect.height
    }
    setLockAspectRatio(!lockAspectRatio)
  }

  const applyAspectRatioPreset = (ar: number) => {
    const centerX = cropRect.x + cropRect.width / 2
    const centerY = cropRect.y + cropRect.height / 2

    let newWidth: number
    let newHeight: number

    const currentAr = cropRect.width / cropRect.height
    if (ar > currentAr) {
      newWidth = cropRect.width
      newHeight = newWidth / ar
    } else {
      newHeight = cropRect.height
      newWidth = newHeight * ar
    }

    let newX = centerX - newWidth / 2
    let newY = centerY - newHeight / 2

    newX = Math.max(0, Math.min(newX, origW - newWidth))
    newY = Math.max(0, Math.min(newY, origH - newHeight))

    if (newWidth > origW) {
      newWidth = origW
      newHeight = newWidth / ar
      newX = 0
      newY = Math.max(0, Math.min(centerY - newHeight / 2, origH - newHeight))
    }
    if (newHeight > origH) {
      newHeight = origH
      newWidth = newHeight * ar
      newY = 0
      newX = Math.max(0, Math.min(centerX - newWidth / 2, origW - newWidth))
    }

    aspectRatioRef.current = ar
    onCropChange(clampCrop({ x: newX, y: newY, width: newWidth, height: newHeight }, origW, origH))
    if (!lockAspectRatio) {
      setLockAspectRatio(true)
    }
    setShowAspectMenu(false)
  }

  // 's' hotkey to apply 1:1 (square) aspect ratio preset
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        document.activeElement?.tagName === 'INPUT' ||
        document.activeElement?.tagName === 'TEXTAREA'
      ) return
      if (e.key === 's' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        e.preventDefault()
        applyAspectRatioPreset(1)
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [cropRect, origW, origH, lockAspectRatio])

  const handleCopyCrop = () => {
    setCopiedCropRect({ ...cropRect })
    setShowAspectMenu(false)
  }

  const handlePasteCrop = () => {
    const copied = getCopiedCropRect()
    if (!copied) return
    onCropChange(clampCrop({ ...copied }, origW, origH))
    if (lockAspectRatio) {
      aspectRatioRef.current = copied.width / copied.height
    }
    setShowAspectMenu(false)
  }

  const inputStyle: React.CSSProperties = {
    width: 38,
    backgroundColor: 'white',
    color: '#333',
    border: '1px solid #555',
    borderRadius: 3,
    padding: '2px 4px',
    fontSize: 12,
    textAlign: 'right',
  }

  return (
    <div
      style={{
        position: 'absolute',
        left: screenLeft,
        top: screenTop,
        width: screenFullW,
        height: screenFullH,
        pointerEvents: 'auto',
        zIndex: 1000,
        userSelect: 'none',
        WebkitUserSelect: 'none',
      }}
      onDragStart={(e) => e.preventDefault()}
    >
      {/* Video at low opacity */}
      <video
        ref={bgVideoRef}
        src={item.src}
        style={{
          position: 'absolute',
          width: '100%',
          height: '100%',
          objectFit: 'fill',
          opacity: 0.3,
          pointerEvents: 'none',
        }}
        muted
        playsInline
      />

      {/* Dark overlay for areas outside crop */}
      {/* Top */}
      <div
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          width: screenFullW,
          height: screenCy,
          backgroundColor: 'rgba(0, 0, 0, 0.5)',
          pointerEvents: 'none',
        }}
      />
      {/* Bottom */}
      <div
        style={{
          position: 'absolute',
          left: 0,
          top: screenCy + screenCh,
          width: screenFullW,
          height: screenFullH - screenCy - screenCh,
          backgroundColor: 'rgba(0, 0, 0, 0.5)',
          pointerEvents: 'none',
        }}
      />
      {/* Left */}
      <div
        style={{
          position: 'absolute',
          left: 0,
          top: screenCy,
          width: screenCx,
          height: screenCh,
          backgroundColor: 'rgba(0, 0, 0, 0.5)',
          pointerEvents: 'none',
        }}
      />
      {/* Right */}
      <div
        style={{
          position: 'absolute',
          left: screenCx + screenCw,
          top: screenCy,
          width: screenFullW - screenCx - screenCw,
          height: screenCh,
          backgroundColor: 'rgba(0, 0, 0, 0.5)',
          pointerEvents: 'none',
        }}
      />

      {/* Video at full opacity inside crop region (clipped) */}
      <div
        style={{
          position: 'absolute',
          left: screenCx,
          top: screenCy,
          width: screenCw,
          height: screenCh,
          overflow: 'hidden',
          pointerEvents: 'none',
        }}
      >
        <video
          ref={videoRef}
          src={item.src}
          style={{
            position: 'absolute',
            left: -screenCx,
            top: -screenCy,
            width: screenFullW,
            height: screenFullH,
            objectFit: 'fill',
            pointerEvents: 'none',
          }}
          muted
          playsInline
        />
      </div>

      {/* Dashed crop border */}
      <div
        style={{
          position: 'absolute',
          left: screenCx,
          top: screenCy,
          width: screenCw,
          height: screenCh,
          border: '2px dashed white',
          boxSizing: 'border-box',
          pointerEvents: 'none',
        }}
      />

      {/* Draggable body (crop region) */}
      <div
        style={{
          position: 'absolute',
          left: screenCx,
          top: screenCy,
          width: screenCw,
          height: screenCh,
          cursor: 'move',
        }}
        onMouseDown={(e) => startDrag(e, 'body')}
      />

      {/* Handles */}
      {handlePositions.map(({ pos, left, top, cursor }) => (
        <div
          key={pos}
          style={{
            position: 'absolute',
            left: left - HANDLE_SIZE / 2,
            top: top - HANDLE_SIZE / 2,
            width: HANDLE_SIZE,
            height: HANDLE_SIZE,
            backgroundColor: 'white',
            border: '1px solid #333',
            cursor,
          }}
          onMouseDown={(e) => startDrag(e, 'handle', pos)}
        />
      ))}

      {/* Timer overlay, over the crop region */}
      {timer && (
        <VideoTimerBox
          timer={timer}
          cropRect={cropRect}
          cropScreenRight={screenCx + screenCw}
          cropScreenTop={screenCy}
          scaleX={displayScaleX * stageScale}
          scaleY={displayScaleY * stageScale}
          videoDuration={duration}
          videoRef={videoRef}
          selected={timerSelected}
          onSelect={setTimerSelected}
          onChange={onTimerChange}
        />
      )}

      {/* Toggles panel, beside the video's top-right corner */}
      <div
        style={{
          position: 'absolute',
          left: screenFullW + 8,
          top: 0,
          backgroundColor: 'rgba(0, 0, 0, 0.85)',
          borderRadius: 6,
          padding: '8px 10px',
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          fontFamily: 'system-ui, sans-serif',
          fontSize: 12,
          color: 'white',
          whiteSpace: 'nowrap',
        }}
      >
        <button
          onClick={() => {
            if (timer) {
              setTimerSelected(false)
              onTimerChange(null)
            } else {
              onTimerChange(lastTimerRef.current ?? defaultTimer(cropRect))
              setTimerSelected(true)
            }
          }}
          style={{
            backgroundColor: timer ? '#4a9eff' : '#333',
            color: 'white',
            border: '1px solid #555',
            borderRadius: 3,
            padding: '2px 8px',
            fontSize: 12,
            cursor: 'pointer',
          }}
          title={timer
            ? 'A timer showing the original video\'s time is drawn on the video'
            : 'Draw a timer on the video, showing the original video\'s time'}
        >
          Timer
        </button>
      </div>

      {/* Control Panel */}
      <div
        style={{
          position: 'absolute',
          bottom: -100,
          left: '50%',
          transform: 'translateX(-50%)',
          backgroundColor: 'rgba(0, 0, 0, 0.85)',
          borderRadius: 6,
          padding: '8px 12px',
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          fontFamily: 'system-ui, sans-serif',
          fontSize: 12,
          color: 'white',
          whiteSpace: 'nowrap',
        }}
      >
        <style>{`
          .crop-input::-webkit-outer-spin-button,
          .crop-input::-webkit-inner-spin-button {
            -webkit-appearance: none;
            margin: 0;
          }
          .crop-input[type=number] {
            -moz-appearance: textfield;
          }
        `}</style>
        {/* All controls in one row */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
            <span>X:</span>
            <input
              type="number"
              className="crop-input"
              value={inputValues.x}
              onChange={(e) => handleInputChange('x', e.target.value)}
              onBlur={() => commitInput('x')}
              onKeyDown={(e) => handleInputKeyDown(e, 'x')}
              onFocus={(e) => e.target.select()}
              style={inputStyle}
            />
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
            <span>Y:</span>
            <input
              type="number"
              className="crop-input"
              value={inputValues.y}
              onChange={(e) => handleInputChange('y', e.target.value)}
              onBlur={() => commitInput('y')}
              onKeyDown={(e) => handleInputKeyDown(e, 'y')}
              onFocus={(e) => e.target.select()}
              style={inputStyle}
            />
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
            <span>W:</span>
            <input
              type="number"
              className="crop-input"
              value={inputValues.width}
              onChange={(e) => handleInputChange('width', e.target.value)}
              onBlur={() => commitInput('width')}
              onKeyDown={(e) => handleInputKeyDown(e, 'width')}
              onFocus={(e) => e.target.select()}
              style={inputStyle}
            />
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
            <span>H:</span>
            <input
              type="number"
              className="crop-input"
              value={inputValues.height}
              onChange={(e) => handleInputChange('height', e.target.value)}
              onBlur={() => commitInput('height')}
              onKeyDown={(e) => handleInputKeyDown(e, 'height')}
              onFocus={(e) => e.target.select()}
              style={inputStyle}
            />
          </label>
          <button
            onClick={handleLockToggle}
            style={{
              backgroundColor: lockAspectRatio ? '#4a9eff' : '#333',
              color: 'white',
              border: '1px solid #555',
              borderRadius: 3,
              padding: '0px 2px',
              fontSize: 10,
              cursor: 'pointer',
              height: 19,
              width: 24,
            }}
            title={lockAspectRatio ? 'Unlock aspect ratio' : 'Lock aspect ratio'}
          >
            {lockAspectRatio ? '🔒' : '🔓'}
          </button>
          <div style={{ position: 'relative' }} ref={aspectMenuRef}>
            <button
              onClick={() => setShowAspectMenu(!showAspectMenu)}
              style={{
                backgroundColor: '#333',
                color: 'white',
                border: '1px solid #555',
                borderRadius: 3,
                padding: '0px 2px',
                fontSize: 10,
                cursor: 'pointer',
                height: 19,
                width: 24,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
              title="Aspect ratio presets"
            >
              <span style={{
                display: 'inline-block',
                width: 8,
                height: 8,
                border: '1.5px solid white',
                borderRadius: 1,
              }} />
            </button>
            {showAspectMenu && (
              <div
                style={{
                  position: 'absolute',
                  bottom: '100%',
                  left: '50%',
                  transform: 'translateX(-50%)',
                  marginBottom: 4,
                  backgroundColor: 'rgba(0, 0, 0, 0.9)',
                  border: '1px solid #555',
                  borderRadius: 4,
                  overflow: 'hidden',
                  zIndex: 10,
                }}
              >
                {/* Copy */}
                <button
                  onClick={handleCopyCrop}
                  style={{
                    display: 'block',
                    width: '100%',
                    backgroundColor: 'transparent',
                    color: 'white',
                    border: 'none',
                    padding: '6px 16px',
                    fontSize: 12,
                    cursor: 'pointer',
                    textAlign: 'left',
                    whiteSpace: 'nowrap',
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = '#4a9eff')}
                  onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
                >
                  Copy
                </button>
                {/* Paste */}
                <button
                  onClick={handlePasteCrop}
                  disabled={!getCopiedCropRect()}
                  style={{
                    display: 'block',
                    width: '100%',
                    backgroundColor: 'transparent',
                    color: getCopiedCropRect() ? 'white' : '#666',
                    border: 'none',
                    padding: '6px 16px',
                    fontSize: 12,
                    cursor: getCopiedCropRect() ? 'pointer' : 'default',
                    textAlign: 'left',
                    whiteSpace: 'nowrap',
                  }}
                  onMouseEnter={(e) => {
                    if (getCopiedCropRect()) e.currentTarget.style.backgroundColor = '#4a9eff'
                  }}
                  onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
                >
                  Paste
                </button>
                {/* Separator */}
                <div style={{ height: 1, backgroundColor: '#555', margin: '4px 0' }} />
                {/* Aspect ratio presets */}
                {ASPECT_RATIO_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    onClick={() => applyAspectRatioPreset(preset.value)}
                    style={{
                      display: 'block',
                      width: '100%',
                      backgroundColor: 'transparent',
                      color: 'white',
                      border: 'none',
                      padding: '6px 16px',
                      fontSize: 12,
                      cursor: 'pointer',
                      textAlign: 'left',
                      whiteSpace: 'nowrap',
                    }}
                    onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = '#4a9eff')}
                    onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div style={{ width: 1, height: 16, backgroundColor: '#555' }} />
          <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span>Speed:</span>
            <select
              value={speed}
              onChange={(e) => {
                const newSpeed = parseFloat(e.target.value)
                onSpeedChange(newSpeed)
                // Auto-enable removeAudio when speed is not 1x
                if (newSpeed !== 1) {
                  onRemoveAudioChange(true)
                }
              }}
              style={{
                backgroundColor: '#333',
                color: 'white',
                border: '1px solid #555',
                borderRadius: 3,
                padding: '0px 6px',
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              {SPEED_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <button
            onClick={() => onRemoveAudioChange(!removeAudio)}
            style={{
              backgroundColor: removeAudio ? '#4a9eff' : '#333',
              color: 'white',
              border: '1px solid #555',
              borderRadius: 3,
              padding: '2px 8px',
              fontSize: 12,
              cursor: 'pointer',
            }}
            title={removeAudio ? 'Audio will be removed' : 'Audio will be kept'}
          >
            Mute
          </button>
          <div style={{ width: 1, height: 16, backgroundColor: '#555' }} />
          <button
            onClick={() => onTrimChange(!trim)}
            style={{
              backgroundColor: trim ? '#4a9eff' : '#333',
              color: 'white',
              border: '1px solid #555',
              borderRadius: 3,
              padding: '2px 8px',
              fontSize: 12,
              cursor: 'pointer',
            }}
            title={trim ? 'Trim enabled' : 'Trim disabled'}
          >
            Trim
          </button>
          <label style={{ display: 'flex', alignItems: 'center', gap: 2, opacity: trim ? 1 : 0.5 }}>
            <span>Start:</span>
            <input
              type="text"
              className="crop-input"
              value={trimInputValues.start}
              onChange={(e) => handleTrimInputChange('start', e.target.value)}
              onBlur={() => commitTrimInput('start')}
              onKeyDown={(e) => handleTrimInputKeyDown(e, 'start')}
              onFocus={(e) => e.target.select()}
              disabled={!trim}
              style={{
                width: 45,
                padding: '2px 4px',
                backgroundColor: trim ? 'white' : '#666',
                color: trim ? 'black' : '#999',
                border: '1px solid #555',
                borderRadius: 3,
                fontSize: 12,
                textAlign: 'right',
              }}
            />
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 2, opacity: trim ? 1 : 0.5 }}>
            <span>End:</span>
            <input
              type="text"
              className="crop-input"
              value={trimInputValues.end}
              onChange={(e) => handleTrimInputChange('end', e.target.value)}
              onBlur={() => commitTrimInput('end')}
              onKeyDown={(e) => handleTrimInputKeyDown(e, 'end')}
              onFocus={(e) => e.target.select()}
              disabled={!trim}
              style={{
                width: 45,
                padding: '2px 4px',
                backgroundColor: trim ? 'white' : '#666',
                color: trim ? 'black' : '#999',
                border: '1px solid #555',
                borderRadius: 3,
                fontSize: 12,
                textAlign: 'right',
              }}
            />
          </label>
        </div>
        {/* Playback controls row */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            onClick={togglePlay}
            style={{
              background: 'none',
              border: 'none',
              color: 'white',
              cursor: 'pointer',
              fontSize: 14,
              padding: '0 4px',
            }}
          >
            {isPlaying ? '⏸' : '▶'}
          </button>
          <button
            onClick={setTrimStartFromPlayhead}
            disabled={!trim}
            style={{
              background: 'none',
              border: '1px solid',
              borderColor: trim ? '#4a9eff' : '#555',
              color: trim ? '#4a9eff' : '#666',
              cursor: trim ? 'pointer' : 'default',
              fontSize: 10,
              padding: '2px 4px',
              borderRadius: 3,
              opacity: trim ? 1 : 0.5,
            }}
            title="Set trim start from current position"
          >
            [
          </button>
          <div ref={timelineRef} style={{ position: 'relative', flex: 1, minWidth: 120, marginTop: -4 }}>
            <style>{`
              .video-timeline-slider::-webkit-slider-thumb {
                -webkit-appearance: none;
                appearance: none;
                width: 4px;
                height: 14px;
                background: white;
                cursor: pointer;
                border-radius: 0px;
                margin-top: -5px;
              }
              .video-timeline-slider::-moz-range-thumb {
                width: 4px;
                height: 14px;
                background: white;
                cursor: pointer;
                border-radius: 0px;
                border: none;
              }
              .video-timeline-slider::-webkit-slider-runnable-track {
                height: 4px;
                background: rgba(255,255,255,0.3);
                border-radius: 2px;
              }
              .video-timeline-slider::-moz-range-track {
                height: 4px;
                background: rgba(255,255,255,0.3);
                border-radius: 2px;
              }
            `}</style>
            <input
              type="range"
              className="video-timeline-slider"
              min={0}
              max={duration || 100}
              step={0.1}
              value={currentTime}
              onChange={handleSeek}
              style={{
                width: '100%',
                height: 4,
                cursor: 'pointer',
                WebkitAppearance: 'none',
                appearance: 'none',
                background: 'rgba(255,255,255,0.3)',
                borderRadius: 2,
              }}
            />
            {/* Trim start/end markers */}
            {trim && duration > 0 && (
              <>
                <div
                  onMouseDown={handleTrimMarkerMouseDown('start')}
                  style={{
                    position: 'absolute',
                    left: `calc(2px + ${(trimStart / duration) * 100}% - ${(trimStart / duration) * 4}px)`,
                    top: 16,
                    transform: 'translateX(-50%)',
                    padding: '0px 6px',
                    cursor: 'ew-resize',
                  }}
                  title={`Trim start: ${trimStart.toFixed(1)}s`}
                >
                  <div
                    style={{
                      width: 0,
                      height: 0,
                      borderLeft: '5px solid transparent',
                      borderRight: '5px solid transparent',
                      borderBottom: '6px solid white',
                    }}
                  />
                </div>
                <div
                  onMouseDown={handleTrimMarkerMouseDown('end')}
                  style={{
                    position: 'absolute',
                    left: `calc(2px + ${(trimEnd / duration) * 100}% - ${(trimEnd / duration) * 4}px)`,
                    top: 16,
                    transform: 'translateX(-50%)',
                    padding: '0px 6px',
                    cursor: 'ew-resize',
                  }}
                  title={`Trim end: ${trimEnd.toFixed(1)}s`}
                >
                  <div
                    style={{
                      width: 0,
                      height: 0,
                      borderLeft: '5px solid transparent',
                      borderRight: '5px solid transparent',
                      borderBottom: '6px solid white',
                    }}
                  />
                </div>
                <span
                  style={{
                    position: 'absolute',
                    left: `calc(2px + ${((trimStart + trimEnd) / 2 / duration) * 100}% - ${((trimStart + trimEnd) / 2 / duration) * 4}px)`,
                    top: 13,
                    transform: 'translateX(-50%)',
                    fontSize: 9,
                    color: 'white',
                    whiteSpace: 'nowrap',
                    pointerEvents: 'none',
                  }}
                >
                  {((trimEnd - trimStart) / speed).toFixed(1)}s
                </span>
              </>
            )}
          </div>
          <button
            onClick={setTrimEndFromPlayhead}
            disabled={!trim}
            style={{
              background: 'none',
              border: '1px solid',
              borderColor: trim ? '#4a9eff' : '#555',
              color: trim ? '#4a9eff' : '#666',
              cursor: trim ? 'pointer' : 'default',
              fontSize: 10,
              padding: '2px 4px',
              borderRadius: 3,
              opacity: trim ? 1 : 0.5,
            }}
            title="Set trim end from current position"
          >
            ]
          </button>
          <span style={{ fontSize: 11, fontFamily: 'monospace', minWidth: 75 }}>
            {formatTime(currentTime)} / {formatTime(duration)}
          </span>
        </div>
        {/* Instructions row */}
        <div style={{ textAlign: 'center', opacity: 0.8 }}>
          Press Enter to apply, Escape to cancel
        </div>
      </div>
    </div>
  )
}
