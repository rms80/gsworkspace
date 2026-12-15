import { useState, useEffect, useRef, useCallback } from 'react'
import { v4 as uuidv4 } from 'uuid'
import { CanvasItem, VideoItem } from '../types'
import { bakeVideoEdits } from '../api/videoTools'
import type { TimelinePoint } from '../components/canvas/overlays/VideoRetimeOverlay'

/**
 * The Cut to Clips tool's state: the cuts being set up on a video, and the rendering of the
 * clips once applied. The video itself isn't changed: each span between cuts that's switched on
 * becomes a new video, tiled to the right of the original. Nothing is kept once the tool closes.
 */

interface UseVideoCutModeParams {
  items: CanvasItem[]
  sceneId: string
  onAddVideoAt: (id: string, x: number, y: number, src: string, width: number, height: number, name?: string, fileSize?: number, originalWidth?: number, originalHeight?: number) => void
}

/** A clip waiting to be, or being, rendered on the server, shown on the canvas where it will go */
export interface VideoCutJob {
  id: string
  rect: { x: number; y: number; width: number; height: number }
  /** Still waiting for the clips before it */
  queued: boolean
  /** Percent done; null before any is known */
  progress: number | null
}

export interface VideoCutMode {
  /** The video being cut up */
  cuttingVideoId: string | null
  /** The spans' starts, in order, the first at time 0; a span that's `off` makes no clip */
  points: TimelinePoint[]
  setPoints: (points: TimelinePoint[]) => void
  start: (videoId: string) => void
  /** Makes the clips; duration is the video's length, which ends the last span */
  apply: (duration: number) => void
  cancel: () => void
  jobs: VideoCutJob[]
  cancelJob: (id: string) => void
}

const START: TimelinePoint[] = [{ time: 0, speed: 1 }]
/** Clips are laid out in rows of this many, with this gap between them */
const TILE_COLUMNS = 4
const TILE_GAP = 20

export function useVideoCutMode({ items, sceneId, onAddVideoAt }: UseVideoCutModeParams): VideoCutMode {
  const [cuttingVideoId, setCuttingVideoId] = useState<string | null>(null)
  const [points, setPoints] = useState<TimelinePoint[]>(START)
  const [jobs, setJobs] = useState<VideoCutJob[]>([])
  const abortsRef = useRef<Map<string, AbortController>>(new Map())

  const start = useCallback((videoId: string) => {
    const item = items.find((i) => i.id === videoId)
    if (!item || item.type !== 'video') return
    setPoints(START)
    setCuttingVideoId(videoId)
  }, [items])

  const cancel = useCallback(() => {
    setCuttingVideoId(null)
    setPoints(START)
  }, [])

  const removeJob = (id: string) => {
    abortsRef.current.delete(id)
    setJobs((prev) => prev.filter((j) => j.id !== id))
  }

  const apply = useCallback((duration: number) => {
    const item = items.find((i) => i.id === cuttingVideoId) as VideoItem | undefined
    const spans = points
      .map((p, i) => ({ start: p.time, end: Math.min(duration, points[i + 1]?.time ?? duration), off: !!p.off }))
      .filter((s) => !s.off && s.end - s.start > 0.01)
    cancel()
    if (!item || item.type !== 'video' || !(duration > 0) || spans.length === 0) return

    // Tiled to the right of the original, each as big as it is
    const width = item.width * (item.scaleX ?? 1)
    const height = item.height * (item.scaleY ?? 1)
    const clips = spans.map((span, i) => ({
      ...span,
      id: uuidv4(),
      name: `${item.name || 'Video'}_clip${i + 1}`,
      rect: {
        x: item.x + (width + TILE_GAP) * (1 + (i % TILE_COLUMNS)),
        y: item.y + (height + TILE_GAP) * Math.floor(i / TILE_COLUMNS),
        width,
        height,
      },
    }))
    clips.forEach((c) => abortsRef.current.set(c.id, new AbortController()))
    setJobs((prev) => [...prev, ...clips.map((c) => ({ id: c.id, rect: c.rect, queued: true, progress: null }))])

    // One at a time, so the server isn't encoding them all at once
    void (async () => {
      const failed: string[] = []
      for (const clip of clips) {
        const abort = abortsRef.current.get(clip.id)
        if (!abort || abort.signal.aborted) continue
        setJobs((prev) => prev.map((j) => (j.id === clip.id ? { ...j, queued: false } : j)))
        try {
          const result = await bakeVideoEdits(
            sceneId, item.id, clip.id, { trim: { start: clip.start, end: clip.end } }, false,
            (fraction) => {
              const progress = Math.round(Math.max(0, Math.min(1, fraction)) * 100)
              setJobs((prev) => prev.map((j) => (j.id === clip.id ? { ...j, progress } : j)))
            },
            abort.signal,
          )
          if (!abort.signal.aborted) {
            const { rect } = clip
            onAddVideoAt(clip.id, rect.x + rect.width / 2, rect.y, result.url, rect.width, rect.height, clip.name, result.fileSize, result.width, result.height)
          }
        } catch (err) {
          if (!abort.signal.aborted) {
            console.error('Failed to cut clip:', err)
            failed.push(clip.name)
          }
        } finally {
          removeJob(clip.id)
        }
      }
      if (failed.length > 0) alert(`Failed to create: ${failed.join(', ')}`)
    })()
  }, [cuttingVideoId, items, points, sceneId, onAddVideoAt, cancel])

  const cancelJob = useCallback((id: string) => {
    abortsRef.current.get(id)?.abort()
    // One still waiting its turn has nothing to stop: it just goes
    setJobs((prev) => prev.filter((j) => j.id !== id || !j.queued))
  }, [])

  // Escape leaves the tool, dropping the cuts (Enter, which makes the clips, is the editor's)
  useEffect(() => {
    if (!cuttingVideoId) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      cancel()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [cuttingVideoId, cancel])

  // Clips belong to the scene they were started in: leaving it stops them
  useEffect(() => () => {
    abortsRef.current.forEach((abort) => abort.abort())
    abortsRef.current.clear()
    setJobs([])
  }, [sceneId])

  return { cuttingVideoId, points, setPoints, start, apply, cancel, jobs, cancelJob }
}
