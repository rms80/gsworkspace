import { useState, useRef, useEffect, useCallback, useMemo, forwardRef, useImperativeHandle } from 'react'
import { Stage, Layer, Rect, Group, Text, Transformer } from 'react-konva'
import Konva from 'konva'
import { v4 as uuidv4 } from 'uuid'
import { marked } from 'marked'
import { CanvasItem, TextItem, ImageItem, VideoItem, PromptItem, ImageGenPromptItem, HTMLGenPromptItem, PdfItem, TextFileItem, Model3DItem, SplatItem, CodingRobotItem, RobotDock } from '../types'
import { CodingRobotSessionView } from '../hooks/useCodingRobotManager'
import { pickRobotFolder } from '../utils/robotFolder'
import { openServerFolder } from '../api/agentSessions'
import { config } from '../config'
import { uploadImage, getImageDimensions } from '../api/images'
import { readFileAsDataUrl } from '../utils/fileRead'
import { uploadPdf, uploadPdfThumbnail } from '../api/pdfs'
import { uploadTextFile } from '../api/textfiles'
import { ACTIVE_WORKSPACE } from '../api/workspace'
import { renderPdfPageToDataUrl } from '../utils/pdfThumbnail'
import { parseCsv } from '../utils/csvParser'
import { isVideoFile } from '../api/videos'
import { refreshLlmCapabilities, useLlmCapabilities } from '../api/llmCapabilities'
import { isModel3DFile, uploadModel3D, getModel3DFormat } from '../api/models3d'
import { isSplatFile, uploadSplat } from '../api/splats'
import { convertToVideo } from '../utils/sceneOperations'
import CanvasContextMenu from './canvas/menus/CanvasContextMenu'
import ModelSelectorMenu from './canvas/menus/ModelSelectorMenu'
import ImageContextMenu from './canvas/menus/ImageContextMenu'
import VideoContextMenu from './canvas/menus/VideoContextMenu'
import PdfContextMenu from './canvas/menus/PdfContextMenu'
import TextFileContextMenu from './canvas/menus/TextFileContextMenu'
import TextContextMenu from './canvas/menus/TextContextMenu'
import HtmlExportMenu from './canvas/menus/HtmlExportMenu'
import MultiSelectContextMenu from './canvas/menus/MultiSelectContextMenu'
import TextItemRenderer from './canvas/items/TextItemRenderer'
import ImageItemRenderer from './canvas/items/ImageItemRenderer'
import VideoItemRenderer from './canvas/items/VideoItemRenderer'
import PromptItemRenderer from './canvas/items/PromptItemRenderer'
import { getPromptContextSummary } from '../utils/promptContextSummary'
import HtmlItemRenderer from './canvas/items/HtmlItemRenderer'
import CodingRobotItemRenderer from './canvas/items/CodingRobotItemRenderer'
import PdfItemRenderer from './canvas/items/PdfItemRenderer'
import TextFileItemRenderer from './canvas/items/TextFileItemRenderer'
import EmbedVideoItemRenderer from './canvas/items/EmbedVideoItemRenderer'
import Model3DItemRenderer from './canvas/items/Model3DItemRenderer'
import Model3DOverlay from './canvas/overlays/Model3DOverlay'
import Model3DContextMenu from './canvas/menus/Model3DContextMenu'
import SplatItemRenderer from './canvas/items/SplatItemRenderer'
import SplatOverlay from './canvas/overlays/SplatOverlay'
import SplatContextMenu from './canvas/menus/SplatContextMenu'
import TextEditingOverlay from './canvas/overlays/TextEditingOverlay'
import PromptEditingOverlay from './canvas/overlays/PromptEditingOverlay'
import HtmlLabelEditingOverlay from './canvas/overlays/HtmlLabelEditingOverlay'
import VideoLabelEditingOverlay from './canvas/overlays/VideoLabelEditingOverlay'
import ImageLabelEditingOverlay from './canvas/overlays/ImageLabelEditingOverlay'
import PdfLabelEditingOverlay from './canvas/overlays/PdfLabelEditingOverlay'
import TextFileLabelEditingOverlay from './canvas/overlays/TextFileLabelEditingOverlay'
import VideoOverlay from './canvas/overlays/VideoOverlay'
import GifOverlay from './canvas/overlays/GifOverlay'
import CodingRobotOverlay from './canvas/overlays/CodingRobotOverlay'
import CodingRobotLabelEditingOverlay from './canvas/overlays/CodingRobotLabelEditingOverlay'
import CodingRobotDock from './canvas/overlays/CodingRobotDock'
import VideoCropOverlay from './canvas/overlays/VideoCropOverlay'
import ImageCropOverlay from './canvas/overlays/ImageCropOverlay'
import MultiCropOverlay from './canvas/overlays/MultiCropOverlay'
import ProcessingOverlay from './canvas/overlays/ProcessingOverlay'
import QuickPromptOverlay, { QuickPromptMode } from './canvas/overlays/QuickPromptOverlay'
import { useCanvasViewport } from '../hooks/useCanvasViewport'
import { useClipboard } from '../hooks/useClipboard'
import { useCanvasSelection } from '../hooks/useCanvasSelection'
import { useCropMode } from '../hooks/useCropMode'
import { useMultiCropMode } from '../hooks/useMultiCropMode'
import { useResolutionMode } from '../hooks/useResolutionMode'
import SetResolutionOverlay from './canvas/overlays/SetResolutionOverlay'
import { useGifCreateMode } from '../hooks/useGifCreateMode'
import CreateGifOverlay from './canvas/overlays/CreateGifOverlay'
import { useVideoCreateMode } from '../hooks/useVideoCreateMode'
import CreateVideoOverlay from './canvas/overlays/CreateVideoOverlay'
import { useVideoToGifMode } from '../hooks/useVideoToGifMode'
import VideoToGifOverlay from './canvas/overlays/VideoToGifOverlay'
import { MODAL_PANEL_WIDTH, MODAL_PANEL_GAP } from './canvas/overlays/ModalBackdrop'
import { useVideoCropMode } from '../hooks/useVideoCropMode'
import { useVideoRetimeMode } from '../hooks/useVideoRetimeMode'
import { useVideoCutMode } from '../hooks/useVideoCutMode'
import VideoRetimeOverlay from './canvas/overlays/VideoRetimeOverlay'
import { usePromptEditing } from '../hooks/usePromptEditing'
import { usePulseAnimation } from '../hooks/usePulseAnimation'
import { useGifAnimation } from '../hooks/useGifAnimation'
import { useMenuState } from '../hooks/useMenuState'
import { useImageLoader } from '../hooks/useImageLoader'
import { useTransformerSync } from '../hooks/useTransformerSync'
import { useCanvasKeyboardHandlers, keyboardHandlers } from '../hooks/useCanvasKeyboardHandlers'
import { useBackgroundOperations } from '../contexts/BackgroundOperationsContext'
import {
  HTML_HEADER_HEIGHT, IMAGE_HEADER_HEIGHT, VIDEO_HEADER_HEIGHT, PDF_HEADER_HEIGHT, PDF_MINIMIZED_HEIGHT, TEXTFILE_HEADER_HEIGHT, EMBED_VIDEO_HEADER_HEIGHT, MODEL3D_DEFAULT_WIDTH, MODEL3D_DEFAULT_HEIGHT, SPLAT_DEFAULT_WIDTH, SPLAT_DEFAULT_HEIGHT,
  MIN_PROMPT_WIDTH, MIN_PROMPT_HEIGHT, MIN_TEXT_WIDTH,
  Z_IFRAME_OVERLAY,
  COLOR_SELECTED,
  PROMPT_THEME, IMAGE_GEN_PROMPT_THEME, HTML_GEN_PROMPT_THEME, getPulseColor,
  LLM_MODEL_LABELS, IMAGE_GEN_MODEL_LABELS,
  TEXT_FILE_EXTENSION_PATTERN, getTextFileFormat,
  CODING_ROBOT_HEADER_HEIGHT,
  ROBOT_DOCK_EDGE_DISTANCE, ROBOT_DOCK_DEFAULT_FRACTION, ROBOT_DOCK_MIN_WIDTH, ROBOT_DOCK_MAX_FRACTION,
  ROBOT_DOCK_HEADER_HEIGHT, ROBOT_DOCK_BORDER_WIDTH, ROBOT_DOCK_COLLAPSED_WIDTH,
} from '../constants/canvas'
import { STATUS_BAR_HEIGHT } from './StatusBar'
import { snapToGrid } from '../utils/grid'
import type { TransformEntry } from '../history'
import { computeCropChanges } from '../utils/imageCrop'
import { sortByReadingOrder } from '../utils/readingOrder'

interface InfiniteCanvasProps {
  items: CanvasItem[]
  selectedIds: string[]
  sceneId: string
  onUpdateItem: (id: string, changes: Partial<CanvasItem>, skipHistory?: boolean) => void
  onSelectItems: (ids: string[]) => void
  onAddTextAt: (x: number, y: number, text: string, optWidth?: number, topLeft?: boolean) => string
  onAddImageAt: (id: string, x: number, y: number, src: string, width: number, height: number, name?: string, originalWidth?: number, originalHeight?: number, fileSize?: number) => void
  onAddVideoAt: (id: string, x: number, y: number, src: string, width: number, height: number, name?: string, fileSize?: number, originalWidth?: number, originalHeight?: number) => void
  onDeleteSelected: () => void
  onCombineTextItems?: () => void
  onBakeCrop?: (imageIds: string[]) => void
  /** With inPlace the copies stay where the originals are, under them, and the selection is kept */
  onDuplicateItems?: (ids: string[], options?: { inPlace?: boolean }) => void
  onBakeVideoEdits?: (ids: string[]) => void
  onSetResolutions?: (targets: { id: string; width: number; height: number }[], nearest: boolean) => void
  /** Videos being re-encoded on the server: id -> percent done (null before any is known) */
  videoJobs?: Map<string, number | null>
  onCancelVideoJob?: (id: string) => void
  onRunPrompt: (promptId: string) => void
  runningPromptIds: Set<string>
  onRunImageGenPrompt: (promptId: string) => void
  runningImageGenPromptIds: Set<string>
  onRunHtmlGenPrompt: (promptId: string) => void
  runningHtmlGenPromptIds: Set<string>
  onQuickPrompt?: (text: string, outputPos: { x: number; y: number }, save: boolean) => Promise<void>
  onQuickImageGenPrompt?: (text: string, outputPos: { x: number; y: number }, save: boolean) => Promise<void>
  onSendCodingRobotMessage: (itemId: string, message: string, messageFromSelection: boolean) => void
  onStopCodingRobotMessage?: (itemId: string) => void
  onNewCodingRobotSession?: (itemId: string) => void
  runningCodingRobotIds: Set<string>
  codingRobotSessions: Map<string, CodingRobotSessionView>
  isOffline: boolean
  onAddText?: (x?: number, y?: number) => void
  onAddPrompt?: (x?: number, y?: number) => string
  onAddImageGenPrompt?: (x?: number, y?: number) => string
  onAddHtmlGenPrompt?: (x?: number, y?: number) => void
  onAddCodingRobot?: (x?: number, y?: number) => void
  videoPlaceholders?: Array<{id: string, x: number, y: number, width: number, height: number, name: string, progress?: number, processing?: number}>
  onUploadVideoAt?: (file: File, x: number, y: number) => void
  onBatchTransform?: (entries: TransformEntry[]) => void
  onAddPdfAt?: (id: string, x: number, y: number, src: string, width: number, height: number, name?: string, fileSize?: number, thumbnailSrc?: string) => void
  onTogglePdfMinimized?: (id: string) => void
  onAddTextFileAt?: (id: string, x: number, y: number, src: string, width: number, height: number, name?: string, fileSize?: number, fileFormat?: string) => void
  onToggleTextFileMinimized?: (id: string) => void
  onAddModel3DAt?: (id: string, x: number, y: number, src: string, width: number, height: number, name?: string, fileSize?: number, format?: string) => void
  onToggleModel3DMinimized?: (id: string) => void
  onAddSplatAt?: (id: string, x: number, y: number, src: string, width: number, height: number, name?: string, fileSize?: number, format?: string) => void
  onToggleSplatMinimized?: (id: string) => void
  onAddEmbedVideoAt?: (x: number, y: number, videoId: string, startTime?: number) => void
}

export interface CanvasHandle {
  resetZoom: () => void
  fitToView: () => void
  getViewportCenter: () => { x: number; y: number }
  getViewport: () => { x: number; y: number; scale: number }
  setViewport: (pos: { x: number; y: number }, scale: number) => void
}

/**
 * Ref callback for iframes: intercepts Ctrl+Wheel inside the iframe's content document
 * and forwards it to the Konva stage for canvas zoom instead of browser zoom.
 */
function setupIframeCtrlWheel(el: HTMLIFrameElement | null) {
  if (!el || el.dataset.ctrlWheelSetup) return
  el.dataset.ctrlWheelSetup = 'true'
  const attach = () => {
    const doc = el.contentDocument
    if (!doc) return
    doc.addEventListener('wheel', (ev: WheelEvent) => {
      if (!ev.ctrlKey) return
      ev.preventDefault()
      const rect = el.getBoundingClientRect()
      const clientX = rect.left + ev.clientX
      const clientY = rect.top + ev.clientY
      const stage = document.querySelector('.konvajs-content')
      if (stage) {
        // Dispatch pointermove first so Konva updates its pointer position
        stage.dispatchEvent(new PointerEvent('pointermove', { clientX, clientY, bubbles: true }))
        stage.dispatchEvent(new WheelEvent('wheel', { deltaY: ev.deltaY, clientX, clientY, ctrlKey: true, bubbles: true }))
      }
    }, { passive: false })
  }
  el.addEventListener('load', attach)
  if (el.contentDocument?.readyState === 'complete') attach()
}

const noop = () => {}

