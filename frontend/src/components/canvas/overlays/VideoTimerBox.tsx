import { useEffect, useMemo, useRef, useState } from 'react'
import { CropRect, VideoTimer } from '../../../types'

/**
 * The timer overlay in the video editor: a running clock showing the time in the original video,
 * placed relative to the top-right corner of the crop. Here it's a preview drawn over the video;
 * applying the edit has the server draw it into the video (timerFilter in the backend's
 * services/videoProcessing.ts), in the same font, format and place.
 */

// Video-safe colours: every channel inside the 16-235 range video keeps, so they
// don't clip when encoded. Red and blue are the strongest that range allows.
const DEFAULT_TIMER_COLOR = '#ebebeb'
export const TIMER_COLORS: { name: string; value: string }[] = [
  { name: 'Black', value: '#101010' },
  { name: 'White', value: DEFAULT_TIMER_COLOR },
  { name: 'Dark grey', value: '#404040' },
  { name: 'Grey', value: '#808080' },
  { name: 'Light grey', value: '#c0c0c0' },
  { name: 'Red', value: '#eb1010' },
  { name: 'Blue', value: '#1010eb' },
]

const MIN_FONT_SIZE = 6
const HANDLE_SIZE = 8
const SWATCH_SIZE = 14
const SELECTED_COLOR = '#4a9eff'

// The font the server draws the timer in, served by it
const FONT_FAMILY = 'GswsTimer'
const FONT_STACK = `${FONT_FAMILY}, "DejaVu Sans", Verdana, sans-serif`
let fontLoad: Promise<void> | null = null

/** Loads the timer font (once). Resolves either way: without it the preview uses a fallback. */
function loadTimerFont(): Promise<void> {
  if (!fontLoad) {
    const face = new FontFace(FONT_FAMILY, 'url(/api/fonts/timer.ttf?v=3)')
    fontLoad = face.load().then(
      (loaded) => { document.fonts.add(loaded) },
      (err) => { console.warn('Timer font failed to load, using a fallback:', err) },
    )
  }
  return fontLoad
}

interface TextMetrics {
  /** Width of the timer's text, as a multiple of the font size */
  width: number
  /** Height of the digits above the baseline, as a multiple of the font size */
  ascent: number
}

/** Measures the timer's text. The font's digits are all one width, so any time measures the same. */
function measureText(text: string): TextMetrics {
  const ctx = document.createElement('canvas').getContext('2d')
  if (!ctx) return { width: text.length * 0.65, ascent: 0.73 }
  ctx.font = `100px ${FONT_STACK}`
  return { width: ctx.measureText(text).width / 100, ascent: ctx.measureText('0').actualBoundingBoxAscent / 100 }
}

/**
 * The timer's text at a time in the video: minutes:seconds:hundredths, or seconds:hundredths
 * for a video under a minute.
 */
export function formatTimerText(seconds: number, videoDuration: number): string {
  // Whole hundredths of a second, nudged so a time like 1.01 doesn't fall to 1.00 in floating point
  const hundredths = Math.max(0, Math.floor((Number.isFinite(seconds) ? seconds : 0) * 100 + 0.0001))
  const text = `${String(Math.floor(hundredths / 100) % 60).padStart(2, '0')}:${String(hundredths % 100).padStart(2, '0')}`
  if (!(videoDuration >= 60)) return text
  const minuteDigits = Math.max(2, String(Math.floor(videoDuration / 60)).length)
  return `${String(Math.floor(hundredths / 6000)).padStart(minuteDigits, '0')}:${text}`
}

/** A new timer for a crop: in its top-right corner, sized to the crop */
export function defaultTimer(cropRect: CropRect): VideoTimer {
  const fontSize = Math.max(12, Math.round(cropRect.height * 0.08))
  const margin = Math.round(fontSize * 0.5)
  return { right: margin, top: margin, fontSize, color: DEFAULT_TIMER_COLOR }
}

