import { useState, useRef } from 'react'
import Konva from 'konva'
import { CanvasItem, SelectionRect, TextItem } from '../types'
import { PDF_MINIMIZED_WIDTH, PDF_MINIMIZED_HEIGHT, TEXTFILE_MINIMIZED_WIDTH, TEXTFILE_MINIMIZED_HEIGHT } from '../constants/canvas'
import { sortByReadingOrder } from '../utils/readingOrder'

interface UseCanvasSelectionParams {
  items: CanvasItem[]
  selectedIds: string[]
  stagePos: { x: number; y: number }
  stageScale: number
  stageRef: React.RefObject<Konva.Stage | null>
  onSelectItems: (ids: string[]) => void
  croppingImageId: string | null
  applyCrop: () => void
  croppingVideoId: string | null
  applyOrCancelVideoCrop: () => void
  multiCropActive: boolean
  applyMultiCrop: () => void
  resolutionActive: boolean
  cancelResolution: () => void
}

export interface CanvasSelection {
  selectionRect: SelectionRect | null
  isSelecting: boolean
  handleStageClick: (e: Konva.KonvaEventObject<MouseEvent>) => void
  handleMouseDown: (e: Konva.KonvaEventObject<MouseEvent>) => void
  handleMouseMove: (e: Konva.KonvaEventObject<MouseEvent>) => void
  handleMouseUp: () => void
  handleItemClick: (e: Konva.KonvaEventObject<MouseEvent>, id: string) => void
}

