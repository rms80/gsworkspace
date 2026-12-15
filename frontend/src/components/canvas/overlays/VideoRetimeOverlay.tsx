import { useEffect, useRef, useState } from 'react'
import { RetimePoint, VideoItem } from '../../../types'

/** A point on the editor's timeline. In the Cut to Clips tool the span from it on can be `off`. */
export type TimelinePoint = RetimePoint & { off?: boolean }

/**
 * Also the Cut to Clips tool (mode "cut"): the same timeline, where the points are cuts, speeds
 * aren't set, and the bottom of the bar switches each span on or off; applying makes a clip of
 * each span that's on.
 *
 * The Adaptive Speed editor, shown over a video in place of it: the original video, and below it
 * a timeline to scrub along (its upper part) and put retime points on. Clicking a point's line,
 * or the bottom of its stretch of the timeline, selects it: it then has a drag handle and a
 * remove button above it, and a speed menu below. From each point on, the video plays at
 * that point's speed; there's always one at the start. The preview plays at those speeds, and
 * applying has the server render the video that way.
 */

const SPEEDS = [0.25, 0.5, 1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 50]
/** Points are kept at least this far apart, in seconds */
const MIN_GAP = 0.1
const MIN_PANEL_WIDTH = 840
const TRACK_HEIGHT = 42
/** The bottom of the timeline bar selects a stretch; the rest of it scrubs */
const SELECT_HEIGHT = TRACK_HEIGHT / 3
/** Room above the bar for the selected point's drag handle and remove button */
const HANDLE_ROW_HEIGHT = 22
const LABEL_ROW_HEIGHT = 24
/** Speeds the preview can be played at, on top of the retime speeds */
const PREVIEW_RATES = [0.5, 1, 1.5, 2]
/** The most zoomed in the timeline gets: this much of the video across its width */
const MIN_ZOOM = 0.1
/** What Left / Right move by: a frame of a 30 fps video (the editor isn't told the real frame rate) */
const FRAME_STEP = 1 / 30
const ACCENT = '#4a9eff'

const speedLabel = (speed: number) => `${speed}x`

/** Colour of a stretch of the timeline: bluer the slower, redder the faster, grey at normal speed */
function speedColor(speed: number): string {
  if (speed === 1) return '#555'
  const strength = Math.min(1, Math.abs(Math.log2(speed)) / 4)
  return speed > 1
    ? `rgb(${Math.round(110 + 110 * strength)}, ${Math.round(80 - 30 * strength)}, 60)`
    : `rgb(60, ${Math.round(90 + 30 * strength)}, ${Math.round(130 + 90 * strength)})`
}

