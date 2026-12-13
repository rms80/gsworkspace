import { useState, useEffect, useCallback, useRef } from 'react'
import { CanvasItem, RetimePoint, VideoItem } from '../types'
import { cropVideo } from '../api/videos'
import { getContentUrl } from '../api/scenes'
import { getVideoExtension } from '../utils/downloadItem'

/**
 * The Adaptive Speed editor's state: the retime points being edited for a video, and the
 * rendering of them once applied. A retime is an edit of its own kind, in place of the
 * Crop / Trim edits: a video has one or the other, rendered to the same edited file.
 */

interface UseVideoRetimeModeParams {
  items: CanvasItem[]
  sceneId: string
  isOffline: boolean
  onUpdateItem: (id: string, changes: Partial<VideoItem>) => void
}

export interface VideoRetimeMode {
  /** The video being edited */
  retimingVideoId: string | null
  /** Its retime points as edited so far: in order, the first at time 0 */
  points: RetimePoint[]
  setPoints: (points: RetimePoint[]) => void
  start: (videoId: string) => void
  apply: () => void
  cancel: () => void
  /** Applies if anything was changed, else just closes the editor */
  applyOrCancel: () => void
  /** The video whose retime is being rendered on the server */
  processingVideoId: string | null
  /** Percent of the rendering done, once the server reports it */
  processingProgress: number | null
  /** Stops the rendering (on the server too) and goes back to editing */
  cancelProcessing: () => void
}

const START: RetimePoint[] = [{ time: 0, speed: 1 }]

const samePoints = (a: RetimePoint[], b: RetimePoint[]) => JSON.stringify(a) === JSON.stringify(b)

/** Whether retime points change anything: all at normal speed is no retime at all */
export const retimeHasEffect = (points: RetimePoint[] | undefined) => !!points?.some((p) => p.speed !== 1)

export function useVideoRetimeMode({ items, sceneId, isOffline, onUpdateItem }: UseVideoRetimeModeParams): VideoRetimeMode {
  const [retimingVideoId, setRetimingVideoId] = useState<string | null>(null)
  const [points, setPoints] = useState<RetimePoint[]>(START)
  const [initialPoints, setInitialPoints] = useState<RetimePoint[]>(START)
  const [processingVideoId, setProcessingVideoId] = useState<string | null>(null)
  const [processingProgress, setProcessingProgress] = useState<number | null>(null)
  // The retime being rendered: what to stop, and what to put back, if it's cancelled
  const processingRef = useRef<{
    itemId: string
    request: AbortController
    retimeBefore: RetimePoint[] | undefined
    points: RetimePoint[]
    initialPoints: RetimePoint[]
  } | null>(null)

  const start = useCallback((videoId: string) => {
    const item = items.find((i) => i.id === videoId)
    if (!item || item.type !== 'video') return
    const current = item.retime?.length ? item.retime : START
    setPoints(current)
    setInitialPoints(current)
    setRetimingVideoId(videoId)
  }, [items])

  const cancel = useCallback(() => {
    setRetimingVideoId(null)
    setPoints(START)
    setInitialPoints(START)
  }, [])

  const apply = useCallback(() => {
    const itemId = retimingVideoId
    const item = items.find((i) => i.id === itemId)
    cancel()
    if (!itemId || !item || item.type !== 'video') return
    if (samePoints(points, initialPoints)) return

    // Everything at normal speed: the video goes back to having no retime
    if (!retimeHasEffect(points)) {
      if (item.retime) onUpdateItem(itemId, { retime: undefined, cropSrc: undefined, cropSrcFileSize: undefined })
      return
    }

    onUpdateItem(itemId, { retime: points })
    // Rendering is the server's job
    if (isOffline) return

    const request = new AbortController()
    processingRef.current = { itemId, request, retimeBefore: item.retime, points, initialPoints }
    setProcessingVideoId(itemId)
    setProcessingProgress(null)
    const finished = () => {
      if (processingRef.current?.request === request) processingRef.current = null
      setProcessingVideoId(null)
    }
    const onProgress = (fraction: number) => {
      if (!request.signal.aborted) setProcessingProgress(Math.floor(fraction * 100))
    }
    cropVideo(
      sceneId, itemId, undefined, undefined, undefined, undefined, getVideoExtension(item.src), undefined,
      onProgress, request.signal, points
    )
      .then(async (result) => {
        if (request.signal.aborted) return
        const url = await getContentUrl(sceneId, itemId, 'video', 'mp4', true)
        if (request.signal.aborted) return
        // A new address each time, so the browser fetches the new file
        const cropSrc = `${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}`
        onUpdateItem(itemId, { cropSrc, cropSrcFileSize: result.fileSize })
        finished()
      })
      .catch((err) => {
        // Cancelled: cancelProcessing has already put things back
        if (request.signal.aborted) return
        console.error('Failed to render the retimed video:', err)
        finished()
      })
  }, [retimingVideoId, items, points, initialPoints, sceneId, isOffline, onUpdateItem, cancel])

  const applyOrCancel = useCallback(() => {
    if (samePoints(points, initialPoints)) cancel()
    else apply()
  }, [points, initialPoints, apply, cancel])

  const cancelProcessing = useCallback(() => {
    const processing = processingRef.current
    if (!processing) return
    processingRef.current = null
    // Ends the request, which has the server stop the render and discard what it had written
    processing.request.abort()
    setProcessingVideoId(null)
    setProcessingProgress(null)
    // Back to how the video was, and into the editor as it was left
    onUpdateItem(processing.itemId, { retime: processing.retimeBefore })
    setPoints(processing.points)
    setInitialPoints(processing.initialPoints)
    setRetimingVideoId(processing.itemId)
  }, [onUpdateItem])

  // Escape leaves the editor without applying (Enter, which applies, is handled with the
  // canvas's other keys)
  useEffect(() => {
    if (!retimingVideoId) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      cancel()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [retimingVideoId, cancel])

  return {
    retimingVideoId, points, setPoints, start, apply, cancel, applyOrCancel,
    processingVideoId, processingProgress, cancelProcessing,
  }
}