const InfiniteCanvas = forwardRef<CanvasHandle, InfiniteCanvasProps>(function InfiniteCanvas({ items, selectedIds, sceneId, onUpdateItem, onSelectItems, onAddTextAt, onAddImageAt, onAddVideoAt, onDeleteSelected, onCombineTextItems, onBakeCrop, onDuplicateItems, onSetResolutions, videoJobs, onCancelVideoJob, onBakeVideoEdits, onRunPrompt, runningPromptIds, onRunImageGenPrompt, runningImageGenPromptIds, onRunHtmlGenPrompt, runningHtmlGenPromptIds, onSendCodingRobotMessage, onStopCodingRobotMessage, onNewCodingRobotSession, runningCodingRobotIds, codingRobotSessions, isOffline, onAddText, onAddPrompt, onAddImageGenPrompt, onAddHtmlGenPrompt, onAddCodingRobot, videoPlaceholders, onUploadVideoAt, onBatchTransform, onAddPdfAt, onTogglePdfMinimized, onAddTextFileAt, onToggleTextFileMinimized, onAddModel3DAt, onToggleModel3DMinimized, onAddSplatAt, onToggleSplatMinimized, onAddEmbedVideoAt, onQuickPrompt, onQuickImageGenPrompt }, ref) {
  // Refs
  const containerRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<Konva.Stage>(null)
  const layerRef = useRef<Konva.Layer>(null)
  const textTransformerRef = useRef<Konva.Transformer>(null)
  const imageTransformerRef = useRef<Konva.Transformer>(null)
  const promptTransformerRef = useRef<Konva.Transformer>(null)
  const imageGenPromptTransformerRef = useRef<Konva.Transformer>(null)
  const htmlGenPromptTransformerRef = useRef<Konva.Transformer>(null)
  const codingRobotTransformerRef = useRef<Konva.Transformer>(null)
  const htmlTransformerRef = useRef<Konva.Transformer>(null)
  const pdfTransformerRef = useRef<Konva.Transformer>(null)
  const textFileTransformerRef = useRef<Konva.Transformer>(null)
  const videoTransformerRef = useRef<Konva.Transformer>(null)
  const embedVideoTransformerRef = useRef<Konva.Transformer>(null)
  const model3DTransformerRef = useRef<Konva.Transformer>(null)
  const splatTransformerRef = useRef<Konva.Transformer>(null)
  const contextMenuItemHandledRef = useRef(false)

  // Multi-select drag coordination ref
  const multiDragRef = useRef<{
    dragNodeId: string
    startNodeX: number
    startNodeY: number
    otherNodes: Array<{ id: string; node: Konva.Node; startX: number; startY: number }>
    savedTransformerState: Map<Konva.Transformer, Konva.Node[]>
  } | null>(null)

  // Background operations tracking
  const { startOperation, endOperation } = useBackgroundOperations()

  // Conversion placeholders (video→GIF, GIF→video)
  const [conversionPlaceholders, setConversionPlaceholders] = useState<Array<{id: string, x: number, y: number, width: number, height: number, name: string}>>([])

  // Quick prompt state
  const [quickPrompt, setQuickPrompt] = useState<{ mode: QuickPromptMode; screenPos: { x: number; y: number }; canvasPos: { x: number; y: number } } | null>(null)

  // Quick prompt generation placeholders
  const [quickPromptPlaceholders, setQuickPromptPlaceholders] = useState<Array<{
    id: string; x: number; y: number; width: number; height: number; type: 'text' | 'image'
  }>>([])

  // Tooltip state for Run button
  const [tooltip, setTooltip] = useState<{ text: string; x: number; y: number } | null>(null)
  const handleShowTooltip = useCallback((t: { text: string; x: number; y: number } | null) => {
    setTooltip(t)
  }, [])

  // Context summary for prompt Run button tooltips
  const promptContextSummaries = useMemo(() => {
    const map: Record<string, string[]> = {}
    for (const item of items) {
      if (item.type === 'prompt' || item.type === 'image-gen-prompt' || item.type === 'html-gen-prompt' || item.type === 'coding-robot') {
        map[item.id] = getPromptContextSummary(items, selectedIds, item.id)
      }
    }
    return map
  }, [items, selectedIds])

  // 1. Viewport hook
  const {
    stageSize,
    stagePos,
    stageScale,
    isViewportTransforming,
    isMiddleMousePanning: _isMiddleMousePanning,
    isAnyDragActive,
    rightMouseDidDragRef,
    setStagePos,
    setStageScale: _setStageScale,
    setIsAnyDragActive: _setIsAnyDragActive,
    setIsViewportTransforming,
    handleWheel,
    screenToCanvas,
    scaleImageToViewport,
  } = useCanvasViewport(containerRef, stageRef)

  // Expose viewport controls to parent via ref
  useImperativeHandle(ref, () => ({
    getViewportCenter: () => ({
      x: (stageSize.width / 2 - stagePos.x) / stageScale,
      y: (stageSize.height / 2 - stagePos.y) / stageScale,
    }),
    resetZoom: () => {
      _setStageScale(1)
      setStagePos({ x: 0, y: 0 })
    },
    fitToView: () => {
      if (items.length === 0) return
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
      for (const item of items) {
        const w = item.width * ((item as ImageItem).scaleX ?? 1)
        const h = item.height * ((item as ImageItem).scaleY ?? 1)
        minX = Math.min(minX, item.x)
        minY = Math.min(minY, item.y)
        maxX = Math.max(maxX, item.x + w)
        maxY = Math.max(maxY, item.y + h)
      }
      const contentWidth = maxX - minX
      const contentHeight = maxY - minY
      const padding = 50
      const scale = Math.min(
        (stageSize.width - padding * 2) / contentWidth,
        (stageSize.height - padding * 2) / contentHeight,
        5,
      )
      const centerX = (minX + maxX) / 2
      const centerY = (minY + maxY) / 2
      _setStageScale(scale)
      setStagePos({
        x: stageSize.width / 2 - centerX * scale,
        y: stageSize.height / 2 - centerY * scale,
      })
    },
    getViewport: () => ({
      x: stagePos.x,
      y: stagePos.y,
      scale: stageScale,
    }),
    setViewport: (pos: { x: number; y: number }, scale: number) => {
      setStagePos(pos)
      _setStageScale(scale)
    },
  }), [items, stageSize, stagePos, stageScale])

  // 2. Image loader hook
  const { loadedImages } = useImageLoader(items)

  // 3. Crop mode hook
  const {
    croppingImageId,
    pendingCropRect,
    lockAspectRatio,
    processingImageId,
    setCroppingImageId,
    setPendingCropRect,
    setLockAspectRatio,
    applyCrop,
    cancelCrop: _cancelCrop,
  } = useCropMode({ items, sceneId, loadedImages, isOffline, onUpdateItem })

  // 3a. Multi-image crop (MultiCrop) hook
  const multiCrop = useMultiCropMode({ items, sceneId, loadedImages, isOffline, onUpdateItem, onBatchTransform })
  // Images replaced by MultiCrop overlays (only once alignment is done)
  const multiCropIds = multiCrop.session?.status === 'ready' ? multiCrop.session.ids : []

  // 3b. Set Resolution hook
  const resolution = useResolutionMode({ items, loadedImages, onSetResolutions })

  // 3c. Create GIF hook
  const gifCreate = useGifCreateMode({ items, sceneId, loadedImages, onAddImageAt, onSelectItems })

  // 3e. Convert to GIF (from a video) hook
  const videoToGif = useVideoToGifMode({ items, sceneId, onAddImageAt, onSelectItems })

  // 3d. Create Video hook
  const videoCreate = useVideoCreateMode({ items, sceneId, onAddVideoAt, onSelectItems })

  // When Create GIF / Create Video opens, frame the preview and its panel so together they fill
  // ~60% of the view
  const videoCreateOpen = !!videoCreate.session
  const gifCreateOpen = !!gifCreate.session
  const videoToGifOpen = !!videoToGif.session
  useEffect(() => {
    const rect = videoCreate.session?.rect ?? gifCreate.session?.rect ?? videoToGif.session?.rect
    if (!rect) return
    const fill = 0.6
    const panelW = MODAL_PANEL_WIDTH + MODAL_PANEL_GAP
    // The panel has a fixed screen width, so only the preview scales with zoom
    const scale = Math.max(0.1, Math.min(5,
      (stageSize.width * fill - panelW) / rect.width,
      (stageSize.height * fill) / rect.height,
    ))
    const groupWidth = rect.width * scale + panelW
    _setStageScale(scale)
    setStagePos({
      x: (stageSize.width - groupWidth) / 2 - rect.x * scale,
      y: (stageSize.height - rect.height * scale) / 2 - rect.y * scale,
    })
  }, [videoCreateOpen, gifCreateOpen, videoToGifOpen])

  // 3b. Video crop mode hook
  const {
    croppingVideoId,
    pendingCropRect: videoPendingCropRect,
    pendingSpeed: videoPendingSpeed,
    pendingRemoveAudio: videoPendingRemoveAudio,
    pendingTrim: videoPendingTrim,
    pendingTrimStart: videoPendingTrimStart,
    pendingTrimEnd: videoPendingTrimEnd,
    pendingTimer: videoPendingTimer,
    processingVideoId,
    processingProgress: videoProcessingProgress,
    cancelProcessing: cancelVideoProcessing,
    startCrop: startVideoCrop,
    setPendingCropRect: setVideoPendingCropRect,
    setPendingSpeed: setVideoPendingSpeed,
    setPendingRemoveAudio: setVideoPendingRemoveAudio,
    setPendingTrim: setVideoPendingTrim,
    setPendingTrimStart: setVideoPendingTrimStart,
    setPendingTrimEnd: setVideoPendingTrimEnd,
    setPendingTimer: setVideoPendingTimer,
    applyOrCancelCrop: applyOrCancelVideoCrop,
  } = useVideoCropMode({ items, sceneId, isOffline, onUpdateItem })

  // 3c. Adaptive Speed (retime) mode: a video's other editor, used in place of crop mode
  const retime = useVideoRetimeMode({ items, sceneId, isOffline, onUpdateItem })
  const { retimingVideoId } = retime
  // The video open in either editor, and what leaving it does, for the canvas's click and key handling
  // 3d. Cut to Clips: the same kind of editor, which makes new videos and leaves this one alone
  const videoCut = useVideoCutMode({ items, sceneId, onAddVideoAt })
  const { cuttingVideoId } = videoCut
  const editingVideoId = croppingVideoId ?? retimingVideoId ?? cuttingVideoId
  // (Clicking off the Cut to Clips tool does nothing: its cuts aren't kept, so it's left on purpose only)
  const applyOrCancelVideoEdit = croppingVideoId ? applyOrCancelVideoCrop : retimingVideoId ? retime.applyOrCancel : noop
  // Opens the editor for the kind of edit a video has: Adaptive Speed if it's retimed, else Crop / Trim
  const startRetime = retime.start
  const startVideoEdit = useCallback((...args: Parameters<typeof startVideoCrop>) => {
    const item = items.find((i) => i.id === args[0])
    if (item?.type === 'video' && item.retime) startRetime(args[0])
    else startVideoCrop(...args)
  }, [items, startRetime, startVideoCrop])

  // 4. Prompt editing hooks (x3)
  const promptEditing = usePromptEditing({ items, onUpdateItem }, 'prompt')
  const imageGenPromptEditing = usePromptEditing({ items, onUpdateItem }, 'image-gen-prompt')
  const htmlGenPromptEditing = usePromptEditing({ items, onUpdateItem }, 'html-gen-prompt')
  // 5. Text editing state
  const [editingTextId, setEditingTextId] = useState<string | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  // 6. Derive isEditing
  const isEditing = !!(editingTextId || promptEditing.editingId || imageGenPromptEditing.editingId || htmlGenPromptEditing.editingId)

  // 7. Canvas selection hook
  const {
    selectionRect,
    isSelecting: _isSelecting,
    handleStageClick,
    handleMouseDown,
    handleMouseMove,
    handleMouseUp,
    handleItemClick,
  } = useCanvasSelection({
    items,
    selectedIds,
    stagePos,
    stageScale,
    stageRef,
    onSelectItems,
    croppingImageId,
    applyCrop,
    croppingVideoId: editingVideoId,
    applyOrCancelVideoCrop: applyOrCancelVideoEdit,
    multiCropActive: !!multiCrop.session,
    applyMultiCrop: multiCrop.apply,
    resolutionActive: !!resolution.session,
    cancelResolution: resolution.cancel,
  })

  // 8. Clipboard hook
  const clipboard = useClipboard({
    items,
    selectedIds,
    sceneId,
    isEditing,
    isOffline,
    // Any media edit session in progress (crop, MultiCrop, Set Resolution, Create GIF/Video) blocks Delete
    croppingImageId: croppingImageId ?? multiCrop.session?.ids[0] ?? resolution.session?.ids[0] ??
      gifCreate.session?.ids[0] ?? videoCreate.session?.ids[0] ?? videoToGif.session?.videoId ?? null,
    screenToCanvas,
    scaleImageToViewport,
    onAddTextAt,
    onAddImageAt,
    onUpdateItem,
    onDeleteSelected,
    onAddEmbedVideoAt,
  })

  // 8b. Keyboard handlers
  const startLabelEdit = useCallback((id: string, type: CanvasItem['type']) => {
    const setters: Record<string, [React.Dispatch<React.SetStateAction<string | null>>, React.RefObject<HTMLInputElement>]> = {
      'image': [setEditingImageLabelId, imageLabelInputRef],
      'video': [setEditingVideoLabelId, videoLabelInputRef],
      'pdf': [setEditingPdfLabelId, pdfLabelInputRef],
      'text-file': [setEditingTextFileLabelId, textFileLabelInputRef],
    }
    const entry = setters[type]
    if (!entry) return
    const [setId, ref] = entry
    setId(id)
    setTimeout(() => {
      ref.current?.focus()
      ref.current?.select()
    }, 0)
  }, [])

  useCanvasKeyboardHandlers({
    isEditing,
    editingTextId,
    setEditingTextId,
    selectedIds,
    items,
    onSelectItems,
    croppingImageId,
    croppingVideoId: editingVideoId,
    setCroppingImageId,
    setPendingCropRect,
    applyCrop,
    applyOrCancelVideoCrop: applyOrCancelVideoEdit,
    startVideoCrop: startVideoEdit,
    loadedImages,
    screenToCanvas,
    mousePos: clipboard.mousePos,
    onAddTextAt,
    onUpdateItem,
    textareaRef,
    sceneId,
    stageSize,
    stageScale,
    setStagePos,
    _setStageScale,
    onAddPrompt,
    onAddImageGenPrompt,
    promptEditing,
    imageGenPromptEditing,
    htmlGenPromptEditing,
    onStartLabelEdit: startLabelEdit,
    onOpenQuickPrompt: (mode, screenPos, canvasPos) => {
      setQuickPrompt({ mode, screenPos, canvasPos })
    },
  })

  // 9. Menu state hooks
  const contextMenuState = useMenuState<{ x: number; y: number; canvasX: number; canvasY: number }>()
  const modelMenu = useMenuState<string>()
  const imageGenModelMenu = useMenuState<string>()
  const htmlGenModelMenu = useMenuState<string>()
  const llmCapabilities = useLlmCapabilities()
  // Pick up CLIs or API keys that became available since the last check
  useEffect(() => {
    if (modelMenu.menuData || imageGenModelMenu.menuData || htmlGenModelMenu.menuData) refreshLlmCapabilities()
  }, [modelMenu.menuData, imageGenModelMenu.menuData, htmlGenModelMenu.menuData])
  const imageContextMenuState = useMenuState<{ imageId: string }>()
  const videoContextMenuState = useMenuState<{ videoId: string }>()
  const pdfContextMenuState = useMenuState<{ pdfId: string }>()
  const textFileContextMenuState = useMenuState<{ textFileId: string }>()
  const textContextMenuState = useMenuState<{ textId: string }>()
  const exportMenu = useMenuState<string>()
  const multiSelectContextMenuState = useMenuState<{}>()

  // 10. Remaining UI state
  const [htmlItemTransforms, setHtmlItemTransforms] = useState<Map<string, { x: number; y: number; width: number; height: number }>>(new Map())
  const [videoItemTransforms, setVideoItemTransforms] = useState<Map<string, { x: number; y: number; width: number; height: number }>>(new Map())
  const [gifItemTransforms, setGifItemTransforms] = useState<Map<string, { x: number; y: number; width: number; height: number }>>(new Map())
  const [codingRobotItemTransforms, setCodingRobotItemTransforms] = useState<Map<string, { x: number; y: number; width: number; height: number }>>(new Map())

  // Coding Robot folder popup (typing the path): which robot, and why it opened
  const [robotFolderPrompt, setRobotFolderPrompt] = useState<{ itemId: string; notice: string | null; mode: 'edit' | 'message' } | null>(null)
  const closeRobotFolderPrompt = useCallback(() => setRobotFolderPrompt(null), [])

  // --- Coding Robot docking: a robot dragged to a side of the canvas becomes a full-height panel
  // there, and the canvas narrows. Its x/y stay put, to return to when undocked.
  const wrapperRef = useRef<HTMLDivElement>(null)
  // While a robot is dragged near a side: the side it would dock to
  const [dockPreview, setDockPreview] = useState<{ itemId: string; side: RobotDock['side'] } | null>(null)
  const dockPreviewRef = useRef(dockPreview)
  dockPreviewRef.current = dockPreview
  // Widths of docks being resized
  const [dockLiveWidths, setDockLiveWidths] = useState<Record<string, number>>({})
  const dockLiveWidthsRef = useRef(dockLiveWidths)
  dockLiveWidthsRef.current = dockLiveWidths
  const dockedRobots = items.filter((i): i is CodingRobotItem & { dock: RobotDock } => i.type === 'coding-robot' && !!i.dock)
  const leftDockedRobot = dockedRobots.find((r) => r.dock.side === 'left')
  const rightDockedRobot = dockedRobots.find((r) => r.dock.side === 'right')

  const clampDockWidth = (width: number) => {
    const total = wrapperRef.current?.clientWidth ?? window.innerWidth
    return Math.round(Math.max(ROBOT_DOCK_MIN_WIDTH, Math.min(width, total * ROBOT_DOCK_MAX_FRACTION)))
  }
  const defaultDockWidth = () => clampDockWidth((wrapperRef.current?.clientWidth ?? window.innerWidth) * ROBOT_DOCK_DEFAULT_FRACTION)

  // A robot being dragged: show where it would dock (one robot per side). Only one robot docks at a
  // time, so not while several things are selected (they'd be dragged along).
  const handleRobotDockDrag = (item: CodingRobotItem, pointer: { x: number; y: number }) => {
    const side: RobotDock['side'] | null =
      selectedIds.length > 1 ? null
        : pointer.x < ROBOT_DOCK_EDGE_DISTANCE ? 'left'
        : pointer.x > stageSize.width - ROBOT_DOCK_EDGE_DISTANCE ? 'right'
          : null
    const taken = side === 'left' ? leftDockedRobot : side === 'right' ? rightDockedRobot : undefined
    const next = side && !taken ? { itemId: item.id, side } : null
    setDockPreview((prev) => (prev?.itemId === next?.itemId && prev?.side === next?.side ? prev : next))
  }

  // A robot dropped: docks it if it was over a dock; true if it did
  const handleRobotDockDrop = (item: CodingRobotItem): boolean => {
    const preview = dockPreviewRef.current
    setDockPreview(null)
    if (!preview || preview.itemId !== item.id) return false
    const width = defaultDockWidth()
    onUpdateItem(item.id, { dock: { side: preview.side, width } })
    // As the canvas narrows from the left, keep its contents where they are on screen
    if (preview.side === 'left') setStagePos((p) => ({ ...p, x: p.x - width }))
    onSelectItems(selectedIds.filter((id) => id !== item.id))
    return true
  }

  // How wide a dock is on screen: collapsed, being resized, or as saved
  const dockScreenWidth = (robot: CodingRobotItem & { dock: RobotDock }) =>
    robot.dock.collapsed ? ROBOT_DOCK_COLLAPSED_WIDTH : dockLiveWidthsRef.current[robot.id] ?? robot.dock.width

  const handleRobotDockToggleCollapse = (robot: CodingRobotItem & { dock: RobotDock }) => {
    const before = dockScreenWidth(robot)
    const dock = { ...robot.dock, collapsed: !robot.dock.collapsed }
    const after = dock.collapsed ? ROBOT_DOCK_COLLAPSED_WIDTH : dock.width
    onUpdateItem(robot.id, { dock })
    // Keep the canvas contents where they are on screen
    if (robot.dock.side === 'left') setStagePos((p) => ({ ...p, x: p.x - (after - before) }))
  }

  // Undocks a robot: back to where it was, or under the pointer when dragged out
  const handleRobotUndock = (robot: CodingRobotItem & { dock: RobotDock }, at?: { clientX: number; clientY: number }) => {
    const width = dockScreenWidth(robot)
    const changes: Partial<CodingRobotItem> = { dock: null }
    const rect = containerRef.current?.getBoundingClientRect()
    if (at && rect) {
      // The canvas point under the pointer; the stage shift below keeps that mapping as it widens
      const canvasX = (at.clientX - rect.left - stagePos.x) / stageScale
      const canvasY = (at.clientY - rect.top - stagePos.y) / stageScale
      changes.x = snapToGrid(canvasX - robot.width / 2)
      changes.y = snapToGrid(canvasY - CODING_ROBOT_HEADER_HEIGHT / 2)
    }
    onUpdateItem(robot.id, changes)
    if (robot.dock.side === 'left') setStagePos((p) => ({ ...p, x: p.x + width }))
    if (at) carryUndockedRobot(robot)
  }

  // Latest canvas mapping and dock handlers, for a carry that outlives the render it started in
  const robotCarryRef = useRef({ stagePos, stageScale, handleRobotDockDrag, handleRobotDockDrop })
  robotCarryRef.current = { stagePos, stageScale, handleRobotDockDrag, handleRobotDockDrop }

  // A robot dragged out of its dock keeps following the mouse, like a canvas drag, until released
  // (and can dock again, on either side)
  const carryUndockedRobot = (robot: CodingRobotItem) => {
    let last: { x: number; y: number } | null = null
    const onMove = (e: MouseEvent) => {
      const rect = containerRef.current?.getBoundingClientRect()
      if (!rect) return
      const { stagePos: pos, stageScale: scale, handleRobotDockDrag: dockDrag } = robotCarryRef.current
      const pointer = { x: e.clientX - rect.left, y: e.clientY - rect.top }
      // The pointer holds the middle of the header
      const x = snapToGrid((pointer.x - pos.x) / scale - robot.width / 2)
      const y = snapToGrid((pointer.y - pos.y) / scale - CODING_ROBOT_HEADER_HEIGHT / 2)
      last = { x, y }
      const node = stageRef.current?.findOne(`#${robot.id}`)
      node?.position({ x, y })
      node?.getLayer()?.batchDraw()
      setCodingRobotItemTransforms((prev) => new Map(prev).set(robot.id, { x, y, width: robot.width, height: robot.height }))
      dockDrag(robot, pointer)
    }
    const onUp = () => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
      setCodingRobotItemTransforms((prev) => {
        const next = new Map(prev)
        next.delete(robot.id)
        return next
      })
      if (!robotCarryRef.current.handleRobotDockDrop(robot) && last) onUpdateItem(robot.id, last)
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
  }

  const handleRobotDockResize = (robot: CodingRobotItem & { dock: RobotDock }, requested: number) => {
    const width = clampDockWidth(requested)
    const previous = dockLiveWidthsRef.current[robot.id] ?? robot.dock.width
    if (width === previous) return
    dockLiveWidthsRef.current = { ...dockLiveWidthsRef.current, [robot.id]: width }
    setDockLiveWidths(dockLiveWidthsRef.current)
    if (robot.dock.side === 'left') setStagePos((p) => ({ ...p, x: p.x - (width - previous) }))
  }

  const handleRobotDockResizeEnd = (robot: CodingRobotItem & { dock: RobotDock }) => {
    const width = dockLiveWidthsRef.current[robot.id]
    if (width === undefined) return
    onUpdateItem(robot.id, { dock: { ...robot.dock, width } })
    const rest = { ...dockLiveWidthsRef.current }
    delete rest[robot.id]
    dockLiveWidthsRef.current = rest
    setDockLiveWidths(rest)
  }
  const openRobotFolderPrompt = useCallback((itemId: string) => setRobotFolderPrompt({ itemId, notice: null, mode: 'edit' }), [])

  // Clicking the folder path: show it in the server's file manager
  const handleRobotOpenFolder = useCallback((item: CodingRobotItem, folder: string) => {
    openServerFolder(folder).catch((error) => {
      setRobotFolderPrompt({ itemId: item.id, notice: error instanceof Error ? error.message : 'Could not open the folder.', mode: 'message' })
    })
  }, [])

  // The folder button (shown until the session starts, which sets the folder): the server's folder
  // dialog, or the popup if it can't show one
  const handleRobotFolderClick = useCallback(async (item: CodingRobotItem) => {
    if (item.agentSessionId) return
    const current = item.rootDirectory ?? ''
    const result = await pickRobotFolder(current)
    if (result.status === 'picked') {
      if (result.folder !== current) onUpdateItem(item.id, { rootDirectory: result.folder })
    } else if (result.status === 'unavailable') {
      setRobotFolderPrompt({ itemId: item.id, notice: "The server can't show a folder dialog, so type the path instead.", mode: 'edit' })
    } else if (result.status === 'failed') {
      setRobotFolderPrompt({ itemId: item.id, notice: result.message, mode: 'edit' })
    }
  }, [onUpdateItem])
  const [editingHtmlLabelId, setEditingHtmlLabelId] = useState<string | null>(null)
  const htmlLabelInputRef = useRef<HTMLInputElement>(null)
  const [editingVideoLabelId, setEditingVideoLabelId] = useState<string | null>(null)
  const videoLabelInputRef = useRef<HTMLInputElement>(null)
  const [editingImageLabelId, setEditingImageLabelId] = useState<string | null>(null)
  const imageLabelInputRef = useRef<HTMLInputElement>(null)
  const [pdfItemTransforms, setPdfItemTransforms] = useState<Map<string, { x: number; y: number; width: number; height: number }>>(new Map())
  const [editingPdfLabelId, setEditingPdfLabelId] = useState<string | null>(null)
  const pdfLabelInputRef = useRef<HTMLInputElement>(null)
  const [textFileItemTransforms, setTextFileItemTransforms] = useState<Map<string, { x: number; y: number; width: number; height: number }>>(new Map())
  const [embedVideoItemTransforms, setEmbedVideoItemTransforms] = useState<Map<string, { x: number; y: number; width: number; height: number }>>(new Map())
  const [model3DItemTransforms, setModel3DItemTransforms] = useState<Map<string, { x: number; y: number; width: number; height: number }>>(new Map())
  const model3DContextMenuState = useMenuState<{ model3DId: string }>()
  const [model3DResetKeys, setModel3DResetKeys] = useState<Map<string, number>>(new Map())
  const [splatItemTransforms, setSplatItemTransforms] = useState<Map<string, { x: number; y: number; width: number; height: number }>>(new Map())
  const splatContextMenuState = useMenuState<{ splatId: string }>()
  const [splatResetKeys, setSplatResetKeys] = useState<Map<string, number>>(new Map())
  const [editingTextFileLabelId, setEditingTextFileLabelId] = useState<string | null>(null)
  const [editingRobotLabelId, setEditingRobotLabelId] = useState<string | null>(null)
  const robotLabelInputRef = useRef<HTMLInputElement>(null)
  const textFileLabelInputRef = useRef<HTMLInputElement>(null)
  // Cache fetched text file content (keyed by item src URL)
  const [textFileContents, setTextFileContents] = useState<Map<string, string>>(new Map())

  // Fetch text file content from React side (avoids CORS issues with srcdoc iframe)
  useEffect(() => {
    const textFileItems = items.filter((item) => item.type === 'text-file' && !(item as TextFileItem).minimized) as TextFileItem[]
    for (const item of textFileItems) {
      if (!textFileContents.has(item.id)) {
        // Mark as loading to avoid duplicate fetches
        setTextFileContents((prev) => {
          if (prev.has(item.id)) return prev
          const next = new Map(prev)
          next.set(item.id, '')
          return next
        })
        // Use content-data endpoint to proxy through backend (avoids S3 CORS)
        const fetchUrl = `/api/w/${ACTIVE_WORKSPACE}/scenes/${sceneId}/content-data?contentId=${item.id}&contentType=text-file`
        fetch(fetchUrl)
          .then((r) => r.text())
          .then((text) => {
            setTextFileContents((prev) => {
              const next = new Map(prev)
              next.set(item.id, text)
              return next
            })
          })
          .catch(() => {
            setTextFileContents((prev) => {
              const next = new Map(prev)
              next.set(item.id, 'Failed to load file.')
              return next
            })
          })
      }
    }
  }, [items, textFileContents, sceneId])

  // 11. Pulse animation hook
  const { pulsePhase } = usePulseAnimation({
    runningPromptIds,
    runningImageGenPromptIds,
    runningHtmlGenPromptIds,
    runningCodingRobotIds,
    quickPromptPlaceholderCount: quickPromptPlaceholders.length,
    layerRef,
  })

  // 11b. GIF detection — identifies which image items are animated GIFs
  const gifIds = useGifAnimation(items)

  // 12. Transformer sync hook
  useTransformerSync({
    items,
    selectedIds,
    stageRef,
    transformers: [
      { type: 'text', ref: textTransformerRef },
      { type: 'image', ref: imageTransformerRef, excludeId: croppingImageId ? [croppingImageId, ...multiCropIds] : multiCropIds, childName: 'transform-target' },
      { type: 'video', ref: videoTransformerRef, childName: 'transform-target' },
      { type: 'prompt', ref: promptTransformerRef },
      { type: 'image-gen-prompt', ref: imageGenPromptTransformerRef },
      { type: 'html-gen-prompt', ref: htmlGenPromptTransformerRef },
      { type: 'coding-robot', ref: codingRobotTransformerRef },
      { type: 'html', ref: htmlTransformerRef },
      { type: 'pdf', ref: pdfTransformerRef, filterItem: (item) => item.type === 'pdf' && !item.minimized },
      { type: 'text-file', ref: textFileTransformerRef, filterItem: (item) => item.type === 'text-file' && !item.minimized },
      { type: 'embed-video', ref: embedVideoTransformerRef },
      { type: 'model3d', ref: model3DTransformerRef, filterItem: (item) => item.type === 'model3d' && !item.minimized },
      { type: 'splat', ref: splatTransformerRef, filterItem: (item) => item.type === 'splat' && !item.minimized },
    ],
  })

  // 13. Multi-select drag coordination (Layer-level handlers)
  const allTransformerRefs = [textTransformerRef, imageTransformerRef, videoTransformerRef, promptTransformerRef, imageGenPromptTransformerRef, htmlGenPromptTransformerRef, htmlTransformerRef, pdfTransformerRef, textFileTransformerRef, embedVideoTransformerRef, model3DTransformerRef, splatTransformerRef]

  const handleLayerDragStart = useCallback((e: Konva.KonvaEventObject<DragEvent>) => {
    // Guard: if already tracking a drag (e.g. Transformer started drag on
    // another node), ignore subsequent dragstart events
    if (multiDragRef.current) return

    const target = e.target
    const nodeId = target.id()
    if (!nodeId) return

    // Only track canvas items (not transformer anchors, etc.)
    const isCanvasItem = items.some(i => i.id === nodeId)
    if (!isCanvasItem) return

    const otherNodes: Array<{ id: string; node: Konva.Node; startX: number; startY: number }> = []
    const savedTransformerState = new Map<Konva.Transformer, Konva.Node[]>()

    // For multi-select drags, coordinate other selected items
    if (selectedIds.includes(nodeId) && selectedIds.length > 1) {
      // Temporarily detach other selected nodes from their Transformers to prevent
      // Konva's Transformer multi-drag from conflicting with our handler.
      for (const trRef of allTransformerRefs) {
        const tr = trRef.current
        if (!tr) continue
        const trNodes = tr.nodes()
        if (trNodes.length <= 1) continue
        const hasOtherSelected = trNodes.some(n => n.id() !== nodeId && selectedIds.includes(n.id()))
        if (!hasOtherSelected) continue
        savedTransformerState.set(tr, trNodes.slice())
        tr.nodes(trNodes.filter(n => n.id() === nodeId || !selectedIds.includes(n.id())))
      }

      for (const id of selectedIds) {
        if (id === nodeId) continue
        const node = stageRef.current?.findOne('#' + id) as Konva.Node | undefined
        if (node) {
          otherNodes.push({ id, node, startX: node.x(), startY: node.y() })
        }
      }
    }

    // Alt-drag duplicates: copies are left where the dragged items were, so what's dragged away
    // (and stays selected) is in effect the duplicates
    if (e.evt?.altKey && onDuplicateItems) {
      onDuplicateItems(selectedIds.includes(nodeId) ? selectedIds : [nodeId], { inPlace: true })
    }

    multiDragRef.current = {
      dragNodeId: nodeId,
      startNodeX: target.x(),
      startNodeY: target.y(),
      otherNodes,
      savedTransformerState,
    }
  }, [selectedIds, items, onDuplicateItems])

  const handleLayerDragMove = useCallback((e: Konva.KonvaEventObject<DragEvent>) => {
    if (!multiDragRef.current) return
    // Only process events from the original user-dragged node
    if (e.target.id() !== multiDragRef.current.dragNodeId) return
    const { startNodeX, startNodeY, otherNodes } = multiDragRef.current
    const dx = e.target.x() - startNodeX
    const dy = e.target.y() - startNodeY

    for (const { node, startX, startY } of otherNodes) {
      node.x(startX + dx)
      node.y(startY + dy)
    }

    // Update overlay transforms for videos, GIFs, and HTML items being moved
    for (const { id, node } of otherNodes) {
      const item = items.find(i => i.id === id)
      if (!item) continue

      if (item.type === 'video') {
        const scaleX = item.scaleX ?? 1
        const scaleY = item.scaleY ?? 1
        const headerHeight = selectedIds.includes(item.id) ? VIDEO_HEADER_HEIGHT / Math.max(1, stageScale) : 0
        setVideoItemTransforms((prev) => {
          const next = new Map(prev)
          next.set(id, { x: node.x(), y: node.y() + headerHeight, width: item.width * scaleX, height: item.height * scaleY })
          return next
        })
      } else if (item.type === 'image' && gifIds.has(id)) {
        const scaleX = item.scaleX ?? 1
        const scaleY = item.scaleY ?? 1
        const headerHeight = selectedIds.includes(item.id) ? IMAGE_HEADER_HEIGHT / Math.max(1, stageScale) : 0
        setGifItemTransforms((prev) => {
          const next = new Map(prev)
          next.set(id, { x: node.x(), y: node.y() + headerHeight, width: item.width * scaleX, height: item.height * scaleY })
          return next
        })
      } else if (item.type === 'html') {
        setHtmlItemTransforms((prev) => {
          const next = new Map(prev)
          next.set(id, { x: node.x(), y: node.y(), width: item.width, height: item.height })
          return next
        })
      } else if (item.type === 'pdf' && !item.minimized) {
        setPdfItemTransforms((prev) => {
          const next = new Map(prev)
          next.set(id, { x: node.x(), y: node.y(), width: item.width, height: item.height })
          return next
        })
      } else if (item.type === 'model3d' && !item.minimized) {
        setModel3DItemTransforms((prev) => {
          const next = new Map(prev)
          next.set(id, { x: node.x(), y: node.y(), width: item.width, height: item.height })
          return next
        })
      } else if (item.type === 'splat' && !item.minimized) {
        setSplatItemTransforms((prev) => {
          const next = new Map(prev)
          next.set(id, { x: node.x(), y: node.y(), width: item.width, height: item.height })
          return next
        })
      } else if (item.type === 'embed-video') {
        const embedHeaderHeight = selectedIds.includes(item.id) ? EMBED_VIDEO_HEADER_HEIGHT / Math.max(1, stageScale) : 0
        setEmbedVideoItemTransforms((prev) => {
          const next = new Map(prev)
          next.set(id, { x: node.x(), y: node.y() + embedHeaderHeight, width: item.width, height: item.height })
          return next
        })
      }
    }
  }, [items, selectedIds, stageScale, gifIds])

  const handleLayerDragEnd = useCallback((e: Konva.KonvaEventObject<DragEvent>) => {
    if (!multiDragRef.current) return
    // Only process events from the original user-dragged node
    if (e.target.id() !== multiDragRef.current.dragNodeId) return
    const { dragNodeId, startNodeX, startNodeY, otherNodes, savedTransformerState } = multiDragRef.current
    const dx = e.target.x() - startNodeX
    const dy = e.target.y() - startNodeY

    // Update other nodes' state (skipHistory — batch will handle it)
    for (const { id } of otherNodes) {
      const item = items.find(i => i.id === id)
      if (item) {
        onUpdateItem(id, { x: item.x + dx, y: item.y + dy }, true)
      }
    }

    // Build and push batch transform entry
    if (onBatchTransform && (dx !== 0 || dy !== 0)) {
      const entries: TransformEntry[] = []
      entries.push({
        objectId: dragNodeId,
        oldTransform: { x: startNodeX, y: startNodeY },
        newTransform: { x: e.target.x(), y: e.target.y() },
      })
      for (const { id, startX, startY } of otherNodes) {
        entries.push({
          objectId: id,
          oldTransform: { x: startX, y: startY },
          newTransform: { x: startX + dx, y: startY + dy },
        })
      }
      onBatchTransform(entries)
    }

    // Clean up overlay transforms
    setVideoItemTransforms((prev) => {
      const next = new Map(prev)
      for (const { id } of otherNodes) next.delete(id)
      return next
    })
    setGifItemTransforms((prev) => {
      const next = new Map(prev)
      for (const { id } of otherNodes) next.delete(id)
      return next
    })
    setHtmlItemTransforms((prev) => {
      const next = new Map(prev)
      for (const { id } of otherNodes) next.delete(id)
      return next
    })
    setPdfItemTransforms((prev) => {
      const next = new Map(prev)
      for (const { id } of otherNodes) next.delete(id)
      return next
    })
    setEmbedVideoItemTransforms((prev) => {
      const next = new Map(prev)
      for (const { id } of otherNodes) next.delete(id)
      return next
    })
    setModel3DItemTransforms((prev) => {
      const next = new Map(prev)
      for (const { id } of otherNodes) next.delete(id)
      return next
    })
    setSplatItemTransforms((prev) => {
      const next = new Map(prev)
      for (const { id } of otherNodes) next.delete(id)
      return next
    })

    // Restore Transformer nodes that were detached during drag
    for (const [tr, nodes] of savedTransformerState) {
      tr.nodes(nodes)
    }

    multiDragRef.current = null
  }, [items, onUpdateItem, onBatchTransform])

  // Wrapper that suppresses individual history entries during batch drags.
  // During an active drag (multiDragRef set), transform history is handled by
  // the batch in handleLayerDragEnd, so individual updates use skipHistory.
  const handleUpdateItem = useCallback((id: string, changes: Partial<CanvasItem>) => {
    if (multiDragRef.current) {
      onUpdateItem(id, changes, true)
    } else {
      onUpdateItem(id, changes)
    }
  }, [onUpdateItem])

  // Handle drag and drop from file system
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
  }

  // Remove the crop from each given image, restoring the full image around the cropped
  // region's current position. Recorded as a single undo step when batch history is available.
  const handleRemoveCrops = useCallback((ids: string[]) => {
    const skipHistory = !!onBatchTransform
    const entries: TransformEntry[] = []
    for (const id of ids) {
      const item = items.find((i) => i.id === id)
      if (!item || item.type !== 'image' || !item.cropRect) continue
      const img = loadedImages.get(item.src)
      if (!img) continue
      const natW = img.naturalWidth
      const natH = img.naturalHeight
      const { changes } = computeCropChanges(item, natW, natH, { x: 0, y: 0, width: natW, height: natH })
      onUpdateItem(id, changes, skipHistory)
      entries.push({
        objectId: id,
        oldTransform: { x: item.x, y: item.y, width: item.width, height: item.height, cropRect: item.cropRect, cropSrc: item.cropSrc ?? null },
        newTransform: { x: changes.x, y: changes.y, width: changes.width, height: changes.height, cropRect: null, cropSrc: null },
      })
    }
    if (onBatchTransform && entries.length > 0) onBatchTransform(entries)
  }, [items, loadedImages, onUpdateItem, onBatchTransform])

  // Handle GIF → video conversion
  const handleConvertGifToVideo = useCallback(async (imageItem: ImageItem) => {
    // Compute placeholder position (same logic as convertToVideo in sceneOperations)
    const scaleX = imageItem.scaleX ?? 1
    const scaleY = imageItem.scaleY ?? 1
    const visualWidth = Math.round(imageItem.width * scaleX)
    const visualHeight = Math.round(imageItem.height * scaleY)
    const gap = 20
    const placeholderId = imageItem.id + '_converting'
    const placeholder = {
      id: placeholderId,
      x: imageItem.x + visualWidth + gap,
      y: imageItem.y,
      width: visualWidth,
      height: visualHeight,
      name: (imageItem.name || 'Image') + ' → Video',
    }
    setConversionPlaceholders(prev => [...prev, placeholder])
    try {
      startOperation()
      const result = await convertToVideo(sceneId, imageItem)
      onAddVideoAt(
        result.id,
        result.positionX,
        result.positionY,
        result.url,
        result.visualWidth,
        result.visualHeight,
        result.name,
        result.fileSize,
        result.pixelWidth,
        result.pixelHeight
      )
      endOperation()
    } catch (error) {
      console.error('Failed to convert GIF to video:', error)
      endOperation()
    } finally {
      setConversionPlaceholders(prev => prev.filter(p => p.id !== placeholderId))
    }
  }, [sceneId, onAddVideoAt, startOperation, endOperation])

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault()

    const files = e.dataTransfer.files
    if (!files.length) return

    // Get drop position in canvas coordinates
    const rect = e.currentTarget.getBoundingClientRect()
    const dropX = e.clientX - rect.left
    const dropY = e.clientY - rect.top
    const canvasPos = screenToCanvas(dropX, dropY)

    // Process each dropped file
    let offsetIndex = 0
    for (const file of Array.from(files)) {
      // Handle image files
      if (file.type.startsWith('image/')) {
        // Offset multiple files so they don't stack exactly
        const x = canvasPos.x + offsetIndex * 20
        const y = canvasPos.y + offsetIndex * 20
        offsetIndex++
        void (async () => {
          let dims: { width: number; height: number }
          try {
            dims = await getImageDimensions(file)
          } catch (err) {
            console.error('Failed to read dropped image:', err)
            return
          }
          const scaled = scaleImageToViewport(dims.width, dims.height)
          // Extract filename without extension for the label
          const name = file.name.replace(/\.[^/.]+$/, '')
          // Generate item ID upfront so it matches the uploaded file
          const itemId = uuidv4()
          try {
            // Upload the file itself right away (any size), rather than holding it as a data URL
            startOperation()
            const s3Url = await uploadImage(file, sceneId, itemId, file.name || `dropped-${Date.now()}.png`)
            endOperation()
            onAddImageAt(itemId, x, y, s3Url, scaled.width, scaled.height, name, dims.width, dims.height, file.size)
          } catch (err) {
            endOperation()
            console.error('Failed to upload image, using data URL:', err)
            // Fallback to data URL if upload fails
            try {
              onAddImageAt(itemId, x, y, await readFileAsDataUrl(file), scaled.width, scaled.height, name, dims.width, dims.height, file.size)
            } catch (readErr) {
              console.error('Failed to read dropped image:', readErr)
            }
          }
        })()
      }
      // Handle video files (if video support is enabled)
      else if (isVideoFile(file) && config.features.videoSupport) {
        if (onUploadVideoAt) {
          onUploadVideoAt(file, canvasPos.x + offsetIndex * 20, canvasPos.y + offsetIndex * 20)
        }
        offsetIndex++
      }
      // Handle PDF files
      else if (file.type === 'application/pdf' && onAddPdfAt) {
        const x = canvasPos.x + offsetIndex * 20
        const y = canvasPos.y + offsetIndex * 20
        offsetIndex++
        void (async () => {
          const itemId = uuidv4()
          const name = file.name.replace(/\.[^/.]+$/, '')
          try {
            startOperation()
            const s3Url = await uploadPdf(file, sceneId, itemId, file.name || `document-${Date.now()}.pdf`)
            let thumbnailSrc: string | undefined
            try {
              const proxyUrl = `/api/w/${ACTIVE_WORKSPACE}/scenes/${sceneId}/content-data?contentId=${itemId}&contentType=pdf`
              const thumb = await renderPdfPageToDataUrl(proxyUrl, 1, PDF_MINIMIZED_HEIGHT * 4)
              thumbnailSrc = await uploadPdfThumbnail(thumb.dataUrl, sceneId, itemId)
            } catch (thumbErr) {
              console.error('Failed to generate/upload PDF thumbnail:', thumbErr)
            }
            endOperation()
            onAddPdfAt(itemId, x, y, s3Url, 600, 700, name, file.size, thumbnailSrc)
          } catch (err) {
            endOperation()
            console.error('Failed to upload PDF, using data URL:', err)
            try {
              onAddPdfAt(itemId, x, y, await readFileAsDataUrl(file), 600, 700, name, file.size)
            } catch (readErr) {
              console.error('Failed to read dropped PDF:', readErr)
            }
          }
        })()
      }
      // Handle text files
      else if (onAddTextFileAt && (file.type === 'text/plain' || file.type === 'text/csv' || TEXT_FILE_EXTENSION_PATTERN.test(file.name))) {
        const x = canvasPos.x + offsetIndex * 20
        const y = canvasPos.y + offsetIndex * 20
        offsetIndex++
        void (async () => {
          const fileFormat = getTextFileFormat(file.name) || 'txt'
          const itemId = uuidv4()
          const name = file.name
          try {
            startOperation()
            const s3Url = await uploadTextFile(file, sceneId, itemId, file.name || `document-${Date.now()}.${fileFormat}`, fileFormat)
            endOperation()
            onAddTextFileAt(itemId, x, y, s3Url, 600, 500, name, file.size, fileFormat)
          } catch (err) {
            endOperation()
            console.error('Failed to upload text file, using data URL:', err)
            try {
              onAddTextFileAt(itemId, x, y, await readFileAsDataUrl(file), 600, 500, name, file.size, fileFormat)
            } catch (readErr) {
              console.error('Failed to read dropped text file:', readErr)
            }
          }
        })()
      }
      // Handle 3D model files
      else if (isModel3DFile(file) && onAddModel3DAt) {
        const itemId = uuidv4()
        const fileName = file.name
        const fileSize = file.size
        const format = getModel3DFormat(fileName)
        const name = fileName.replace(/\.[^/.]+$/, '')
        try {
          startOperation()
          const result = await uploadModel3D(file, sceneId, itemId)
          endOperation()
          onAddModel3DAt(itemId, canvasPos.x + offsetIndex * 20, canvasPos.y + offsetIndex * 20,
            result.url, MODEL3D_DEFAULT_WIDTH, MODEL3D_DEFAULT_HEIGHT, name, fileSize, format)
        } catch (err) {
          endOperation()
          console.error('Failed to upload 3D model:', err)
        }
        offsetIndex++
      }
      // Handle Gaussian splat files
      else if (isSplatFile(file) && onAddSplatAt) {
        const itemId = uuidv4()
        const fileName = file.name
        const fileSize = file.size
        const name = fileName.replace(/\.[^/.]+$/, '')
        try {
          startOperation()
          const result = await uploadSplat(file, sceneId, itemId)
          endOperation()
          onAddSplatAt(itemId, canvasPos.x + offsetIndex * 20, canvasPos.y + offsetIndex * 20,
            result.url, SPLAT_DEFAULT_WIDTH, SPLAT_DEFAULT_HEIGHT, name, fileSize, result.format)
        } catch (err) {
          endOperation()
          console.error('Failed to upload splat:', err)
        }
        offsetIndex++
      }
    }
  }

  // Suppress native context menu — our custom menus open on mouseup instead
  // (macOS fires contextmenu on mousedown, which conflicts with right-drag panning)
  const handleContextMenu = (e: Konva.KonvaEventObject<PointerEvent>) => {
    e.evt.preventDefault()
  }

  // Open background/multi-select context menu on right-click mouseup (cross-platform)
  // Deferred with setTimeout(0) because on Windows, browser event order is
  // mousedown → mouseup → contextmenu.  Konva item handlers fire on the
  // contextmenu event and set contextMenuItemHandledRef, but if we check the
  // flag synchronously in mouseup it hasn't been set yet.  Deferring lets
  // the contextmenu event (and Konva's onContextMenu) run first.
  const rightClickMenuHandlerRef = useRef<((e: MouseEvent) => void) | null>(null)
  rightClickMenuHandlerRef.current = (e: MouseEvent) => {
    if (e.button !== 2) return
    if (rightMouseDidDragRef.current) return
    // Create GIF / Create Video / Convert to GIF are modal: right-click only pans
    if (videoCreate.session || gifCreate.session || videoToGif.session) return

    const clientX = e.clientX
    const clientY = e.clientY
    setTimeout(() => {
      if (contextMenuItemHandledRef.current) {
        contextMenuItemHandledRef.current = false
        return
      }

      const pos = { x: clientX, y: clientY }
      if (selectedIds.length > 1) {
        multiSelectContextMenuState.openMenu({}, pos)
        return
      }
      const canvasPos = screenToCanvas(clientX, clientY)
      contextMenuState.openMenu(
        { x: clientX, y: clientY, canvasX: canvasPos.x, canvasY: canvasPos.y },
        pos,
      )
    }, 0)
  }
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const handleMouseDown = (e: MouseEvent) => {
      if (e.button === 2) contextMenuItemHandledRef.current = false
    }
    const handleMouseUp = (e: MouseEvent) => rightClickMenuHandlerRef.current?.(e)
    container.addEventListener('mousedown', handleMouseDown, { capture: true })
    container.addEventListener('mouseup', handleMouseUp)
    return () => {
      container.removeEventListener('mousedown', handleMouseDown, { capture: true })
      container.removeEventListener('mouseup', handleMouseUp)
    }
  }, [])

  // Handle paste from context menu
  const handleContextMenuPaste = async () => {
    if (!contextMenuState.menuData) return
    await clipboard.handleContextMenuPaste(contextMenuState.menuData.canvasX, contextMenuState.menuData.canvasY)
    contextMenuState.closeMenu()
  }

  const handleTextDblClick = (id: string) => {
    setEditingTextId(id)
    setTimeout(() => {
      textareaRef.current?.focus()
      textareaRef.current?.select()
    }, 0)
  }

  const handleTextareaBlur = () => {
    if (editingTextId && textareaRef.current) {
      onUpdateItem(editingTextId, { text: textareaRef.current.value })
    }
    setEditingTextId(null)
  }

  const handleTextareaKeyDown = (e: React.KeyboardEvent) => {
    keyboardHandlers.handleTextareaKeyDown(e, editingTextId, textareaRef, onUpdateItem, setEditingTextId)
  }

  // HTML item label editing handlers
  const handleHtmlLabelDblClick = (id: string) => {
    setEditingHtmlLabelId(id)
    setTimeout(() => {
      htmlLabelInputRef.current?.focus()
      htmlLabelInputRef.current?.select()
    }, 0)
  }

  const handleHtmlLabelBlur = () => {
    if (editingHtmlLabelId && htmlLabelInputRef.current) {
      onUpdateItem(editingHtmlLabelId, { label: htmlLabelInputRef.current.value })
    }
    setEditingHtmlLabelId(null)
  }

  const handleHtmlLabelKeyDown = (e: React.KeyboardEvent) => {
    keyboardHandlers.handleHtmlLabelKeyDown(e, setEditingHtmlLabelId, handleHtmlLabelBlur)
  }

  // Video item label editing handlers
  const handleVideoLabelDblClick = (id: string) => {
    setEditingVideoLabelId(id)
    setTimeout(() => {
      videoLabelInputRef.current?.focus()
      videoLabelInputRef.current?.select()
    }, 0)
  }

  const handleVideoLabelBlur = () => {
    if (editingVideoLabelId && videoLabelInputRef.current) {
      onUpdateItem(editingVideoLabelId, { name: videoLabelInputRef.current.value })
    }
    setEditingVideoLabelId(null)
  }

  const handleVideoLabelKeyDown = (e: React.KeyboardEvent) => {
    keyboardHandlers.handleVideoLabelKeyDown(e, setEditingVideoLabelId, handleVideoLabelBlur)
  }

  const getEditingVideoItem = (): VideoItem | null => {
    if (!editingVideoLabelId) return null
    const item = items.find((i) => i.id === editingVideoLabelId)
    if (!item || item.type !== 'video') return null
    return item
  }
  const editingVideoItem = getEditingVideoItem()

  // Image item label editing handlers
  const handleImageLabelDblClick = (id: string) => {
    setEditingImageLabelId(id)
    setTimeout(() => {
      imageLabelInputRef.current?.focus()
      imageLabelInputRef.current?.select()
    }, 0)
  }

  const handleImageLabelBlur = () => {
    if (editingImageLabelId && imageLabelInputRef.current) {
      onUpdateItem(editingImageLabelId, { name: imageLabelInputRef.current.value })
    }
    setEditingImageLabelId(null)
  }

  const handleImageLabelKeyDown = (e: React.KeyboardEvent) => {
    keyboardHandlers.handleImageLabelKeyDown(e, setEditingImageLabelId, handleImageLabelBlur)
  }

  const getEditingImageItem = (): ImageItem | null => {
    if (!editingImageLabelId) return null
    const item = items.find((i) => i.id === editingImageLabelId)
    if (!item || item.type !== 'image') return null
    return item
  }
  const editingImageItem = getEditingImageItem()

  // PDF item label editing handlers
  const handlePdfLabelDblClick = (id: string) => {
    setEditingPdfLabelId(id)
    setTimeout(() => {
      pdfLabelInputRef.current?.focus()
      pdfLabelInputRef.current?.select()
    }, 0)
  }

  const handlePdfLabelBlur = () => {
    if (editingPdfLabelId && pdfLabelInputRef.current) {
      onUpdateItem(editingPdfLabelId, { name: pdfLabelInputRef.current.value })
    }
    setEditingPdfLabelId(null)
  }

  const handlePdfLabelKeyDown = (e: React.KeyboardEvent) => {
    keyboardHandlers.handlePdfLabelKeyDown(e, setEditingPdfLabelId, handlePdfLabelBlur)
  }

  const getEditingPdfItem = (): PdfItem | null => {
    if (!editingPdfLabelId) return null
    const item = items.find((i) => i.id === editingPdfLabelId)
    if (!item || item.type !== 'pdf') return null
    return item
  }
  const editingPdfItem = getEditingPdfItem()

  const handleTogglePdfMinimized = useCallback((id: string) => {
    onTogglePdfMinimized?.(id)
  }, [onTogglePdfMinimized])

  const handleToggleModel3DMinimized = useCallback((id: string) => {
    onToggleModel3DMinimized?.(id)
  }, [onToggleModel3DMinimized])

  const handleToggleSplatMinimized = useCallback((id: string) => {
    onToggleSplatMinimized?.(id)
  }, [onToggleSplatMinimized])

  // Coding robot label editing handlers
  const handleRobotLabelDblClick = (id: string) => {
    setEditingRobotLabelId(id)
    setTimeout(() => {
      robotLabelInputRef.current?.focus()
      robotLabelInputRef.current?.select()
    }, 0)
  }

  const handleRobotLabelBlur = () => {
    if (editingRobotLabelId && robotLabelInputRef.current) {
      onUpdateItem(editingRobotLabelId, { label: robotLabelInputRef.current.value })
    }
    setEditingRobotLabelId(null)
  }

  const handleRobotLabelKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') setEditingRobotLabelId(null)
    else if (e.key === 'Enter') handleRobotLabelBlur()
  }

  const editingRobotItem = (() => {
    const item = editingRobotLabelId ? items.find((i) => i.id === editingRobotLabelId) : undefined
    return item?.type === 'coding-robot' ? item : null
  })()

  // Text file item label editing handlers
  const handleTextFileLabelDblClick = (id: string) => {
    setEditingTextFileLabelId(id)
    setTimeout(() => {
      textFileLabelInputRef.current?.focus()
      textFileLabelInputRef.current?.select()
    }, 0)
  }

  const handleTextFileLabelBlur = () => {
    if (editingTextFileLabelId && textFileLabelInputRef.current) {
      onUpdateItem(editingTextFileLabelId, { name: textFileLabelInputRef.current.value })
    }
    setEditingTextFileLabelId(null)
  }

  const handleTextFileLabelKeyDown = (e: React.KeyboardEvent) => {
    keyboardHandlers.handleTextFileLabelKeyDown(e, setEditingTextFileLabelId, handleTextFileLabelBlur)
  }

  const getEditingTextFileItem = (): TextFileItem | null => {
    if (!editingTextFileLabelId) return null
    const item = items.find((i) => i.id === editingTextFileLabelId)
    if (!item || item.type !== 'text-file') return null
    return item
  }
  const editingTextFileItem = getEditingTextFileItem()

  const handleToggleTextFileMinimized = useCallback((id: string) => {
    onToggleTextFileMinimized?.(id)
  }, [onToggleTextFileMinimized])

  const handleToggleTextFileMono = useCallback((id: string) => {
    const item = items.find((i) => i.id === id)
    if (!item || item.type !== 'text-file') return
    onUpdateItem(id, { fontMono: !(item.fontMono ?? false) } as Partial<CanvasItem>, true)
  }, [items, onUpdateItem])

  const handleChangeTextFileFontSize = useCallback((id: string, delta: number) => {
    const item = items.find((i) => i.id === id)
    if (!item || item.type !== 'text-file') return
    const currentSize = item.fontSize ?? 14
    const newSize = Math.max(8, Math.min(48, currentSize + delta))
    onUpdateItem(id, { fontSize: newSize } as Partial<CanvasItem>, true)
  }, [items, onUpdateItem])

  const handleToggleTextFileViewType = useCallback((id: string) => {
    const item = items.find((i) => i.id === id)
    if (!item || item.type !== 'text-file') return
    if (item.fileFormat === 'md') {
      const current = item.viewType ?? 'markdown'
      onUpdateItem(id, { viewType: current === 'markdown' ? 'raw' : 'markdown' } as Partial<CanvasItem>, true)
    } else {
      const current = item.viewType ?? (item.fileFormat === 'csv' ? 'table' : 'raw')
      onUpdateItem(id, { viewType: current === 'table' ? 'raw' : 'table' } as Partial<CanvasItem>, true)
    }
  }, [items, onUpdateItem])

  const getEditingHtmlItem = () => {
    if (!editingHtmlLabelId) return null
    const item = items.find((i) => i.id === editingHtmlLabelId)
    if (!item || item.type !== 'html') return null
    return item
  }
  const editingHtmlItem = getEditingHtmlItem()

  const getEditingTextItem = () => {
    if (!editingTextId) return null
    const item = items.find((i) => i.id === editingTextId)
    if (!item || item.type !== 'text') return null
    return item
  }

  const editingItem = getEditingTextItem()
  const editingPrompt = promptEditing.getEditingItem() as PromptItem | null
  const editingImageGenPrompt = imageGenPromptEditing.getEditingItem() as ImageGenPromptItem | null
  const editingHtmlGenPrompt = htmlGenPromptEditing.getEditingItem() as HTMLGenPromptItem | null

  // Selected text blocks in reading order, concatenated with newlines (a robot's message, if none is typed)
  const robotSelectedText = sortByReadingOrder(items
    .filter((item) => item.type === 'text' && selectedIds.includes(item.id)))
    .map((item) => item.type === 'text' ? item.text : '')
    .join('\n')

  // Props a robot's panel takes on the canvas and docked alike
  const robotOverlayProps = (item: CodingRobotItem) => ({
    item,
    stageScale,
    stagePos,
    isRunning: runningCodingRobotIds.has(item.id),
    isAnyDragActive,
    selectedTextContent: robotSelectedText,
    contextSummaryLines: promptContextSummaries[item.id],
    sessionView: codingRobotSessions.get(item.id),
    onSendMessage: onSendCodingRobotMessage,
    onStopMessage: onStopCodingRobotMessage,
    onNewSession: onNewCodingRobotSession,
    folderPrompt: robotFolderPrompt?.itemId === item.id ? robotFolderPrompt : null,
    onOpenFolderPrompt: openRobotFolderPrompt,
    onCloseFolderPrompt: closeRobotFolderPrompt,
    onUpdateItem,
    onSelectItems,
    selectedIds,
  })

  const renderDock = (robot: CodingRobotItem & { dock: RobotDock }) => {
    const width = robot.dock.collapsed ? ROBOT_DOCK_COLLAPSED_WIDTH : dockLiveWidths[robot.id] ?? robot.dock.width
    // Down to the status bar, which is fixed over the bottom of the window
    const height = stageSize.height - STATUS_BAR_HEIGHT
    return (
      <CodingRobotDock
        item={robot}
        width={width}
        height={height}
        sessionFolder={codingRobotSessions.get(robot.id)?.session?.cwd}
        onResize={(w) => handleRobotDockResize(robot, w)}
        onResizeEnd={() => handleRobotDockResizeEnd(robot)}
        onUndock={() => handleRobotUndock(robot)}
        onUndockAt={(clientX, clientY) => handleRobotUndock(robot, { clientX, clientY })}
        onRename={(label) => onUpdateItem(robot.id, { label })}
        onFolderClick={() => handleRobotFolderClick(robot)}
        onOpenFolder={(folder) => handleRobotOpenFolder(robot, folder)}
        onToggleCollapse={() => handleRobotDockToggleCollapse(robot)}
      >
        <CodingRobotOverlay
          {...robotOverlayProps(robot)}
          isSelected={false}
          dockFrame={{ width: width - ROBOT_DOCK_BORDER_WIDTH, height: height - ROBOT_DOCK_HEADER_HEIGHT }}
        />
      </CodingRobotDock>
    )
  }

  return (
    <div ref={wrapperRef} style={{ display: 'flex', flex: 1, minWidth: 0, minHeight: 0, position: 'relative' }}>
    {leftDockedRobot && renderDock(leftDockedRobot)}
    <div ref={containerRef} style={{ position: 'relative', flex: 1, minWidth: 0, overflow: 'hidden', backgroundColor: '#555555' }} onDragOver={handleDragOver} onDrop={handleDrop}>
      <Stage
        ref={stageRef}
        width={stageSize.width}
        height={stageSize.height}
        x={stagePos.x}
        y={stagePos.y}
        scaleX={stageScale}
        scaleY={stageScale}
        onWheel={handleWheel}
        onClick={handleStageClick}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onContextMenu={handleContextMenu}
      >
      <Layer ref={layerRef} onDragStart={handleLayerDragStart} onDragMove={handleLayerDragMove} onDragEnd={handleLayerDragEnd}>
        {/* Canvas items */}
        {items.map((item) => {
          if (item.type === 'text') {
            return (
              <TextItemRenderer
                key={item.id}
                item={item}
                isSelected={selectedIds.includes(item.id)}
                isEditing={editingTextId === item.id}
                onItemClick={handleItemClick}
                onDblClick={handleTextDblClick}
                onContextMenu={(e, id) => {
                  if (rightMouseDidDragRef.current) return
                  contextMenuItemHandledRef.current = true
                  const pos = { x: e.evt.clientX, y: e.evt.clientY }
                  if (selectedIds.length > 1 && selectedIds.includes(id)) {
                    multiSelectContextMenuState.openMenu({}, pos)
                  } else {
                    textContextMenuState.openMenu({ textId: id }, pos)
                  }
                }}
                onUpdateItem={handleUpdateItem}
              />
            )
          } else if (item.type === 'image') {
            // Hide the image item when it's being cropped
            if (croppingImageId === item.id || multiCropIds.includes(item.id)) return null
            const img = loadedImages.get(item.src)
            if (!img) return null
            const itemIsGif = gifIds.has(item.id)
            return (
              <ImageItemRenderer
                key={item.id}
                item={item}
                image={img}
                isSelected={selectedIds.includes(item.id)}
                isGif={itemIsGif}
                editingImageLabelId={editingImageLabelId}
                onItemClick={handleItemClick}
                onContextMenu={(e, id) => {
                  if (rightMouseDidDragRef.current) return
                  contextMenuItemHandledRef.current = true
                  const pos = { x: e.evt.clientX, y: e.evt.clientY }
                  if (selectedIds.length > 1 && selectedIds.includes(id)) {
                    multiSelectContextMenuState.openMenu({}, pos)
                  } else {
                    imageContextMenuState.openMenu({ imageId: id }, pos)
                  }
                }}
                onUpdateItem={handleUpdateItem}
                onLabelDblClick={handleImageLabelDblClick}
                setGifItemTransforms={itemIsGif ? setGifItemTransforms : undefined}
                stageScale={stageScale}
              />
            )
          } else if (item.type === 'video') {
            // Hide the video item when it's being cropped/edited
            if (editingVideoId === item.id) return null
            return (
              <VideoItemRenderer
                key={item.id}
                item={item}
                isSelected={selectedIds.includes(item.id)}
                editingVideoLabelId={editingVideoLabelId}
                onItemClick={handleItemClick}
                onContextMenu={(e, id) => {
                  if (rightMouseDidDragRef.current) return
                  contextMenuItemHandledRef.current = true
                  const pos = { x: e.evt.clientX, y: e.evt.clientY }
                  if (selectedIds.length > 1 && selectedIds.includes(id)) {
                    multiSelectContextMenuState.openMenu({}, pos)
                  } else {
                    videoContextMenuState.openMenu({ videoId: id }, pos)
                  }
                }}
                onUpdateItem={handleUpdateItem}
                onLabelDblClick={handleVideoLabelDblClick}
                setVideoItemTransforms={setVideoItemTransforms}
                stageScale={stageScale}
              />
            )
          } else if (item.type === 'prompt') {
            return (
              <PromptItemRenderer
                key={item.id}
                item={item}
                theme={PROMPT_THEME}
                isSelected={selectedIds.includes(item.id)}
                isRunning={runningPromptIds.has(item.id)}
                isOffline={isOffline}
                pulsePhase={pulsePhase}
                editing={promptEditing}
                onItemClick={handleItemClick}
                onUpdateItem={handleUpdateItem}
                onOpenModelMenu={(id, pos) => modelMenu.openMenu(id, pos)}
                onRun={onRunPrompt}
                onShowTooltip={handleShowTooltip}
                contextSummaryLines={promptContextSummaries[item.id]}
              />
            )
          } else if (item.type === 'image-gen-prompt') {
            return (
              <PromptItemRenderer
                key={item.id}
                item={item}
                theme={IMAGE_GEN_PROMPT_THEME}
                isSelected={selectedIds.includes(item.id)}
                isRunning={runningImageGenPromptIds.has(item.id)}
                isOffline={isOffline}
                pulsePhase={pulsePhase}
                editing={imageGenPromptEditing}
                onItemClick={handleItemClick}
                onUpdateItem={handleUpdateItem}
                onOpenModelMenu={(id, pos) => imageGenModelMenu.openMenu(id, pos)}
                onRun={onRunImageGenPrompt}
                onShowTooltip={handleShowTooltip}
                contextSummaryLines={promptContextSummaries[item.id]}
              />
            )
          } else if (item.type === 'html-gen-prompt') {
            return (
              <PromptItemRenderer
                key={item.id}
                item={item}
                theme={HTML_GEN_PROMPT_THEME}
                isSelected={selectedIds.includes(item.id)}
                isRunning={runningHtmlGenPromptIds.has(item.id)}
                isOffline={isOffline}
                pulsePhase={pulsePhase}
                editing={htmlGenPromptEditing}
                onItemClick={handleItemClick}
                onUpdateItem={handleUpdateItem}
                onOpenModelMenu={(id, pos) => htmlGenModelMenu.openMenu(id, pos)}
                onRun={onRunHtmlGenPrompt}
                onShowTooltip={handleShowTooltip}
                contextSummaryLines={promptContextSummaries[item.id]}
              />
            )
          } else if (item.type === 'coding-robot') {
            // Docked robots are side panels, not on the canvas
            if (item.dock) return null
            return (
              <CodingRobotItemRenderer
                key={item.id}
                item={item}
                isSelected={selectedIds.includes(item.id)}
                isRunning={runningCodingRobotIds.has(item.id)}
                pulsePhase={pulsePhase}
                onItemClick={handleItemClick}
                onUpdateItem={onUpdateItem}
                onFolderClick={handleRobotFolderClick}
                onOpenFolder={handleRobotOpenFolder}
                isEditingLabel={editingRobotLabelId === item.id}
                onLabelDblClick={handleRobotLabelDblClick}
                sessionFolder={codingRobotSessions.get(item.id)?.session?.cwd}
                onDockDrag={handleRobotDockDrag}
                onDockDrop={handleRobotDockDrop}
                setCodingRobotItemTransforms={setCodingRobotItemTransforms}
              />
            )
          } else if (item.type === 'html') {
            return (
              <HtmlItemRenderer
                key={item.id}
                item={item}
                isSelected={selectedIds.includes(item.id)}
                editingHtmlLabelId={editingHtmlLabelId}
                exportMenu={exportMenu}
                onItemClick={handleItemClick}
                onUpdateItem={handleUpdateItem}
                onLabelDblClick={handleHtmlLabelDblClick}
                setHtmlItemTransforms={setHtmlItemTransforms}
                setIsViewportTransforming={setIsViewportTransforming}
              />
            )
          } else if (item.type === 'pdf') {
            return (
              <PdfItemRenderer
                key={item.id}
                item={item}
                isSelected={selectedIds.includes(item.id)}
                editingPdfLabelId={editingPdfLabelId}
                onItemClick={handleItemClick}
                onContextMenu={(e, id) => {
                  if (rightMouseDidDragRef.current) return
                  contextMenuItemHandledRef.current = true
                  const pos = { x: e.evt.clientX, y: e.evt.clientY }
                  if (selectedIds.length > 1 && selectedIds.includes(id)) {
                    multiSelectContextMenuState.openMenu({}, pos)
                  } else {
                    pdfContextMenuState.openMenu({ pdfId: id }, pos)
                  }
                }}
                onUpdateItem={handleUpdateItem}
                onLabelDblClick={handlePdfLabelDblClick}
                onToggleMinimized={handleTogglePdfMinimized}
                setPdfItemTransforms={setPdfItemTransforms}
                setIsViewportTransforming={setIsViewportTransforming}
              />
            )
          } else if (item.type === 'text-file') {
            return (
              <TextFileItemRenderer
                key={item.id}
                item={item}
                isSelected={selectedIds.includes(item.id)}
                editingTextFileLabelId={editingTextFileLabelId}
                onItemClick={handleItemClick}
                onContextMenu={(e, id) => {
                  if (rightMouseDidDragRef.current) return
                  contextMenuItemHandledRef.current = true
                  const pos = { x: e.evt.clientX, y: e.evt.clientY }
                  if (selectedIds.length > 1 && selectedIds.includes(id)) {
                    multiSelectContextMenuState.openMenu({}, pos)
                  } else {
                    textFileContextMenuState.openMenu({ textFileId: id }, pos)
                  }
                }}
                onUpdateItem={handleUpdateItem}
                onLabelDblClick={handleTextFileLabelDblClick}
                onToggleMinimized={handleToggleTextFileMinimized}
                onToggleMono={handleToggleTextFileMono}
                onChangeFontSize={handleChangeTextFileFontSize}
                onToggleViewType={handleToggleTextFileViewType}
                onCopyContent={(id) => {
                  const content = textFileContents.get(id)
                  if (content) {
                    navigator.clipboard.writeText(content)
                  }
                }}
                setTextFileItemTransforms={setTextFileItemTransforms}
                setIsViewportTransforming={setIsViewportTransforming}
              />
            )
          } else if (item.type === 'embed-video') {
            return (
              <EmbedVideoItemRenderer
                key={item.id}
                item={item}
                isSelected={selectedIds.includes(item.id)}
                stageScale={stageScale}
                onItemClick={handleItemClick}
                onUpdateItem={handleUpdateItem}
                setEmbedVideoItemTransforms={setEmbedVideoItemTransforms}
              />
            )
          } else if (item.type === 'model3d') {
            return (
              <Model3DItemRenderer
                key={item.id}
                item={item}
                isSelected={selectedIds.includes(item.id)}
                onItemClick={handleItemClick}
                onContextMenu={(e, id) => {
                  if (rightMouseDidDragRef.current) return
                  contextMenuItemHandledRef.current = true
                  const pos = { x: e.evt.clientX, y: e.evt.clientY }
                  if (selectedIds.length > 1 && selectedIds.includes(id)) {
                    multiSelectContextMenuState.openMenu({}, pos)
                  } else {
                    model3DContextMenuState.openMenu({ model3DId: id }, pos)
                  }
                }}
                onUpdateItem={handleUpdateItem}
                onToggleMinimized={handleToggleModel3DMinimized}
                setModel3DItemTransforms={setModel3DItemTransforms}
                setIsViewportTransforming={setIsViewportTransforming}
              />
            )
          } else if (item.type === 'splat') {
            return (
              <SplatItemRenderer
                key={item.id}
                item={item}
                isSelected={selectedIds.includes(item.id)}
                onItemClick={handleItemClick}
                onContextMenu={(e, id) => {
                  if (rightMouseDidDragRef.current) return
                  contextMenuItemHandledRef.current = true
                  const pos = { x: e.evt.clientX, y: e.evt.clientY }
                  if (selectedIds.length > 1 && selectedIds.includes(id)) {
                    multiSelectContextMenuState.openMenu({}, pos)
                  } else {
                    splatContextMenuState.openMenu({ splatId: id }, pos)
                  }
                }}
                onUpdateItem={handleUpdateItem}
                onToggleMinimized={handleToggleSplatMinimized}
                setSplatItemTransforms={setSplatItemTransforms}
                setIsViewportTransforming={setIsViewportTransforming}
              />
            )
          }
          return null
        })}

        {/* Video upload placeholders */}
        {videoPlaceholders?.map((ph) => (
          <Group key={`placeholder-${ph.id}`} x={ph.x} y={ph.y}>
            <Rect
              width={ph.width}
              height={ph.height}
              fill="#1a1a2e"
              stroke="#666"
              strokeWidth={2}
              dash={[10, 5]}
              cornerRadius={4}
            />
            <Text
              // Once the file is sent the server still has to store it (and transcode some formats)
              text={ph.progress === undefined ? `Uploading ${ph.name}...`
                : ph.progress < 100 ? `Uploading ${ph.name}... ${ph.progress}%`
                  : ph.processing === undefined ? `Processing ${ph.name}...`
                    : `Processing ${ph.name}... ${ph.processing}%`}
              width={ph.width}
              height={ph.height}
              align="center"
              verticalAlign="middle"
              fill="#888"
              fontSize={16}
            />
          </Group>
        ))}

        {/* Conversion placeholders (video→GIF, GIF→video) */}
        {conversionPlaceholders.map((ph) => (
          <Group key={`conversion-${ph.id}`} x={ph.x} y={ph.y}>
            <Rect
              width={ph.width}
              height={ph.height}
              fill="#1a1a2e"
              stroke="#666"
              strokeWidth={2}
              dash={[10, 5]}
              cornerRadius={4}
            />
            <Text
              text={`Converting ${ph.name}...`}
              width={ph.width}
              height={ph.height}
              align="center"
              verticalAlign="middle"
              fill="#888"
              fontSize={16}
            />
          </Group>
        ))}

        {/* Quick prompt generation placeholders */}
        {quickPromptPlaceholders.map((ph) => {
          const pulseIntensity = (Math.sin(pulsePhase) + 1) / 2
          const theme = ph.type === 'image' ? IMAGE_GEN_PROMPT_THEME : PROMPT_THEME
          const strokeColor = getPulseColor(pulseIntensity, theme.pulseBorder)
          const fillOpacity = 0.08 + 0.06 * pulseIntensity
          return (
            <Group key={`quickprompt-${ph.id}`} x={ph.x} y={ph.y}>
              <Rect
                width={ph.width}
                height={ph.height}
                fill={theme.border}
                opacity={fillOpacity}
                stroke={strokeColor}
                strokeWidth={2 + pulseIntensity}
                dash={[10, 5]}
                cornerRadius={4}
              />
              <Text
                text={ph.type === 'image' ? 'Generating image...' : 'Generating...'}
                width={ph.width}
                height={ph.height}
                align="center"
                verticalAlign="middle"
                fill={strokeColor}
                fontSize={16}
                fontFamily="sans-serif"
              />
            </Group>
          )
        })}

        {/* Selection rectangle */}
        {selectionRect && (
          <Rect
            x={selectionRect.x}
            y={selectionRect.y}
            width={selectionRect.width}
            height={selectionRect.height}
            fill="rgba(0, 102, 204, 0.1)"
            stroke={COLOR_SELECTED}
            strokeWidth={1}
          />
        )}

        {/* Transformer for text - width resizing only, text reflows */}
        <Transformer
          ref={textTransformerRef}
          rotateEnabled={false}
          enabledAnchors={['top-left', 'top-right', 'bottom-left', 'bottom-right']}
          keepRatio={false}
          boundBoxFunc={(oldBox, newBox) => {
            // Prevent too small width
            if (newBox.width < MIN_TEXT_WIDTH) {
              return oldBox
            }
            return newBox
          }}
        />
        {/* Transformer for images - corner handles only, no rotation */}
        <Transformer
          ref={imageTransformerRef}
          rotateEnabled={false}
          enabledAnchors={['top-left', 'top-right', 'bottom-left', 'bottom-right']}
          keepRatio={true}
        />
        {/* Transformer for prompts - free resize, no rotation */}
        <Transformer
          ref={promptTransformerRef}
          rotateEnabled={false}
          enabledAnchors={['top-left', 'top-right', 'bottom-left', 'bottom-right']}
          keepRatio={false}
          boundBoxFunc={(oldBox, newBox) => {
            if (newBox.width < MIN_PROMPT_WIDTH || newBox.height < MIN_PROMPT_HEIGHT) {
              return oldBox
            }
            return newBox
          }}
        />
        {/* Transformer for image gen prompts - free resize, no rotation */}
        <Transformer
          ref={imageGenPromptTransformerRef}
          rotateEnabled={false}
          enabledAnchors={['top-left', 'top-right', 'bottom-left', 'bottom-right']}
          keepRatio={false}
          boundBoxFunc={(oldBox, newBox) => {
            if (newBox.width < MIN_PROMPT_WIDTH || newBox.height < MIN_PROMPT_HEIGHT) {
              return oldBox
            }
            return newBox
          }}
        />
        {/* Transformer for HTML gen prompts - free resize, no rotation */}
        <Transformer
          ref={htmlGenPromptTransformerRef}
          rotateEnabled={false}
          enabledAnchors={['top-left', 'top-right', 'bottom-left', 'bottom-right']}
          keepRatio={false}
          boundBoxFunc={(oldBox, newBox) => {
            if (newBox.width < MIN_PROMPT_WIDTH || newBox.height < MIN_PROMPT_HEIGHT) {
              return oldBox
            }
            return newBox
          }}
        />
        {/* Transformer for Coding Robot prompts - free resize, no rotation */}
        <Transformer
          ref={codingRobotTransformerRef}
          rotateEnabled={false}
          enabledAnchors={['top-left', 'top-right', 'bottom-left', 'bottom-right']}
          keepRatio={false}
          boundBoxFunc={(oldBox, newBox) => {
            if (newBox.width < MIN_PROMPT_WIDTH || newBox.height < MIN_PROMPT_HEIGHT) {
              return oldBox
            }
            return newBox
          }}
        />
        {/* Transformer for HTML views - free scaling, no rotation */}
        <Transformer
          ref={htmlTransformerRef}
          rotateEnabled={false}
          enabledAnchors={['top-left', 'top-right', 'bottom-left', 'bottom-right', 'middle-left', 'middle-right', 'top-center', 'bottom-center']}
          keepRatio={false}
          boundBoxFunc={(oldBox, newBox) => {
            if (newBox.width < MIN_PROMPT_WIDTH || newBox.height < MIN_PROMPT_HEIGHT) {
              return oldBox
            }
            return newBox
          }}
        />
        {/* Transformer for PDFs - free resize, no rotation */}
        <Transformer
          ref={pdfTransformerRef}
          rotateEnabled={false}
          enabledAnchors={['top-left', 'top-right', 'bottom-left', 'bottom-right', 'middle-left', 'middle-right', 'top-center', 'bottom-center']}
          keepRatio={false}
          boundBoxFunc={(oldBox, newBox) => {
            if (newBox.width < MIN_PROMPT_WIDTH || newBox.height < MIN_PROMPT_HEIGHT) {
              return oldBox
            }
            return newBox
          }}
        />
        {/* Transformer for text files - free resize, no rotation */}
        <Transformer
          ref={textFileTransformerRef}
          rotateEnabled={false}
          enabledAnchors={['top-left', 'top-right', 'bottom-left', 'bottom-right', 'middle-left', 'middle-right', 'top-center', 'bottom-center']}
          keepRatio={false}
          boundBoxFunc={(oldBox, newBox) => {
            if (newBox.width < MIN_PROMPT_WIDTH || newBox.height < MIN_PROMPT_HEIGHT) {
              return oldBox
            }
            return newBox
          }}
        />
        {/* Transformer for videos - corner handles only, keep aspect ratio */}
        <Transformer
          ref={videoTransformerRef}
          rotateEnabled={false}
          enabledAnchors={['top-left', 'top-right', 'bottom-left', 'bottom-right']}
          keepRatio={true}
        />
        {/* Transformer for embed videos - corner handles only, keep aspect ratio */}
        <Transformer
          ref={embedVideoTransformerRef}
          rotateEnabled={false}
          enabledAnchors={['top-left', 'top-right', 'bottom-left', 'bottom-right']}
          keepRatio={true}
        />
        {/* Transformer for 3D models - free resize, no rotation */}
        <Transformer
          ref={model3DTransformerRef}
          rotateEnabled={false}
          enabledAnchors={['top-left', 'top-right', 'bottom-left', 'bottom-right', 'middle-left', 'middle-right', 'top-center', 'bottom-center']}
          keepRatio={false}
          boundBoxFunc={(oldBox, newBox) => {
            if (newBox.width < MIN_PROMPT_WIDTH || newBox.height < MIN_PROMPT_HEIGHT) {
              return oldBox
            }
            return newBox
          }}
        />
        {/* Transformer for splats - free resize, no rotation */}
        <Transformer
          ref={splatTransformerRef}
          rotateEnabled={false}
          enabledAnchors={['top-left', 'top-right', 'bottom-left', 'bottom-right', 'middle-left', 'middle-right', 'top-center', 'bottom-center']}
          keepRatio={false}
          boundBoxFunc={(oldBox, newBox) => {
            if (newBox.width < MIN_PROMPT_WIDTH || newBox.height < MIN_PROMPT_HEIGHT) {
              return oldBox
            }
            return newBox
          }}
        />
      </Layer>
    </Stage>

      {/* HTML iframe overlays - tracks Konva rects during drag/transform */}
      {/* HTML iframe overlays — use visibility instead of unmount during zoom
         so the browser preserves iframe scroll handling */}
      {items
        .filter((item) => item.type === 'html')
        .map((item) => {
          if (item.type !== 'html') return null
          const zoom = item.zoom ?? 1
          // Use real-time transform state if available, otherwise use item state
          const transform = htmlItemTransforms.get(item.id)
          const x = transform?.x ?? item.x
          const y = transform?.y ?? item.y
          const width = transform?.width ?? item.width
          const height = transform?.height ?? item.height
          const isSelected = selectedIds.includes(item.id)
          // Allow iframe interaction when selected and not dragging
          const iframeInteractive = isSelected && !isAnyDragActive
          return (
            <div
              key={`html-${item.id}`}
              style={{
                position: 'absolute',
                top: (y + HTML_HEADER_HEIGHT) * stageScale + stagePos.y,
                left: x * stageScale + stagePos.x,
                width: width * stageScale,
                height: height * stageScale,
                overflow: 'hidden',
                borderRadius: '0 0 4px 4px',
                zIndex: Z_IFRAME_OVERLAY,
                visibility: isViewportTransforming ? 'hidden' : 'visible',
              }}
            >
              <iframe
                ref={setupIframeCtrlWheel}
                srcDoc={item.html}
                sandbox="allow-same-origin"
                style={{
                  width: (width * stageScale) / zoom,
                  height: (height * stageScale) / zoom,
                  border: 'none',
                  transform: `scale(${zoom})`,
                  transformOrigin: 'top left',
                  background: '#fff',
                }}
              />
              {!iframeInteractive && (
                <div
                  ref={(el) => {
                    if (!el) return
                    el.addEventListener('wheel', (ev) => {
                      ev.preventDefault()
                      ev.stopPropagation()
                      const stage = document.querySelector('.konvajs-content')
                      if (stage) stage.dispatchEvent(new WheelEvent('wheel', ev))
                    }, { passive: false })
                    // Clear text selection inside the iframe when overlay appears (deselected)
                    const iframe = el.previousElementSibling as HTMLIFrameElement
                    try { iframe?.contentWindow?.getSelection()?.removeAllRanges() } catch (_) { /* cross-origin */ }
                  }}
                  onMouseDown={(e) => {
                    if (e.shiftKey) {
                      onSelectItems([...selectedIds, item.id])
                    } else {
                      onSelectItems([item.id])
                    }
                  }}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    height: '100%',
                  }}
                />
              )}
            </div>
          )
        })}

      {/* PDF iframe overlays */}
      {!isViewportTransforming && items
        .filter((item) => item.type === 'pdf' && !(item as PdfItem).minimized)
        .map((item) => {
          if (item.type !== 'pdf') return null
          const transform = pdfItemTransforms.get(item.id)
          const x = transform?.x ?? item.x
          const y = transform?.y ?? item.y
          const width = transform?.width ?? item.width
          const height = transform?.height ?? item.height
          const isSelected = selectedIds.includes(item.id)
          const isDragging = !!transform
          const iframeInteractive = isSelected && !isAnyDragActive && !isDragging
          return (
            <div
              key={`pdf-${item.id}`}
              style={{
                position: 'absolute',
                top: (y + PDF_HEADER_HEIGHT) * stageScale + stagePos.y,
                left: x * stageScale + stagePos.x,
                width: width * stageScale,
                height: height * stageScale,
                overflow: 'hidden',
                borderRadius: '0 0 4px 4px',
                zIndex: Z_IFRAME_OVERLAY,
                pointerEvents: iframeInteractive ? 'auto' : 'none',
              }}
            >
              <iframe
                src={`${item.src}#navpanes=0&toolbar=1&view=FitH`}
                style={{
                  width: width * stageScale,
                  height: height * stageScale,
                  border: 'none',
                  pointerEvents: iframeInteractive ? 'auto' : 'none',
                  background: '#fff',
                }}
              />
            </div>
          )
        })}

      {/* 3D model overlays */}
      {!isViewportTransforming && items
        .filter((item) => item.type === 'model3d' && !(item as Model3DItem).minimized)
        .map((item) => {
          if (item.type !== 'model3d') return null
          return (
            <Model3DOverlay
              key={`model3d-${item.id}`}
              item={item}
              stageScale={stageScale}
              stagePos={stagePos}
              isSelected={selectedIds.includes(item.id)}
              isAnyDragActive={isAnyDragActive}
              transform={model3DItemTransforms.get(item.id)}
              resetKey={model3DResetKeys.get(item.id)}
              onUpdateItem={handleUpdateItem}
              onContextMenu={(e, id) => {
                contextMenuItemHandledRef.current = true
                const pos = { x: e.clientX, y: e.clientY }
                model3DContextMenuState.openMenu({ model3DId: id }, pos)
              }}
            />
          )
        })}

      {/* Gaussian splat overlays */}
      {!isViewportTransforming && items
        .filter((item) => item.type === 'splat' && !(item as SplatItem).minimized)
        .map((item) => {
          if (item.type !== 'splat') return null
          return (
            <SplatOverlay
              key={`splat-${item.id}`}
              item={item}
              stageScale={stageScale}
              stagePos={stagePos}
              isSelected={selectedIds.includes(item.id)}
              isAnyDragActive={isAnyDragActive}
              transform={splatItemTransforms.get(item.id)}
              resetKey={splatResetKeys.get(item.id)}
              onUpdateItem={handleUpdateItem}
              onContextMenu={(e, id) => {
                contextMenuItemHandledRef.current = true
                const pos = { x: e.clientX, y: e.clientY }
                splatContextMenuState.openMenu({ splatId: id }, pos)
              }}
            />
          )
        })}

      {/* Text file iframe overlays — use visibility instead of unmount during zoom
         so the browser preserves iframe scroll handling */}
      {items
        .filter((item) => item.type === 'text-file' && !(item as TextFileItem).minimized)
        .map((item) => {
          if (item.type !== 'text-file') return null
          const transform = textFileItemTransforms.get(item.id)
          const x = transform?.x ?? item.x
          const y = transform?.y ?? item.y
          const width = transform?.width ?? item.width
          const height = transform?.height ?? item.height
          const isItemSelected = selectedIds.includes(item.id)
          const isDragging = !!transform
          const iframeInteractive = isItemSelected && !isAnyDragActive && !isDragging
          const fontMono = item.fontMono ?? false
          const fontSize = item.fontSize ?? 14
          const textContent = textFileContents.get(item.id) ?? ''
          const effectiveViewType =
            item.fileFormat === 'csv' && (item.viewType ?? 'table') === 'table' ? 'table' :
            item.fileFormat === 'md' && (item.viewType ?? 'markdown') === 'markdown' ? 'markdown' :
            'raw'

          let srcdoc: string
          if (effectiveViewType === 'markdown' && textContent) {
            const htmlContent = marked.parse(textContent, { async: false }) as string
            srcdoc = `<html><head><style>body{margin:8px 12px;font-family:${fontMono ? 'monospace' : 'system-ui,sans-serif'};font-size:${fontSize}px;color:#333;line-height:1.5;}h1,h2,h3,h4,h5,h6{margin:0.8em 0 0.4em;}h1{font-size:1.6em;border-bottom:1px solid #ddd;padding-bottom:4px;}h2{font-size:1.3em;border-bottom:1px solid #eee;padding-bottom:3px;}h3{font-size:1.1em;}p{margin:0.5em 0;}code{background:#f0f0f0;padding:1px 4px;border-radius:3px;font-family:monospace;font-size:0.9em;}pre{background:#f5f5f5;padding:8px;border-radius:4px;overflow-x:auto;}pre code{background:none;padding:0;}blockquote{margin:0.5em 0;padding:4px 12px;border-left:3px solid #ddd;color:#666;}ul,ol{margin:0.5em 0;padding-left:1.5em;}table{border-collapse:collapse;margin:0.5em 0;}th,td{border:1px solid #ddd;padding:4px 8px;}th{background:#f0f0f0;}a{color:#4a90d9;}img{max-width:100%;}</style></head><body>${htmlContent}</body></html>`
          } else if (effectiveViewType === 'table' && textContent) {
            const rows = parseCsv(textContent)
            const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
            const headerRow = rows[0] || []
            const bodyRows = rows.slice(1)
            const thead = `<thead><tr>${headerRow.map((c) => `<th>${escapeHtml(c)}</th>`).join('')}</tr></thead>`
            const tbody = `<tbody>${bodyRows.map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`).join('')}</tbody>`
            srcdoc = `<html><head><style>body{margin:0;font-family:${fontMono ? 'monospace' : 'system-ui,sans-serif'};font-size:${fontSize}px;color:#333;}table{border-collapse:collapse;width:100%;}th,td{border:1px solid #ddd;padding:4px 8px;text-align:left;white-space:nowrap;}th{background:#f0f0f0;font-weight:bold;position:sticky;top:0;}tr:hover{background:#f8f8f8;}</style></head><body><table>${thead}${tbody}</table></body></html>`
          } else {
            // Raw text view
            const escapedContent = textContent
              .replace(/&/g, '&amp;')
              .replace(/</g, '&lt;')
              .replace(/>/g, '&gt;')
              .replace(/"/g, '&quot;')
            srcdoc = `<html><head><style>body{margin:8px;font-family:${fontMono ? 'monospace' : 'system-ui,sans-serif'};font-size:${fontSize}px;white-space:pre-wrap;word-wrap:break-word;color:#333;}</style></head><body>${escapedContent || 'Loading...'}</body></html>`
          }
          return (
            <div
              key={`textfile-${item.id}-${fontMono}-${fontSize}-${effectiveViewType}`}
              style={{
                position: 'absolute',
                top: (y + TEXTFILE_HEADER_HEIGHT) * stageScale + stagePos.y,
                left: x * stageScale + stagePos.x,
                width: width * stageScale,
                height: height * stageScale,
                overflow: 'hidden',
                borderRadius: '0 0 4px 4px',
                zIndex: Z_IFRAME_OVERLAY,
                visibility: isViewportTransforming ? 'hidden' : 'visible',
              }}
            >
              <iframe
                ref={setupIframeCtrlWheel}
                srcDoc={srcdoc}
                data-textfile-id={item.id}
                style={{
                  width: width * stageScale,
                  height: height * stageScale,
                  border: 'none',
                  background: '#fff',
                }}
              />
              {/* Overlay to capture events when not selected — the iframe itself must never
                  have pointer-events:none or the browser breaks scroll handling on resize */}
              {!iframeInteractive && (
                <div
                  ref={(el) => {
                    if (!el) return
                    // Non-passive wheel listener so we can preventDefault and forward to canvas
                    el.addEventListener('wheel', (ev) => {
                      ev.preventDefault()
                      ev.stopPropagation()
                      const stage = document.querySelector('.konvajs-content')
                      if (stage) stage.dispatchEvent(new WheelEvent('wheel', ev))
                    }, { passive: false })
                    // Clear text selection inside the iframe when overlay appears (deselected)
                    const iframe = el.previousElementSibling as HTMLIFrameElement
                    try { iframe?.contentWindow?.getSelection()?.removeAllRanges() } catch (_) { /* cross-origin */ }
                  }}
                  onMouseDown={(e) => {
                    if (e.shiftKey) {
                      onSelectItems([...selectedIds, item.id])
                    } else {
                      onSelectItems([item.id])
                    }
                  }}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    height: '100%',
                  }}
                />
              )}
            </div>
          )
        })}

      {/* Embed video (YouTube) iframe overlays */}
      {items
        .filter((item) => item.type === 'embed-video')
        .map((item) => {
          if (item.type !== 'embed-video') return null
          const transform = embedVideoItemTransforms.get(item.id)
          const x = transform?.x ?? item.x
          const y = transform?.y ?? item.y
          const width = transform?.width ?? item.width
          const height = transform?.height ?? item.height
          const isSelected = selectedIds.includes(item.id)
          const embedParams = new URLSearchParams({ rel: '0' })
          if (item.startTime) embedParams.set('start', String(item.startTime))
          const embedSrc = `https://www.youtube.com/embed/${item.videoId}?${embedParams}`
          return (
            <div
              key={`embed-video-${item.id}`}
              style={{
                position: 'absolute',
                top: y * stageScale + stagePos.y,
                left: x * stageScale + stagePos.x,
                width: width * stageScale,
                height: height * stageScale,
                overflow: 'hidden',
                zIndex: Z_IFRAME_OVERLAY,
                visibility: isViewportTransforming ? 'hidden' : 'visible',
                pointerEvents: (!config.features.embedVideoOverlay && !isSelected) ? 'none' : undefined,
              }}
            >
              <iframe
                src={embedSrc}
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
                style={{
                  width: width * stageScale,
                  height: height * stageScale,
                  border: 'none',
                  background: '#000',
                }}
              />
              {/* Overlay: intercepts wheel for canvas zoom, forwards clicks to iframe.
                  Controlled by config.features.embedVideoOverlay */}
              {config.features.embedVideoOverlay && (
                <div
                  ref={(el) => {
                    if (!el || el.dataset.overlaySetup) return
                    el.dataset.overlaySetup = 'true'
                    el.addEventListener('wheel', (ev) => {
                      ev.preventDefault()
                      ev.stopPropagation()
                      const stage = document.querySelector('.konvajs-content')
                      if (stage) stage.dispatchEvent(new WheelEvent('wheel', ev))
                    }, { passive: false })
                  }}
                  onMouseDown={(e) => {
                    if (!isSelected) {
                      if (e.shiftKey) {
                        onSelectItems([...selectedIds, item.id])
                      } else {
                        onSelectItems([item.id])
                      }
                    } else {
                      // Hide overlay so the user's mouseup reaches the iframe
                      const overlay = e.currentTarget as HTMLElement
                      overlay.style.display = 'none'
                      setTimeout(() => { overlay.style.display = '' }, 2000)
                    }
                  }}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    height: isSelected ? `calc(100% - 75px)` : '100%',
                    pointerEvents: 'auto',
                    background: 'rgba(0, 0, 255, 0.15)',
                  }}
                />
              )}
              {/* Play triangle overlay when not selected */}
              {!isSelected && (
                <div
                  style={{
                    position: 'absolute',
                    top: '50%',
                    left: '50%',
                    transform: 'translate(-50%, -50%)',
                    pointerEvents: 'none',
                  }}
                >
                  <div
                    style={{
                      width: 0,
                      height: 0,
                      borderTop: `${height * stageScale * 0.1}px solid transparent`,
                      borderBottom: `${height * stageScale * 0.1}px solid transparent`,
                      borderLeft: `${height * stageScale * 0.15}px solid rgba(255, 255, 255, 0.3)`,
                    }}
                  />
                </div>
              )}
            </div>
          )
        })}

      {/* Coding Robot chat overlays (docked ones are in their dock panels) */}
      {items
        .filter((item): item is CodingRobotItem => item.type === 'coding-robot' && !item.dock)
        .map((item) => (
          <CodingRobotOverlay
            key={`coding-robot-${item.id}`}
            {...robotOverlayProps(item)}
            isSelected={selectedIds.includes(item.id)}
            transform={codingRobotItemTransforms.get(item.id)}
          />
        ))}

      {/* Where a dragged robot would dock */}
      {dockPreview && (
        <div
          style={{
            position: 'absolute',
            top: 0,
            bottom: STATUS_BAR_HEIGHT,
            [dockPreview.side]: 0,
            width: defaultDockWidth(),
            background: 'rgba(64, 160, 255, 0.3)',
            border: '3px solid #4da3ff',
            boxSizing: 'border-box',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            pointerEvents: 'none',
            zIndex: 1500,
          }}
        >
          {/* A window with a panel on this side */}
          <div
            style={{
              width: 72,
              height: 54,
              display: 'flex',
              flexDirection: dockPreview.side === 'left' ? 'row' : 'row-reverse',
              border: '3px solid #fff',
              borderRadius: 6,
              background: 'rgba(20, 40, 70, 0.55)',
              boxShadow: '0 2px 10px rgba(0, 0, 0, 0.35)',
              overflow: 'hidden',
            }}
          >
            <div style={{ width: '40%', background: '#4da3ff' }} />
          </div>
        </div>
      )}

      {/* GIF image overlays */}
      {items
        .filter((item) => item.type === 'image' && gifIds.has(item.id))
        .map((item) => {
          if (item.type !== 'image') return null
          if (croppingImageId === item.id || multiCropIds.includes(item.id)) return null
          const transform = gifItemTransforms.get(item.id)
          return (
            <GifOverlay
              key={`gif-${item.id}`}
              item={item}
              stageScale={stageScale}
              stagePos={stagePos}
              isSelected={selectedIds.includes(item.id)}
              transform={transform}
            />
          )
        })}

      {/* Video overlays */}
      {items
        .filter((item) => item.type === 'video')
        .map((item) => {
          if (item.type !== 'video') return null
          // Don't render normal overlay when cropping or retiming this video
          if (editingVideoId === item.id) return null
          const transform = videoItemTransforms.get(item.id)
          return (
            <VideoOverlay
              key={`video-${item.id}`}
              item={item}
              stageScale={stageScale}
              stagePos={stagePos}
              isSelected={selectedIds.includes(item.id)}
              isAnyDragActive={isAnyDragActive}
              onUpdateItem={onUpdateItem}
              transform={transform}
            />
          )
        })}

      {/* Image crop overlay */}
      {croppingImageId && pendingCropRect && (() => {
        const imageItem = items.find((i) => i.id === croppingImageId && i.type === 'image') as ImageItem | undefined
        if (!imageItem) return null
        const img = loadedImages.get(imageItem.src)
        if (!img) return null
        return (
          <ImageCropOverlay
            item={imageItem}
            image={img}
            cropRect={pendingCropRect}
            stageScale={stageScale}
            stagePos={stagePos}
            lockAspectRatio={lockAspectRatio}
            onCropChange={setPendingCropRect}
            onLockAspectRatioChange={setLockAspectRatio}
          />
        )
      })()}

      {/* MultiCrop overlays */}
      <MultiCropOverlay
        multiCrop={multiCrop}
        items={items}
        loadedImages={loadedImages}
        stageScale={stageScale}
        stagePos={stagePos}
      />

      {/* Create GIF preview + timing panel */}
      <CreateGifOverlay
        gif={gifCreate}
        items={items}
        stageScale={stageScale}
        stagePos={stagePos}
      />

      {/* Convert to GIF placeholder + settings panel */}
      <VideoToGifOverlay convert={videoToGif} stageScale={stageScale} stagePos={stagePos} />

      {/* Create Video preview + transitions panel */}
      <CreateVideoOverlay
        video={videoCreate}
        items={items}
        stageScale={stageScale}
        stagePos={stagePos}
      />

      {/* Set Resolution panel */}
      <SetResolutionOverlay
        resolution={resolution}
        items={items}
        stageScale={stageScale}
        stagePos={stagePos}
      />

      {/* Video crop overlay */}
      {croppingVideoId && videoPendingCropRect && (() => {
        const videoItem = items.find((i) => i.id === croppingVideoId && i.type === 'video') as VideoItem | undefined
        if (!videoItem) return null
        return (
          <VideoCropOverlay
            item={videoItem}
            cropRect={videoPendingCropRect}
            speed={videoPendingSpeed}
            removeAudio={videoPendingRemoveAudio}
            trim={videoPendingTrim}
            trimStart={videoPendingTrimStart}
            trimEnd={videoPendingTrimEnd}
            timer={videoPendingTimer}
            onAspectLockChange={(locked) => onUpdateItem(videoItem.id, { cropAspectLocked: locked || undefined })}
            stageScale={stageScale}
            stagePos={stagePos}
            onCropChange={setVideoPendingCropRect}
            onSpeedChange={setVideoPendingSpeed}
            onRemoveAudioChange={setVideoPendingRemoveAudio}
            onTrimChange={setVideoPendingTrim}
            onTrimStartChange={setVideoPendingTrimStart}
            onTrimEndChange={setVideoPendingTrimEnd}
            onTimerChange={setVideoPendingTimer}
          />
        )
      })()}

      {/* Adaptive Speed (retime) editor */}
      {retimingVideoId && (() => {
        const videoItem = items.find((i) => i.id === retimingVideoId && i.type === 'video') as VideoItem | undefined
        if (!videoItem) return null
        return (
          <VideoRetimeOverlay
            item={videoItem}
            points={retime.points}
            stageScale={stageScale}
            stagePos={stagePos}
            onPointsChange={retime.setPoints}
            onApply={retime.apply}
            onCancel={retime.cancel}
          />
        )
      })()}

      {/* Cut to Clips tool */}
      {cuttingVideoId && (() => {
        const videoItem = items.find((i) => i.id === cuttingVideoId && i.type === 'video') as VideoItem | undefined
        if (!videoItem) return null
        return (
          <VideoRetimeOverlay
            mode="cut"
            item={videoItem}
            points={videoCut.points}
            stageScale={stageScale}
            stagePos={stagePos}
            onPointsChange={videoCut.setPoints}
            onApply={videoCut.apply}
            onCancel={videoCut.cancel}
          />
        )
      })()}

      {/* Processing overlays for clips being cut */}
      {videoCut.jobs.map((job) => (
        <ProcessingOverlay
          key={`cut-${job.id}`}
          x={job.rect.x}
          y={job.rect.y}
          width={job.rect.width}
          height={job.rect.height}
          stageScale={stageScale}
          stagePos={stagePos}
          message={job.queued ? 'Waiting...' : job.progress === null ? 'Creating clip...' : `Creating clip... ${job.progress}%`}
          onCancel={() => videoCut.cancelJob(job.id)}
        />
      ))}

      {/* Processing overlays for videos being rendered by Create Video */}
      {videoCreate.jobs.map((job) => (
        <ProcessingOverlay
          key={`create-${job.id}`}
          x={job.rect.x}
          y={job.rect.y}
          width={job.rect.width}
          height={job.rect.height}
          stageScale={stageScale}
          stagePos={stagePos}
          message={job.progress === null ? 'Creating video...' : `Creating video... ${job.progress}%`}
          onCancel={() => videoCreate.cancelJob(job.id)}
        />
      ))}

      {/* Processing overlays for videos being re-encoded (Set Resolution) */}
      {videoJobs && Array.from(videoJobs, ([id, percent]) => {
        const videoItem = items.find((i) => i.id === id && i.type === 'video') as VideoItem | undefined
        if (!videoItem) return null
        return (
          <ProcessingOverlay
            key={`job-${id}`}
            x={videoItem.x}
            y={videoItem.y}
            width={videoItem.width * (videoItem.scaleX ?? 1)}
            height={videoItem.height * (videoItem.scaleY ?? 1)}
            stageScale={stageScale}
            stagePos={stagePos}
            message={percent === null ? 'Processing video...' : `Processing video... ${percent}%`}
            onCancel={onCancelVideoJob ? () => onCancelVideoJob(id) : undefined}
          />
        )
      })}

      {/* Processing overlay for a retime being rendered */}
      {retime.processingVideoId && (() => {
        const videoItem = items.find((i) => i.id === retime.processingVideoId && i.type === 'video') as VideoItem | undefined
        if (!videoItem) return null
        return (
          <ProcessingOverlay
            x={videoItem.x}
            y={videoItem.y}
            width={videoItem.width * (videoItem.scaleX ?? 1)}
            height={videoItem.height * (videoItem.scaleY ?? 1)}
            stageScale={stageScale}
            stagePos={stagePos}
            message={retime.processingProgress === null ? 'Processing video...' : `Processing video... ${retime.processingProgress}%`}
            onCancel={retime.cancelProcessing}
          />
        )
      })()}

      {/* Processing overlay for video crop */}
      {processingVideoId && (() => {
        const videoItem = items.find((i) => i.id === processingVideoId && i.type === 'video') as VideoItem | undefined
        if (!videoItem) return null
        const scaleX = videoItem.scaleX ?? 1
        const scaleY = videoItem.scaleY ?? 1
        return (
          <ProcessingOverlay
            x={videoItem.x}
            y={videoItem.y}
            width={videoItem.width * scaleX}
            height={videoItem.height * scaleY}
            stageScale={stageScale}
            stagePos={stagePos}
            message={videoProcessingProgress === null ? 'Processing video...' : `Processing video... ${videoProcessingProgress}%`}
            onCancel={cancelVideoProcessing}
          />
        )
      })()}

      {/* Processing overlay for GIF crop */}
      {processingImageId && gifIds.has(processingImageId) && (() => {
        const imageItem = items.find((i) => i.id === processingImageId && i.type === 'image') as ImageItem | undefined
        if (!imageItem) return null
        const scaleX = imageItem.scaleX ?? 1
        const scaleY = imageItem.scaleY ?? 1
        return (
          <ProcessingOverlay
            x={imageItem.x}
            y={imageItem.y}
            width={imageItem.width * scaleX}
            height={imageItem.height * scaleY}
            stageScale={stageScale}
            stagePos={stagePos}
            message="Processing GIF..."
          />
        )
      })()}

      {/* Text editing overlay */}
      {editingItem && (
        <TextEditingOverlay
          item={editingItem}
          textareaRef={textareaRef}
          stageScale={stageScale}
          stagePos={stagePos}
          onBlur={handleTextareaBlur}
          onKeyDown={handleTextareaKeyDown}
        />
      )}

      {/* Prompt editing overlays */}
      {editingPrompt && (
        <PromptEditingOverlay
          item={editingPrompt}
          theme={PROMPT_THEME}
          editing={promptEditing}
          stageScale={stageScale}
          stagePos={stagePos}
        />
      )}

      {editingImageGenPrompt && (
        <PromptEditingOverlay
          item={editingImageGenPrompt}
          theme={IMAGE_GEN_PROMPT_THEME}
          editing={imageGenPromptEditing}
          stageScale={stageScale}
          stagePos={stagePos}
        />
      )}

      {editingHtmlGenPrompt && (
        <PromptEditingOverlay
          item={editingHtmlGenPrompt}
          theme={HTML_GEN_PROMPT_THEME}
          editing={htmlGenPromptEditing}
          stageScale={stageScale}
          stagePos={stagePos}
        />
      )}

      {/* HTML label editing overlay */}
      {editingHtmlItem && (
        <HtmlLabelEditingOverlay
          item={editingHtmlItem}
          inputRef={htmlLabelInputRef}
          stageScale={stageScale}
          stagePos={stagePos}
          onBlur={handleHtmlLabelBlur}
          onKeyDown={handleHtmlLabelKeyDown}
        />
      )}

      {/* Video label editing overlay */}
      {editingVideoItem && (
        <VideoLabelEditingOverlay
          item={editingVideoItem}
          inputRef={videoLabelInputRef}
          stageScale={stageScale}
          stagePos={stagePos}
          onBlur={handleVideoLabelBlur}
          onKeyDown={handleVideoLabelKeyDown}
        />
      )}

      {/* Image label editing overlay */}
      {editingImageItem && (
        <ImageLabelEditingOverlay
          item={editingImageItem}
          inputRef={imageLabelInputRef}
          stageScale={stageScale}
          stagePos={stagePos}
          onBlur={handleImageLabelBlur}
          onKeyDown={handleImageLabelKeyDown}
        />
      )}

      {/* PDF label editing overlay */}
      {editingPdfItem && (
        <PdfLabelEditingOverlay
          item={editingPdfItem}
          inputRef={pdfLabelInputRef}
          stageScale={stageScale}
          stagePos={stagePos}
          onBlur={handlePdfLabelBlur}
          onKeyDown={handlePdfLabelKeyDown}
        />
      )}

      {/* Coding robot label editing overlay */}
      {editingRobotItem && (
        <CodingRobotLabelEditingOverlay
          item={editingRobotItem}
          inputRef={robotLabelInputRef}
          stageScale={stageScale}
          stagePos={stagePos}
          onBlur={handleRobotLabelBlur}
          onKeyDown={handleRobotLabelKeyDown}
        />
      )}

      {/* Text file label editing overlay */}
      {editingTextFileItem && (
        <TextFileLabelEditingOverlay
          item={editingTextFileItem}
          inputRef={textFileLabelInputRef}
          stageScale={stageScale}
          stagePos={stagePos}
          onBlur={handleTextFileLabelBlur}
          onKeyDown={handleTextFileLabelKeyDown}
        />
      )}

      {/* Context menu */}
      {contextMenuState.menuPosition && (
        <CanvasContextMenu
          position={contextMenuState.menuPosition}
          canvasPosition={contextMenuState.menuData ? { x: contextMenuState.menuData.canvasX, y: contextMenuState.menuData.canvasY } : undefined}
          onPaste={handleContextMenuPaste}
          onAddText={onAddText}
          onAddPrompt={onAddPrompt}
          onAddImageGenPrompt={onAddImageGenPrompt}
          onAddHtmlGenPrompt={onAddHtmlGenPrompt}
          onAddCodingRobot={onAddCodingRobot}
          onClose={contextMenuState.closeMenu}
        />
      )}

      {/* Model selector menu */}
      {modelMenu.menuData && modelMenu.menuPosition && (() => {
        const promptItem = items.find((i) => i.id === modelMenu.menuData && i.type === 'prompt') as PromptItem | undefined
        return (
          <ModelSelectorMenu
            position={modelMenu.menuPosition}
            models={llmCapabilities.textModels}
            labels={LLM_MODEL_LABELS}
            selectedModel={promptItem?.model}
            onSelect={(model) => {
              onUpdateItem(modelMenu.menuData!, { model })
              modelMenu.closeMenu()
            }}
          />
        )
      })()}

      {/* Image gen model selector menu */}
      {imageGenModelMenu.menuData && imageGenModelMenu.menuPosition && (() => {
        const promptItem = items.find((i) => i.id === imageGenModelMenu.menuData && i.type === 'image-gen-prompt') as ImageGenPromptItem | undefined
        return (
          <ModelSelectorMenu
            position={imageGenModelMenu.menuPosition}
            models={llmCapabilities.imageModels}
            labels={IMAGE_GEN_MODEL_LABELS}
            selectedModel={promptItem?.model}
            onSelect={(model) => {
              onUpdateItem(imageGenModelMenu.menuData!, { model })
              imageGenModelMenu.closeMenu()
            }}
          />
        )
      })()}

      {/* HTML gen model selector menu */}
      {htmlGenModelMenu.menuData && htmlGenModelMenu.menuPosition && (() => {
        const promptItem = items.find((i) => i.id === htmlGenModelMenu.menuData && i.type === 'html-gen-prompt') as HTMLGenPromptItem | undefined
        return (
          <ModelSelectorMenu
            position={htmlGenModelMenu.menuPosition}
            models={llmCapabilities.textModels}
            labels={LLM_MODEL_LABELS}
            selectedModel={promptItem?.model}
            onSelect={(model) => {
              onUpdateItem(htmlGenModelMenu.menuData!, { model })
              htmlGenModelMenu.closeMenu()
            }}
          />
        )
      })()}

      {/* Image context menu */}
      {imageContextMenuState.menuData && imageContextMenuState.menuPosition && (
        <ImageContextMenu
          position={imageContextMenuState.menuPosition}
          imageItem={items.find((i) => i.id === imageContextMenuState.menuData!.imageId && i.type === 'image') as ImageItem | undefined}
          sceneId={sceneId}
          loadedImages={loadedImages}
          isOffline={isOffline}
          onUpdateItem={onUpdateItem}
          onStartCrop={(id, initialCrop) => {
            setCroppingImageId(id)
            setPendingCropRect(initialCrop)
          }}
          onDuplicate={(imageItem) => onDuplicateItems?.([imageItem.id])}
          onConvertToVideo={handleConvertGifToVideo}
          onBakeCrop={onBakeCrop ? (id) => onBakeCrop([id]) : undefined}
          onRemoveCrop={(id) => handleRemoveCrops([id])}
          onSetResolution={onSetResolutions ? (id) => resolution.start([id]) : undefined}
          onClose={imageContextMenuState.closeMenu}
        />
      )}

      {/* Video context menu */}
      {videoContextMenuState.menuData && videoContextMenuState.menuPosition && (
        <VideoContextMenu
          position={videoContextMenuState.menuPosition}
          videoItem={items.find((i) => i.id === videoContextMenuState.menuData!.videoId && i.type === 'video') as import('../types').VideoItem | undefined}
          sceneId={sceneId}
          isOffline={isOffline}
          onUpdateItem={onUpdateItem}
          onCrop={(videoId) => {
            const videoItem = items.find((i) => i.id === videoId && i.type === 'video') as VideoItem | undefined
            if (videoItem) {
              const origW = videoItem.originalWidth ?? videoItem.width
              const origH = videoItem.originalHeight ?? videoItem.height
              // Start with full frame or existing crop
              const initialCrop = videoItem.cropRect ?? { x: 0, y: 0, width: origW, height: origH }
              const initialSpeed = videoItem.speedFactor ?? 1
              const initialRemoveAudio = videoItem.removeAudio ?? false
              const initialTrim = videoItem.trim ?? false
              const initialTrimStart = videoItem.trimStart ?? 0
              const initialTrimEnd = videoItem.trimEnd ?? 0
              startVideoCrop(videoId, initialCrop, initialSpeed, initialRemoveAudio, initialTrim, initialTrimStart, initialTrimEnd)
            }
          }}
          onRetime={retime.start}
          onCutToClips={videoCut.start}
          onDuplicate={(videoItem) => onDuplicateItems?.([videoItem.id])}
          onConvertToGif={(videoItem) => videoToGif.start(videoItem.id)}
          onBakeEdits={onBakeVideoEdits ? (id) => onBakeVideoEdits([id]) : undefined}
          onSetResolution={onSetResolutions ? (id) => resolution.start([id]) : undefined}
          onClose={videoContextMenuState.closeMenu}
        />
      )}

      {/* PDF context menu */}
      {pdfContextMenuState.menuData && pdfContextMenuState.menuPosition && (
        <PdfContextMenu
          position={pdfContextMenuState.menuPosition}
          pdfItem={items.find((i) => i.id === pdfContextMenuState.menuData!.pdfId && i.type === 'pdf') as import('../types').PdfItem | undefined}
          sceneId={sceneId}
          isOffline={isOffline}
          onClose={pdfContextMenuState.closeMenu}
        />
      )}

      {/* 3D Model context menu */}
      {model3DContextMenuState.menuData && model3DContextMenuState.menuPosition && (
        <Model3DContextMenu
          position={model3DContextMenuState.menuPosition}
          onResetView={() => {
            const id = model3DContextMenuState.menuData!.model3DId
            setModel3DResetKeys((prev) => {
              const next = new Map(prev)
              next.set(id, (prev.get(id) ?? 0) + 1)
              return next
            })
          }}
          onClose={model3DContextMenuState.closeMenu}
        />
      )}

      {/* Splat context menu */}
      {splatContextMenuState.menuData && splatContextMenuState.menuPosition && (
        <SplatContextMenu
          position={splatContextMenuState.menuPosition}
          onResetView={() => {
            const id = splatContextMenuState.menuData!.splatId
            setSplatResetKeys((prev) => {
              const next = new Map(prev)
              next.set(id, (prev.get(id) ?? 0) + 1)
              return next
            })
          }}
          onClose={splatContextMenuState.closeMenu}
        />
      )}

      {/* Text block context menu */}
      {textContextMenuState.menuData && textContextMenuState.menuPosition && (
        <TextContextMenu
          position={textContextMenuState.menuPosition}
          textItem={items.find((i) => i.id === textContextMenuState.menuData!.textId && i.type === 'text') as TextItem | undefined}
          onDuplicate={(textItem) => onDuplicateItems?.([textItem.id])}
          onClose={textContextMenuState.closeMenu}
        />
      )}

      {/* TextFile context menu */}
      {textFileContextMenuState.menuData && textFileContextMenuState.menuPosition && (
        <TextFileContextMenu
          position={textFileContextMenuState.menuPosition}
          textFileItem={items.find((i) => i.id === textFileContextMenuState.menuData!.textFileId && i.type === 'text-file') as import('../types').TextFileItem | undefined}
          sceneId={sceneId}
          isOffline={isOffline}
          onClose={textFileContextMenuState.closeMenu}
        />
      )}

      {/* Multi-select context menu */}
      {multiSelectContextMenuState.menuData && multiSelectContextMenuState.menuPosition && (
        <MultiSelectContextMenu
          position={multiSelectContextMenuState.menuPosition}
          items={items}
          selectedIds={selectedIds}
          sceneId={sceneId}
          onClose={multiSelectContextMenuState.closeMenu}
          onCombineTextItems={onCombineTextItems}
          onMultiCrop={(imageIds) => multiCrop.start(imageIds)}
          onBakeCrop={onBakeCrop}
          onRemoveCrop={handleRemoveCrops}
          onDuplicateImages={onDuplicateItems}
          onSetResolution={onSetResolutions ? resolution.start : undefined}
          onCreateGif={gifCreate.start}
          onCreateVideo={videoCreate.start}
          isOffline={isOffline}
        />
      )}

      {/* Export menu */}
      {exportMenu.menuData && exportMenu.menuPosition && (() => {
        const htmlItem = items.find((i) => i.id === exportMenu.menuData && i.type === 'html')
        if (!htmlItem || htmlItem.type !== 'html') return null
        // Build image name map and image id map from canvas items for export
        const imageNameMap = new Map<string, string>()
        const imageIdMap = new Map<string, string>()
        const cropSrcSet = new Set<string>()
        items.forEach((item) => {
          if (item.type === 'image') {
            if (item.name) {
              imageNameMap.set(item.src, item.name)
              if (item.cropSrc) imageNameMap.set(item.cropSrc, item.name)
            }
            imageIdMap.set(item.src, item.id)
            if (item.cropSrc) {
              imageIdMap.set(item.cropSrc, item.id)
              cropSrcSet.add(item.cropSrc)
            }
          }
        })
        return (
          <HtmlExportMenu
            position={exportMenu.menuPosition}
            html={htmlItem.html}
            label={htmlItem.label || 'export'}
            imageNameMap={imageNameMap}
            sceneId={sceneId}
            imageIdMap={imageIdMap}
            cropSrcSet={cropSrcSet}
            onClose={exportMenu.closeMenu}
          />
        )
      })()}

      {/* Tooltip for Run button */}
      {/* Quick prompt overlay */}
      {quickPrompt && (
        <QuickPromptOverlay
          mode={quickPrompt.mode}
          viewportRef={containerRef}
          contextSummaryLines={getPromptContextSummary(items, selectedIds, '')}
          onRun={(text) => {
            const isImage = quickPrompt.mode === 'image-gen-prompt'
            const pos = quickPrompt.canvasPos
            const phId = 'qp_' + Date.now()
            const ph = {
              id: phId, x: pos.x, y: pos.y,
              width: isImage ? 300 : 300, height: isImage ? 300 : 150,
              type: (isImage ? 'image' : 'text') as 'text' | 'image',
            }
            setQuickPromptPlaceholders(prev => [...prev, ph])
            const handler = isImage ? onQuickImageGenPrompt : onQuickPrompt
            handler?.(text, pos, false)?.finally(() => {
              setQuickPromptPlaceholders(prev => prev.filter(p => p.id !== phId))
            })
          }}
          onRunAndSave={(text) => {
            const isImage = quickPrompt.mode === 'image-gen-prompt'
            const pos = quickPrompt.canvasPos
            const promptWidth = 300
            const phId = 'qp_' + Date.now()
            const ph = {
              id: phId, x: pos.x + promptWidth + 20, y: pos.y,
              width: isImage ? 300 : 300, height: isImage ? 300 : 150,
              type: (isImage ? 'image' : 'text') as 'text' | 'image',
            }
            setQuickPromptPlaceholders(prev => [...prev, ph])
            const handler = isImage ? onQuickImageGenPrompt : onQuickPrompt
            handler?.(text, pos, true)?.finally(() => {
              setQuickPromptPlaceholders(prev => prev.filter(p => p.id !== phId))
            })
          }}
          onClose={() => setQuickPrompt(null)}
        />
      )}

      {tooltip && (
        <div
          style={{
            position: 'fixed',
            left: tooltip.x,
            top: tooltip.y - 10,
            transform: 'translateY(-100%)',
            backgroundColor: '#333',
            color: '#fff',
            padding: '6px 10px',
            borderRadius: 4,
            fontSize: 13,
            fontFamily: 'sans-serif',
            whiteSpace: 'pre-line',
            zIndex: 1000,
            pointerEvents: 'none',
            boxShadow: '0 2px 8px rgba(0,0,0,0.3)',
          }}
        >
          {tooltip.text}
        </div>
      )}
    </div>
    {rightDockedRobot && renderDock(rightDockedRobot)}
    </div>
  )
})

export default InfiniteCanvas