function formatTime(seconds: number): string {
  const s = Math.max(0, Number.isFinite(seconds) ? seconds : 0)
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`
}

/** The speed the video plays at, at a time in it */
function speedAt(points: RetimePoint[], time: number): number {
  let speed = points[0]?.speed ?? 1
  for (const p of points) {
    if (p.time <= time) speed = p.speed
  }
  return speed
}

/** How long the video is once retimed */
function retimedLength(points: RetimePoint[], duration: number): number {
  let total = 0
  points.forEach((p, i) => {
    if (p.time >= duration) return
    const end = Math.min(duration, points[i + 1]?.time ?? duration)
    total += (end - p.time) / p.speed
  })
  return total
}

interface VideoRetimeOverlayProps {
  item: VideoItem
  /** "cut" makes it the Cut to Clips tool */
  mode?: 'retime' | 'cut'
  /** In order, the first at time 0 */
  points: TimelinePoint[]
  stageScale: number
  stagePos: { x: number; y: number }
  onPointsChange: (points: TimelinePoint[]) => void
  /** Told the video's length */
  onApply: (duration: number) => void
  onCancel: () => void
}

export default function VideoRetimeOverlay({
  item, mode = 'retime', points, stageScale, stagePos, onPointsChange, onApply, onCancel,
}: VideoRetimeOverlayProps) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const trackRef = useRef<HTMLDivElement>(null)
  const [duration, setDuration] = useState(0)
  const [currentTime, setCurrentTime] = useState(0)
  const [isPlaying, setIsPlaying] = useState(false)
  const [selected, setSelected] = useState<number | null>(null)
  /** Where the open speed menu goes on screen, or null when it's closed */
  const [speedMenu, setSpeedMenu] = useState<{ left: number; top?: number; bottom?: number } | null>(null)
  const [previewRate, setPreviewRate] = useState(1)
  /** How much of the video the timeline shows: 1 is all of it, 0.1 a tenth */
  const [zoom, setZoom] = useState(1)
  const [viewStartRaw, setViewStart] = useState(0)
  const endDragRef = useRef<(() => void) | null>(null)
  const pointsRef = useRef(points)
  pointsRef.current = points
  const previewRateRef = useRef(previewRate)
  previewRateRef.current = previewRate

  const viewSpan = duration * zoom
  const viewStart = Math.max(0, Math.min(duration - viewSpan, viewStartRaw))
  const viewRef = useRef({ viewStart, viewSpan, duration })
  viewRef.current = { viewStart, viewSpan, duration }

  // Follow the video: where it is, and playing it at the speed set for that part
  useEffect(() => {
    let frame = 0
    let shownTime = -1
    const tick = () => {
      const video = videoRef.current
      if (video) {
        if (video.currentTime !== shownTime) {
          shownTime = video.currentTime
          setCurrentTime(shownTime)
        }
        // Browsers play no faster than 16x
        const wanted = speedAt(pointsRef.current, video.currentTime) * previewRateRef.current
        const rate = Math.min(16, Math.max(0.0625, wanted))
        if (video.playbackRate !== rate) video.playbackRate = rate
      }
      frame = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(frame)
  }, [])

  // Stop following the mouse if the editor closes mid-drag
  useEffect(() => () => endDragRef.current?.(), [])

  // While playing, a zoomed-in timeline moves on when the video leaves what it shows
  useEffect(() => {
    if (!isPlaying || !(viewSpan > 0)) return
    if (currentTime < viewStart || currentTime > viewStart + viewSpan) {
      setViewStart(currentTime - viewSpan * 0.05)
    }
  }, [isPlaying, currentTime, viewStart, viewSpan])

  // The mouse wheel moves a zoomed-in timeline along
  useEffect(() => {
    const track = trackRef.current
    if (!track) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      e.stopPropagation()
      const view = viewRef.current
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
      // With Shift it zooms: up to zoom in
      if (e.shiftKey) {
        if (delta !== 0) actionsRef.current.zoomBy(delta < 0 ? 1 / 1.2 : 1.2)
        return
      }
      if (!(view.viewSpan > 0) || view.viewSpan >= view.duration) return
      setViewStart(Math.max(0, Math.min(view.duration - view.viewSpan, view.viewStart + (delta / 1000) * view.viewSpan)))
    }
    track.addEventListener('wheel', onWheel, { passive: false })
    return () => track.removeEventListener('wheel', onWheel)
  }, [])

  // Space plays / pauses, C adds a retime point at the current time. Left / Right step a frame; with Shift they go to the previous / next retime point
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const isSpace = e.key === ' ' || e.code === 'Space'
      const isAdd = (e.key === 'c' || e.key === 'C') && !e.shiftKey
      // In the Cut to Clips tool Enter makes the clips (for Adaptive Speed the canvas's keys apply)
      const isApply = e.key === 'Enter' && actionsRef.current.appliesOnEnter
      if (!isSpace && !isAdd && !isApply && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      if (e.ctrlKey || e.metaKey || e.altKey) return
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' ||
        (target.tagName === 'INPUT' && (target as HTMLInputElement).type !== 'range') || target.isContentEditable)) return
      e.preventDefault()
      e.stopImmediatePropagation()
      if (isSpace) {
        // Space never presses a button here: take the focus off whatever has it
        if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) document.activeElement.blur()
        if (!e.repeat) actionsRef.current.togglePlay()
        return
      }
      if (isApply) {
        if (!e.repeat) actionsRef.current.apply()
        return
      }
      if (isAdd) {
        if (!e.repeat) actionsRef.current.addPoint()
        return
      }
      const direction = e.key === 'ArrowLeft' ? -1 : 1
      if (e.shiftKey) actionsRef.current.selectNeighbour(direction)
      else actionsRef.current.stepFrame(direction)
    }
    // Buttons are pressed when Space is let go, so that's swallowed too
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key !== ' ' && e.code !== 'Space') return
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'TEXTAREA' || target.isContentEditable ||
        (target.tagName === 'INPUT' && (target as HTMLInputElement).type !== 'range'))) return
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('keyup', onKeyUp, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('keyup', onKeyUp, true)
    }
  }, [])

  // Escape closes an open speed menu, not the editor
  useEffect(() => {
    if (!speedMenu) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' && e.key !== 'Enter') return
      e.preventDefault()
      e.stopImmediatePropagation()
      setSpeedMenu(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [speedMenu])

  const isCut = mode === 'cut'
  const scaleX = item.scaleX ?? 1
  const scaleY = item.scaleY ?? 1
  const screenW = item.width * scaleX * stageScale
  const screenH = item.height * scaleY * stageScale
  const left = item.x * stageScale + stagePos.x
  const top = item.y * stageScale + stagePos.y
  const panelW = Math.max(screenW, MIN_PANEL_WIDTH)
  const innerW = panelW - 24

  const seek = (time: number) => {
    const video = videoRef.current
    if (!video || !(duration > 0)) return
    video.currentTime = Math.max(0, Math.min(duration, time))
  }

  const togglePlay = () => {
    const video = videoRef.current
    if (!video) return
    if (video.paused) {
      if (duration > 0 && video.currentTime >= duration - 0.05) video.currentTime = 0
      void video.play().catch(() => { /* the browser refused: stay paused */ })
    } else {
      video.pause()
    }
  }

  /** The time in the video at a mouse position over the timeline (not kept inside what it shows) */
  const timeAtMouse = (clientX: number): number => {
    const rect = trackRef.current?.getBoundingClientRect()
    const view = viewRef.current
    if (!rect || rect.width <= 0 || !(view.duration > 0)) return 0
    return view.viewStart + ((clientX - rect.left) / rect.width) * view.viewSpan
  }
  const shownTimeAtMouse = (clientX: number): number => {
    const view = viewRef.current
    return Math.max(view.viewStart, Math.min(view.viewStart + view.viewSpan, timeAtMouse(clientX)))
  }

  const followMouse = (e: React.MouseEvent, onMove: (clientX: number) => void) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    onMove(e.clientX)
    const handleMove = (ev: MouseEvent) => onMove(ev.clientX)
    const end = () => {
      document.removeEventListener('mousemove', handleMove)
      document.removeEventListener('mouseup', end)
      endDragRef.current = null
    }
    document.addEventListener('mousemove', handleMove)
    document.addEventListener('mouseup', end)
    endDragRef.current = end
  }

  const indexAt = (time: number): number => {
    let index = 0
    points.forEach((p, i) => { if (p.time <= time) index = i })
    return index
  }

  const select = (index: number | null) => {
    setSelected(index)
    setSpeedMenu(null)
  }

  // The bottom of the bar selects the stretch clicked; dragging along the rest moves through the video
  const onTrackMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return
    const rect = e.currentTarget.getBoundingClientRect()
    if (e.clientY - rect.top >= TRACK_HEIGHT - SELECT_HEIGHT) {
      e.preventDefault()
      e.stopPropagation()
      const index = indexAt(shownTimeAtMouse(e.clientX))
      if (isCut) toggleSpan(index)
      else select(index)
      return
    }
    followMouse(e, (clientX) => seek(shownTimeAtMouse(clientX)))
  }

  // Dragging a point's handle moves it, between its neighbours; the video follows, to show where it is
  const startPointDrag = (e: React.MouseEvent, index: number) => {
    const grabbed = pointsRef.current[index]
    if (index === 0 || !grabbed) return
    const offset = timeAtMouse(e.clientX) - grabbed.time
    followMouse(e, (clientX) => {
      const current = pointsRef.current
      if (index >= current.length) return
      const min = current[index - 1].time + MIN_GAP
      const max = (current[index + 1]?.time ?? duration) - MIN_GAP
      if (max < min) return
      const time = Math.max(min, Math.min(max, timeAtMouse(clientX) - offset))
      if (time === current[index].time) return
      onPointsChange(current.map((p, i) => (i === index ? { ...p, time } : p)))
      seek(time)
    })
  }

  // A new point can go wherever there's room between the others
  const canAddPoint = duration > 0 && currentTime < duration - MIN_GAP &&
    points.every((p) => Math.abs(p.time - currentTime) >= MIN_GAP)

  const addPoint = () => {
    if (!canAddPoint) return
    // It starts at the speed already playing there, so adding it changes nothing until it's set
    const added: TimelinePoint = { time: currentTime, speed: speedAt(points, currentTime) }
    if (points[indexAt(currentTime)]?.off) added.off = true
    const next = [...points, added].sort((a, b) => a.time - b.time)
    onPointsChange(next)
    select(next.indexOf(added))
  }

  /** Cut to Clips: switches a span on or off */
  const toggleSpan = (index: number) => {
    onPointsChange(points.map((p, i) => (i === index ? { ...p, off: !p.off } : p)))
  }

  const setSpeed = (index: number, speed: number) => {
    onPointsChange(points.map((p, i) => (i === index ? { ...p, speed } : p)))
  }

  const removePoint = (index: number) => {
    if (index === 0) return
    onPointsChange(points.filter((_, i) => i !== index))
    select(null)
  }

  const changeZoom = (wanted: number) => {
    const next = Math.max(MIN_ZOOM, Math.min(1, wanted))
    // Zooming is about the selected point, else the current time: it stays where it is across
    // the timeline (or goes to the middle, if it was out of view)
    const anchor = selected !== null && points[selected] ? points[selected].time : currentTime
    const at = viewSpan > 0 ? (anchor - viewStart) / viewSpan : 0.5
    const keptAt = at >= 0 && at <= 1 ? at : 0.5
    setZoom(next)
    setViewStart(anchor - keptAt * duration * next)
  }

  /** Brings a time into view on a zoomed-in timeline */
  const reveal = (time: number) => {
    if (time < viewStart || time > viewStart + viewSpan) setViewStart(time - viewSpan / 2)
  }

  const stepFrame = (direction: number) => {
    const video = videoRef.current
    if (!video || !(duration > 0)) return
    video.pause()
    const time = Math.max(0, Math.min(duration, video.currentTime + direction * FRAME_STEP))
    video.currentTime = time
    reveal(time)
  }

  // Selects the point before or after the selected one (or the current time, with none selected) and goes to it
  const selectNeighbour = (direction: number) => {
    let index: number
    if (selected !== null) index = selected + direction
    else index = direction < 0 ? indexAt(currentTime) : indexAt(currentTime) + 1
    index = Math.max(0, Math.min(points.length - 1, index))
    select(index)
    seek(points[index].time)
    reveal(points[index].time)
  }

  // For the listeners set up once
  const actionsRef = useRef({ zoomBy: (_factor: number) => {}, stepFrame, selectNeighbour, togglePlay, addPoint, apply: () => {}, appliesOnEnter: false })
  actionsRef.current = { zoomBy: (factor: number) => changeZoom(zoom * factor), stepFrame, selectNeighbour, togglePlay, addPoint, apply: () => apply(), appliesOnEnter: isCut }

  const openSpeedMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (speedMenu) {
      setSpeedMenu(null)
      return
    }
    const rect = e.currentTarget.getBoundingClientRect()
    const menuHeight = (SPEEDS.length + 1) * 22 + 8
    // Below the button, or above it when there's no room below
    setSpeedMenu(rect.bottom + menuHeight > window.innerHeight && rect.top > menuHeight
      ? { left: rect.left, bottom: window.innerHeight - rect.top + 2 }
      : { left: rect.left, top: rect.bottom + 2 })
  }

  /** Where a time is across the timeline: 0 at its left edge, 1 at its right; outside that when out of view */
  const fraction = (time: number) => (viewSpan > 0 ? (time - viewStart) / viewSpan : 0)
  const buttonStyle: React.CSSProperties = {
    backgroundColor: '#333',
    color: 'white',
    border: '1px solid #555',
    borderRadius: 3,
    padding: '3px 10px',
    fontSize: 12,
    cursor: 'pointer',
  }
  const newLength = retimedLength(points, duration)
  // Cut to Clips: the spans that are on, each to be a clip
  const clipCount = points.filter((p, i) => !p.off && (points[i + 1]?.time ?? duration) > p.time).length
  const canApply = !isCut || (clipCount > 0 && duration > 0)
  const apply = () => { if (canApply) onApply(duration) }
  const selectedPoint = selected !== null ? points[selected] : undefined
  const selectedX = selectedPoint ? fraction(selectedPoint.time) * innerW : 0

  return (
    <div
      style={{
        position: 'absolute',
        left,
        top,
        width: screenW,
        height: screenH,
        pointerEvents: 'auto',
        zIndex: 1000,
        userSelect: 'none',
        WebkitUserSelect: 'none',
      }}
      onDragStart={(e) => e.preventDefault()}
    >
      <video
        ref={videoRef}
        src={item.src}
        style={{ position: 'absolute', width: '100%', height: '100%', objectFit: 'fill', cursor: 'pointer' }}
        muted={item.muted ?? true}
        playsInline
        onClick={togglePlay}
        onLoadedMetadata={(e) => setDuration(Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0)}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
      />
      <div style={{ position: 'absolute', inset: 0, border: `2px solid ${ACCENT}`, pointerEvents: 'none' }} />

      {/* The panel below the video */}
      <div
        style={{
          position: 'absolute',
          left: 0,
          top: screenH + 8,
          width: panelW,
          boxSizing: 'border-box',
          backgroundColor: 'rgba(0, 0, 0, 0.85)',
          borderRadius: 6,
          padding: '8px 12px 8px',
          fontFamily: 'system-ui, sans-serif',
          fontSize: 12,
          color: 'white',
        }}
        onMouseDown={(e) => {
          e.stopPropagation()
          // Clicking the panel's empty areas deselects
          if (!(e.target as HTMLElement).closest('button, input, [data-keeps-selection]')) select(null)
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
          <button onClick={togglePlay} style={{ ...buttonStyle, width: 34 }} title={isPlaying ? 'Pause' : 'Play'}>
            {isPlaying ? '❚❚' : '▶'}
          </button>
          <span style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
            {formatTime(currentTime)} / {formatTime(duration)}
          </span>
          <button
            onClick={addPoint}
            disabled={!canAddPoint}
            style={{ ...buttonStyle, whiteSpace: 'nowrap', opacity: canAddPoint ? 1 : 0.5, cursor: canAddPoint ? 'pointer' : 'not-allowed' }}
            title={isCut ? 'Cut the video at the current time (C)' : "Change the video's speed from the current time on (C)"}
          >
            {isCut ? '+ Add Cut' : '+ Add Retime Point'}
          </button>
          <span style={{ flex: 1 }} />
          {/* Timeline zoom: from all of the video (left) to a tenth of it (right) */}
          <span style={{ display: 'flex', alignItems: 'center', gap: 4, color: '#bbb', whiteSpace: 'nowrap' }} title="Zoom the timeline in (Shift + scroll over it; scroll to move along)">
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={(1 - zoom) / (1 - MIN_ZOOM)}
              onChange={(e) => changeZoom(1 - Number(e.target.value) * (1 - MIN_ZOOM))}
              onMouseUp={(e) => e.currentTarget.blur()}
              style={{ width: 70, margin: 0 }}
            />
            <span style={{ width: 34, fontVariantNumeric: 'tabular-nums' }}>{Number(zoom.toFixed(2))}x</span>
          </span>
          {/* How fast the preview plays, on top of the retime speeds */}
          <span style={{ display: 'flex', gap: 2 }}>
            {PREVIEW_RATES.map((rate) => (
              <button
                key={rate}
                onClick={() => setPreviewRate(rate)}
                title={`Play the preview at ${rate}x`}
                style={{
                  ...buttonStyle,
                  padding: '3px 6px',
                  ...(rate === previewRate ? { backgroundColor: ACCENT, borderColor: ACCENT } : {}),
                }}
              >
                {rate === 0.5 ? '.5x' : `${rate}x`}
              </button>
            ))}
          </span>
          <span style={{ flex: 1 }} />
          {isCut ? (
            <span style={{ color: '#bbb', whiteSpace: 'nowrap' }} title="A new video is made of each span that's switched on">
              {clipCount} {clipCount === 1 ? 'clip' : 'clips'}
            </span>
          ) : (
            <span style={{ color: '#bbb', whiteSpace: 'nowrap' }} title="How long the video is at these speeds">
              New length {formatTime(newLength)}
            </span>
          )}
          <button onClick={onCancel} style={buttonStyle} title="Close without applying (Escape)">Cancel</button>
          <button
            onClick={apply}
            disabled={!canApply}
            style={{ ...buttonStyle, whiteSpace: 'nowrap', backgroundColor: ACCENT, borderColor: ACCENT, opacity: canApply ? 1 : 0.5, cursor: canApply ? 'pointer' : 'not-allowed' }}
            title={isCut ? 'Make a new video of each span (Enter)' : 'Apply (Enter)'}
          >
            {isCut ? 'Create Clips' : 'Apply'}
          </button>
        </div>

        {/* The timeline and the rows above and below it, cut off at the sides when zoomed in */}
        <div style={{ position: 'relative', overflow: 'hidden' }}>
          {/* Above the bar: the selected point's drag handle and remove button */}
          <div style={{ position: 'relative', height: HANDLE_ROW_HEIGHT }}>
            {selected !== null && selected > 0 && selectedPoint && (
              <div
                style={{
                  position: 'absolute',
                  // The handle sits over the line; the remove button beside it, on the left near the right edge
                  left: selectedX - 16,
                  top: 2,
                  height: HANDLE_ROW_HEIGHT - 4,
                  display: 'flex',
                  flexDirection: selectedX > innerW - 44 ? 'row-reverse' : 'row',
                  transform: selectedX > innerW - 44 ? 'translateX(-22px)' : undefined,
                  gap: 2,
                }}
              >
                <div
                  onMouseDown={(e) => startPointDrag(e, selected)}
                  title={`Drag to move this ${isCut ? 'cut' : 'retime point'} (${formatTime(selectedPoint.time)})`}
                  style={{
                    width: 32,
                    boxSizing: 'border-box',
                    backgroundColor: ACCENT,
                    borderRadius: 3,
                    cursor: 'ew-resize',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 9,
                    letterSpacing: 2,
                  }}
                >
                  ◀▶
                </div>
                <button
                  onClick={() => removePoint(selected)}
                  title={isCut ? 'Remove this cut' : 'Remove this retime point'}
                  style={{ ...buttonStyle, width: 20, padding: 0, lineHeight: 1 }}
                >
                  ×
                </button>
              </div>
            )}
          </div>

          {/* The bar: drag along its upper part to move through the video, click its bottom to select a stretch */}
          <div
            ref={trackRef}
            onMouseDown={onTrackMouseDown}
            style={{ position: 'relative', height: TRACK_HEIGHT, cursor: 'pointer' }}
          >
            {/* A stretch per retime point, coloured by its speed */}
            {points.map((p, i) => {
              const start = fraction(p.time)
              const end = fraction(points[i + 1]?.time ?? duration)
              if (end <= start || end <= 0 || start >= 1) return null
              return (
                <div
                  key={`stretch-${i}`}
                  style={{
                    position: 'absolute',
                    left: start * innerW,
                    width: (end - start) * innerW,
                    top: 0,
                    height: '100%',
                    backgroundColor: isCut ? (p.off ? '#2b2b2b' : '#2f6f4a') : speedColor(p.speed),
                    pointerEvents: 'none',
                  }}
                >
                  <div
                    style={{
                      position: 'absolute',
                      left: 0,
                      right: 0,
                      bottom: 0,
                      height: SELECT_HEIGHT,
                      boxSizing: 'border-box',
                      backgroundColor: isCut
                        ? (p.off ? 'rgba(0, 0, 0, 0.4)' : '#46b874')
                        : i === selected ? ACCENT : 'rgba(0, 0, 0, 0.4)',
                      borderTop: '1px solid rgba(255, 255, 255, 0.25)',
                    }}
                  />
                </div>
              )
            })}
            {/* The retime points' lines: click one to select it */}
            {points.map((p, i) => {
              const x = fraction(p.time) * innerW
              if (x < -6 || x > innerW + 6) return null
              return (
                <div
                  key={`point-${i}`}
                  onMouseDown={(e) => {
                    if (e.button !== 0) return
                    e.preventDefault()
                    e.stopPropagation()
                    select(i)
                  }}
                  title={isCut ? (i === 0 ? 'The start' : `Cut at ${formatTime(p.time)}`) : i === 0 ? 'The speed from the start' : `Retime point at ${formatTime(p.time)}`}
                  style={{
                    position: 'absolute',
                    left: x - 5,
                    top: 0,
                    width: 10,
                    height: TRACK_HEIGHT,
                    cursor: 'pointer',
                    display: 'flex',
                    justifyContent: 'center',
                  }}
                >
                  <div style={{ width: i === selected ? 4 : 3, height: '100%', backgroundColor: i === selected ? ACCENT : 'white', borderRadius: 1 }} />
                </div>
              )
            })}
            {/* Where the video is */}
            <div
              style={{
                position: 'absolute',
                left: fraction(currentTime) * innerW - 1,
                top: -4,
                width: 2,
                height: TRACK_HEIGHT - SELECT_HEIGHT + 4,
                backgroundColor: '#ffcc00',
                pointerEvents: 'none',
              }}
            />
          </div>

          {/* Below the bar: each stretch's speed, as a menu for the selected one */}
          <div style={{ position: 'relative', height: LABEL_ROW_HEIGHT, marginTop: 4 }}>
            {points.map((p, i) => {
              const start = Math.max(0, fraction(p.time))
              const end = Math.min(1, fraction(points[i + 1]?.time ?? duration))
              if (end <= start) return null
              const isSelected = !isCut && i === selected
              const width = isCut ? 86 : isSelected ? 58 : 40
              if (!isSelected && (end - start) * innerW < (isCut ? 50 : 30)) return null
              const x = Math.max(0, Math.min(innerW - width, ((start + end) / 2) * innerW - width / 2))
              if (isCut) {
                // The clip this span makes and how long it is, or that it's off; clicking switches it
                const clipNumber = points.slice(0, i + 1).filter((q) => !q.off).length
                const length = (points[i + 1]?.time ?? duration) - p.time
                return (
                  <div
                    key={`speed-${i}`}
                    data-keeps-selection
                    onClick={() => toggleSpan(i)}
                    title={p.off ? 'Off: no clip is made of this span. Click to switch it on.' : 'Click to switch this span off'}
                    style={{
                      position: 'absolute',
                      left: x,
                      top: 0,
                      width,
                      lineHeight: `${LABEL_ROW_HEIGHT - 2}px`,
                      textAlign: 'center',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      color: p.off ? '#777' : '#ccc',
                      cursor: 'pointer',
                    }}
                  >
                    {p.off ? 'off' : `Clip ${clipNumber} · ${length.toFixed(1)}s`}
                  </div>
                )
              }
              return isSelected ? (
                <button
                  key={`speed-${i}`}
                  onClick={openSpeedMenu}
                  title={`Speed from ${formatTime(p.time)} on`}
                  style={{
                    ...buttonStyle,
                    position: 'absolute',
                    left: x,
                    top: 0,
                    width,
                    padding: '2px 4px',
                    borderColor: ACCENT,
                    display: 'flex',
                    justifyContent: 'space-between',
                    zIndex: 1,
                  }}
                >
                  <span>{speedLabel(p.speed)}</span>
                  <span style={{ fontSize: 9, lineHeight: '16px' }}>▼</span>
                </button>
              ) : (
                <div
                  key={`speed-${i}`}
                  data-keeps-selection
                  onClick={() => select(i)}
                  style={{
                    position: 'absolute',
                    left: x,
                    top: 0,
                    width,
                    lineHeight: `${LABEL_ROW_HEIGHT - 2}px`,
                    textAlign: 'center',
                    color: '#ccc',
                    cursor: 'pointer',
                  }}
                >
                  {speedLabel(p.speed)}
                </div>
              )
            })}
          </div>
        </div>
      </div>

      {/* The selected stretch's speed menu. Clicking anywhere off it only closes it. */}
      {speedMenu && selected !== null && selectedPoint && (
        <>
          <div
            style={{ position: 'fixed', inset: 0, zIndex: 1 }}
            onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); setSpeedMenu(null) }}
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setSpeedMenu(null) }}
          />
          <div
            onMouseDown={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              left: speedMenu.left,
              top: speedMenu.top,
              bottom: speedMenu.bottom,
              zIndex: 2,
              minWidth: 58,
              padding: '4px 0',
              backgroundColor: '#2a2a2a',
              border: '1px solid #555',
              borderRadius: 4,
              boxShadow: '0 4px 12px rgba(0, 0, 0, 0.5)',
              fontFamily: 'system-ui, sans-serif',
              fontSize: 12,
              color: 'white',
            }}
          >
            {(SPEEDS.includes(selectedPoint.speed) ? SPEEDS : [selectedPoint.speed, ...SPEEDS]).map((s) => (
              <div
                key={s}
                onClick={() => { setSpeed(selected, s); setSpeedMenu(null) }}
                onMouseEnter={(e) => { e.currentTarget.style.backgroundColor = '#444' }}
                onMouseLeave={(e) => { e.currentTarget.style.backgroundColor = s === selectedPoint.speed ? '#3a3a3a' : 'transparent' }}
                style={{
                  height: 22,
                  lineHeight: '22px',
                  padding: '0 10px',
                  cursor: 'pointer',
                  backgroundColor: s === selectedPoint.speed ? '#3a3a3a' : 'transparent',
                  color: s === selectedPoint.speed ? ACCENT : 'white',
                }}
              >
                {speedLabel(s)}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