export function useCanvasSelection({
  items,
  selectedIds,
  stagePos,
  stageScale,
  stageRef,
  onSelectItems,
  croppingImageId,
  applyCrop,
  croppingVideoId,
  applyOrCancelVideoCrop,
  multiCropActive,
  applyMultiCrop,
  resolutionActive,
  cancelResolution,
}: UseCanvasSelectionParams): CanvasSelection {
  const [selectionRect, setSelectionRect] = useState<SelectionRect | null>(null)
  const [isSelecting, setIsSelecting] = useState(false)
  const selectionStartRef = useRef({ x: 0, y: 0 })
  const marqueeModifierRef = useRef<'shift' | 'ctrl' | null>(null)
  const marqueeBaseSelectionRef = useRef<string[]>([])

  const handleStageClick = (e: Konva.KonvaEventObject<MouseEvent>) => {
    // Only handle left-click; right-click opens context menu without changing selection
    if (e.evt.button !== 0) return
    // If in image crop mode and clicking on empty canvas, apply crop
    if (croppingImageId) {
      if (e.target === stageRef.current) {
        applyCrop()
      }
      return
    }
    // If in video crop mode and clicking on empty canvas, apply or cancel crop
    if (croppingVideoId) {
      if (e.target === stageRef.current) {
        applyOrCancelVideoCrop()
      }
      return
    }
    // If in multi-crop mode and clicking on empty canvas, apply crop
    if (multiCropActive) {
      if (e.target === stageRef.current) {
        applyMultiCrop()
      }
      return
    }
    // Set Resolution bakes a resize, so clicking on empty canvas cancels rather than applies
    if (resolutionActive && e.target === stageRef.current) {
      cancelResolution()
      return
    }
    if (e.target !== stageRef.current) return
    if (e.evt.shiftKey || e.evt.ctrlKey || e.evt.metaKey) return
    onSelectItems([])
  }

  const handleMouseDown = (e: Konva.KonvaEventObject<MouseEvent>) => {
    if (e.evt.button !== 0) return
    if (e.target !== stageRef.current) return

    const stage = stageRef.current
    if (!stage) return
    const pointer = stage.getPointerPosition()
    if (!pointer) return

    const pos = {
      x: (pointer.x - stagePos.x) / stageScale,
      y: (pointer.y - stagePos.y) / stageScale,
    }

    selectionStartRef.current = pos
    marqueeModifierRef.current = e.evt.shiftKey ? 'shift' : (e.evt.ctrlKey || e.evt.metaKey) ? 'ctrl' : null
    marqueeBaseSelectionRef.current = [...selectedIds]
    setSelectionRect({ x: pos.x, y: pos.y, width: 0, height: 0 })
    setIsSelecting(true)
  }

  const handleMouseMove = (_e: Konva.KonvaEventObject<MouseEvent>) => {
    if (!isSelecting) return

    const stage = stageRef.current
    if (!stage) return
    const pointer = stage.getPointerPosition()
    if (!pointer) return

    const pos = {
      x: (pointer.x - stagePos.x) / stageScale,
      y: (pointer.y - stagePos.y) / stageScale,
    }

    setSelectionRect({
      x: Math.min(selectionStartRef.current.x, pos.x),
      y: Math.min(selectionStartRef.current.y, pos.y),
      width: Math.abs(pos.x - selectionStartRef.current.x),
      height: Math.abs(pos.y - selectionStartRef.current.y),
    })
  }

  const handleMouseUp = () => {
    if (!isSelecting || !selectionRect) {
      setIsSelecting(false)
      setSelectionRect(null)
      return
    }

    // Marqueed items are ordered by layout (reading order), not scene order, since the selection
    // order matters to operations like Create GIF (frame order) and MultiCrop (reference image)
    const foundIds = sortByReadingOrder(items
      .filter((item) => {
        // A docked robot is a side panel, not on the canvas
        if (item.type === 'coding-robot' && item.dock) return false
        const isMinimizedPdf = item.type === 'pdf' && item.minimized
        const isMinimizedTextFile = item.type === 'text-file' && item.minimized
        let w = isMinimizedPdf ? PDF_MINIMIZED_WIDTH : isMinimizedTextFile ? TEXTFILE_MINIMIZED_WIDTH : item.width
        let h = isMinimizedPdf ? PDF_MINIMIZED_HEIGHT : isMinimizedTextFile ? TEXTFILE_MINIMIZED_HEIGHT : item.height
        // Text items: use actual visual height (text content + padding) instead of stored height
        if (item.type === 'text') {
          const padding = 8
          const measured = new Konva.Text({
            text: (item as TextItem).text,
            fontSize: (item as TextItem).fontSize,
            width: item.width,
          })
          h = measured.height() + padding * 2
          w = item.width + padding * 2
        }
        const itemRight = item.x + w
        const itemBottom = item.y + h
        return (
          item.x < selectionRect.x + selectionRect.width &&
          itemRight > selectionRect.x &&
          item.y < selectionRect.y + selectionRect.height &&
          itemBottom > selectionRect.y
        )
      }))
      .map((item) => item.id)

    const base = marqueeBaseSelectionRef.current
    if (marqueeModifierRef.current === 'shift') {
      // Add marqueed items after the existing selection
      onSelectItems([...new Set([...base, ...foundIds])])
    } else if (marqueeModifierRef.current === 'ctrl') {
      // Subtract marqueed items from existing selection
      const removeSet = new Set(foundIds)
      onSelectItems(base.filter((id) => !removeSet.has(id)))
    } else {
      onSelectItems(foundIds)
    }
    setIsSelecting(false)
    setSelectionRect(null)
  }

  const handleItemClick = (e: Konva.KonvaEventObject<MouseEvent>, id: string) => {
    e.cancelBubble = true
    // Only handle left-click; right-click opens context menu without changing selection
    if (e.evt.button !== 0) return
    const metaPressed = e.evt.shiftKey || e.evt.ctrlKey || e.evt.metaKey
    const isSelected = selectedIds.includes(id)

    if (metaPressed && isSelected) {
      onSelectItems(selectedIds.filter((selectedId) => selectedId !== id))
    } else if (metaPressed) {
      onSelectItems([...selectedIds, id])
    } else {
      onSelectItems([id])
    }
  }

  return {
    selectionRect,
    isSelecting,
    handleStageClick,
    handleMouseDown,
    handleMouseMove,
    handleMouseUp,
    handleItemClick,
  }
}