interface VideoTimerBoxProps {
  timer: VideoTimer
  /** The crop the timer is placed in, in source video pixels */
  cropRect: CropRect
  /** The crop's top-right corner on screen, relative to the editor */
  cropScreenRight: number
  cropScreenTop: number
  /** Screen pixels per source video pixel */
  scaleX: number
  scaleY: number
  /** Length of the whole video, which decides whether minutes are shown */
  videoDuration: number
  /** The editor's video, whose time the timer shows */
  videoRef: React.RefObject<HTMLVideoElement>
  selected: boolean
  onSelect: (selected: boolean) => void
  onChange: (timer: VideoTimer) => void
}

type Corner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'

export default function VideoTimerBox({
  timer, cropRect, cropScreenRight, cropScreenTop, scaleX, scaleY, videoDuration, videoRef,
  selected, onSelect, onChange,
}: VideoTimerBoxProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const textRef = useRef<SVGTextElement>(null)
  const [fontLoaded, setFontLoaded] = useState(false)
  const endDragRef = useRef<(() => void) | null>(null)

  // Measure again once the real font is in
  useEffect(() => {
    let cancelled = false
    void loadTimerFont().then(() => { if (!cancelled) setFontLoaded(true) })
    return () => { cancelled = true }
  }, [])

  // Stop following the mouse if the timer goes away mid-drag
  useEffect(() => () => endDragRef.current?.(), [])

  // Follow the video's time. Set straight into the text node each frame: timeupdate events come
  // only a few times a second, and re-rendering at frame rate would be wasteful.
  useEffect(() => {
    let frame = 0
    let shown = ''
    const tick = () => {
      const text = formatTimerText(videoRef.current?.currentTime ?? 0, videoDuration)
      if (text !== shown && textRef.current) {
        textRef.current.textContent = text
        shown = text
      }
      frame = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(frame)
  }, [videoRef, videoDuration])

  // Clicking anywhere else deselects
  useEffect(() => {
    if (!selected) return
    const handleMouseDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) onSelect(false)
    }
    document.addEventListener('mousedown', handleMouseDown, true)
    return () => document.removeEventListener('mousedown', handleMouseDown, true)
  }, [selected, onSelect])

  // The box is the text's exact extent: as wide as its characters, as tall as its digits
  const sampleText = formatTimerText(0, videoDuration)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- measured again once the font is in
  const metrics = useMemo(() => measureText(sampleText), [sampleText, fontLoaded])
  const sizeOf = (fontSize: number) => ({
    width: metrics.width * fontSize,
    height: metrics.ascent * fontSize,
  })
  const { width, height } = sizeOf(timer.fontSize)

  /** Keeps the timer inside the crop, where it fits */
  const clamp = (t: VideoTimer): VideoTimer => {
    const size = sizeOf(t.fontSize)
    return {
      ...t,
      right: Math.max(0, Math.min(t.right, cropRect.width - size.width)),
      top: Math.max(0, Math.min(t.top, cropRect.height - size.height)),
    }
  }

  const followMouse = (e: React.MouseEvent, onMove: (dx: number, dy: number) => void) => {
    e.preventDefault()
    e.stopPropagation()
    // preventDefault also stops focus moving, so commit any field being edited
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    onSelect(true)
    const startX = e.clientX
    const startY = e.clientY
    // In source video pixels
    const handleMove = (ev: MouseEvent) => onMove((ev.clientX - startX) / scaleX, (ev.clientY - startY) / scaleY)
    const end = () => {
      document.removeEventListener('mousemove', handleMove)
      document.removeEventListener('mouseup', end)
      endDragRef.current = null
    }
    document.addEventListener('mousemove', handleMove)
    document.addEventListener('mouseup', end)
    endDragRef.current = end
  }

  const startMove = (e: React.MouseEvent) => {
    if (e.button !== 0) return
    const start = timer
    followMouse(e, (dx, dy) => onChange(clamp({ ...start, right: start.right - dx, top: start.top + dy })))
  }

  // Resizing scales the text (the box keeps its shape), with the opposite corner staying put
  const startResize = (e: React.MouseEvent, corner: Corner) => {
    if (e.button !== 0) return
    const start = timer
    const startSize = sizeOf(start.fontSize)
    const fromLeft = corner.endsWith('left')
    const fromTop = corner.startsWith('top')
    followMouse(e, (dx, dy) => {
      const grownW = startSize.width + (fromLeft ? -dx : dx)
      const grownH = startSize.height + (fromTop ? -dy : dy)
      const scale = Math.max(grownW / startSize.width, grownH / startSize.height)
      // No bigger than fits in the crop
      const maxFontSize = Math.min(cropRect.width / metrics.width, cropRect.height / metrics.ascent)
      const fontSize = Math.max(MIN_FONT_SIZE, Math.min(start.fontSize * scale, maxFontSize))
      const size = sizeOf(fontSize)
      onChange(clamp({
        ...start,
        fontSize,
        right: fromLeft ? start.right : start.right - (size.width - startSize.width),
        top: fromTop ? start.top - (size.height - startSize.height) : start.top,
      }))
    })
  }

  const screenW = width * scaleX
  const screenH = height * scaleY
  const left = cropScreenRight - (timer.right + width) * scaleX
  const top = cropScreenTop + timer.top * scaleY

  const corners: { corner: Corner; x: number; y: number; cursor: string }[] = [
    { corner: 'top-left', x: 0, y: 0, cursor: 'nwse-resize' },
    { corner: 'top-right', x: screenW, y: 0, cursor: 'nesw-resize' },
    { corner: 'bottom-left', x: 0, y: screenH, cursor: 'nesw-resize' },
    { corner: 'bottom-right', x: screenW, y: screenH, cursor: 'nwse-resize' },
  ]
  // Room around the text for the selection frame
  const pad = 4

  return (
    <div ref={rootRef} style={{ position: 'absolute', left, top, width: screenW, height: screenH }}>
      {/* The frame: drag it to move the timer */}
      <div
        onMouseDown={startMove}
        title="Timer: drag to move, drag a corner to resize"
        style={{
          position: 'absolute',
          left: -pad,
          top: -pad,
          width: screenW + 2 * pad,
          height: screenH + 2 * pad,
          boxSizing: 'border-box',
          border: `1px ${selected ? 'solid' : 'dashed'} ${selected ? SELECTED_COLOR : 'rgba(255, 255, 255, 0.6)'}`,
          cursor: 'move',
        }}
      />
      {/* The text, in source video pixels stretched to the screen like the video is */}
      <svg
        width={screenW}
        height={screenH}
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        style={{ position: 'absolute', left: 0, top: 0, overflow: 'visible', pointerEvents: 'none' }}
      >
        <text
          ref={textRef}
          x={width}
          y={height}
          textAnchor="end"
          fontFamily={FONT_STACK}
          fontSize={timer.fontSize}
          fill={timer.color}
        />
      </svg>
      {selected && (
        <>
          {corners.map(({ corner, x, y, cursor }) => (
            <div
              key={corner}
              onMouseDown={(e) => startResize(e, corner)}
              style={{
                position: 'absolute',
                left: (x === 0 ? -pad : x + pad) - HANDLE_SIZE / 2,
                top: (y === 0 ? -pad : y + pad) - HANDLE_SIZE / 2,
                width: HANDLE_SIZE,
                height: HANDLE_SIZE,
                boxSizing: 'border-box',
                backgroundColor: 'white',
                border: `1px solid ${SELECTED_COLOR}`,
                cursor,
              }}
            />
          ))}
          {/* Colour choices */}
          <div
            onMouseDown={(e) => e.stopPropagation()}
            style={{
              position: 'absolute',
              left: -pad,
              top: screenH + pad + 8,
              display: 'flex',
              gap: 4,
              padding: 4,
              backgroundColor: 'rgba(0, 0, 0, 0.85)',
              borderRadius: 4,
            }}
          >
            {TIMER_COLORS.map(({ name, value }) => (
              <button
                key={value}
                title={name}
                onClick={() => onChange({ ...timer, color: value })}
                style={{
                  width: SWATCH_SIZE,
                  height: SWATCH_SIZE,
                  padding: 0,
                  backgroundColor: value,
                  border: timer.color === value ? `2px solid ${SELECTED_COLOR}` : '1px solid #888',
                  borderRadius: 2,
                  cursor: 'pointer',
                }}
              />
            ))}
          </div>
        </>
      )}
    </div>
  )
}
