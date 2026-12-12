import { useRef, useEffect, useLayoutEffect, useState, useCallback } from 'react'
import { CodingRobotItem, ChatMessage, ActivityMessage, CodingAgent, AgentPermissions, LLMModel } from '../../../types'
import { CodingRobotSessionView } from '../../../hooks/useCodingRobotManager'
import CodingRobotFolderPopup from './CodingRobotFolderPopup'
import ConfirmDialog from '../../ConfirmDialog'
import { browserIsOnServer, copyText } from '../../../utils/robotFolder'
import { openAgentSessionTerminal } from '../../../api/agentSessions'
import ChatMarkdown from './ChatMarkdown'
import {
  CODING_ROBOT_HEADER_HEIGHT,
  CODING_ROBOT_BORDER_WIDTH,
  ROBOT_DOCK_SCALE,
  CODING_ROBOT_INPUT_HEIGHT,
  CODING_ROBOT_SEND_BUTTON_WIDTH,
  CODING_ROBOT_THEME,
  CODING_ROBOT_ACTIVITY_PANEL_WIDTH,
  CODING_ROBOT_ACTIVITY_PANEL_GAP,
  Z_IFRAME_OVERLAY,
  BUTTON_HEIGHT,
  CODING_AGENT_LABELS,
  CODING_AGENT_MODELS,
  LLM_MODEL_LABELS,
} from '../../../constants/canvas'

const ACTIVITY_BORDER_COLORS: Record<ActivityMessage['type'], string> = {
  tool_use: '#3b82f6',
  tool_result: '#6b7280',
  assistant_text: '#22c55e',
  status: '#f59e0b',
  error: '#ef4444',
}

interface CodingRobotOverlayProps {
  item: CodingRobotItem
  stageScale: number
  stagePos: { x: number; y: number }
  isRunning: boolean
  isSelected: boolean
  isAnyDragActive: boolean
  transform?: { x: number; y: number; width: number; height: number }
  selectedTextContent: string
  contextSummaryLines?: string[]
  sessionView?: CodingRobotSessionView
  onSendMessage: (itemId: string, message: string, messageFromSelection: boolean) => void
  onStopMessage?: (itemId: string) => void
  onNewSession?: (itemId: string) => void
  /** The folder popup, when open for this robot */
  folderPrompt?: { notice: string | null; mode: 'edit' | 'message' } | null
  onOpenFolderPrompt?: (itemId: string) => void
  onCloseFolderPrompt?: () => void
  onUpdateItem: (id: string, changes: Partial<CodingRobotItem>) => void
  onSelectItems: (ids: string[]) => void
  selectedIds: string[]
  /** Docked as a side panel: the size of the area below the dock's header */
  dockFrame?: { width: number; height: number }
}

export default function CodingRobotOverlay({
  item,
  stageScale,
  stagePos,
  isRunning,
  isSelected,
  isAnyDragActive,
  transform,
  selectedTextContent,
  contextSummaryLines,
  sessionView,
  onSendMessage,
  onStopMessage,
  onNewSession,
  folderPrompt,
  onOpenFolderPrompt,
  onCloseFolderPrompt,
  onUpdateItem,
  onSelectItems,
  selectedIds,
  dockFrame,
}: CodingRobotOverlayProps) {
  const mainContainerRef = useRef<HTMLDivElement>(null)
  const inputAreaRef = useRef<HTMLDivElement>(null)
  const activityContainerRef = useRef<HTMLDivElement>(null)
  const chatScrollRef = useRef<HTMLDivElement>(null)
  const activityScrollRef = useRef<HTMLDivElement>(null)
  const chatEndRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const inputSlotRef = useRef<HTMLDivElement>(null)
  // The message box's slot in the input row, relative to the panel
  const [inputSlot, setInputSlot] = useState<{ left: number; top: number; width: number; height: number } | null>(null)
  const activityEndRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const prevScaleRef = useRef(stageScale)
  const chatAtBottomRef = useRef(true)
  const activityAtBottomRef = useRef(true)
  const [copyFeedback, setCopyFeedback] = useState(false)
  const [sessionIdHover, setSessionIdHover] = useState(false)
  const [sessionIdCopied, setSessionIdCopied] = useState(false)
  // A problem from a menu action, shown with the session's own notices
  const [localNotice, setLocalNotice] = useState<string | null>(null)
  const [inputFocused, setInputFocused] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  // Asking before New Session deletes the conversation
  const [confirmingNewSession, setConfirmingNewSession] = useState(false)
  const [inputText, setInputText] = useState(item.text)
  const [viewStepIndex, setViewStepIndex] = useState(0)
  const prevStepCountRef = useRef(0)
  const [liveWidthPx, setLiveWidthPx] = useState<number | null>(null) // transient during drag
  const resizeDragRef = useRef<{ startX: number; startWidth: number } | null>(null)

  const showActivity = item.showActivity ?? false
  const setShowActivity = (val: boolean | ((v: boolean) => boolean)) => {
    const newVal = typeof val === 'function' ? val(showActivity) : val
    onUpdateItem(item.id, { showActivity: newVal })
  }

  const theme = CODING_ROBOT_THEME
  const docked = !!dockFrame
  // Size of text and controls: the zoom on the canvas, fixed when docked
  const scale = docked ? ROBOT_DOCK_SCALE : stageScale
  const agent: CodingAgent = item.agent ?? 'claude-code'
  const agentLabel = CODING_AGENT_LABELS[agent]
  const session = sessionView?.session ?? null
  // Settings apply to a session when it starts
  const settingsLocked = !!item.agentSessionId || isRunning
  const activitySteps = sessionView?.activitySteps ?? []
  const chatMessages = [...item.chatHistory, ...(sessionView?.messages ?? [])]
  const notice = localNotice ?? sessionView?.notice ?? null
  // Selected items that go along with a message (same as Quick Prompt's context line), shown while
  // typing one
  const hasContext = !!contextSummaryLines?.length && contextSummaryLines[0] !== 'No context selected'
  const showContext = hasContext && inputFocused
  const x = transform?.x ?? item.x
  const y = transform?.y ?? item.y
  const width = transform?.width ?? item.width
  const height = transform?.height ?? item.height

  // Docked, the panel fills its dock (below the dock's header) at a fixed size; on the canvas it
  // follows the robot's position and the zoom
  const displayWidth = dockFrame ? dockFrame.width : width * stageScale
  const displayHeight = dockFrame ? dockFrame.height : height * stageScale
  const left = dockFrame ? 0 : x * stageScale + stagePos.x
  const top = dockFrame ? 0 : (y + CODING_ROBOT_HEADER_HEIGHT) * stageScale + stagePos.y
  // Clear of the inner half of the canvas border on the sides and bottom
  const borderInset = dockFrame ? 0 : (CODING_ROBOT_BORDER_WIDTH / 2) * stageScale

  const totalSteps = activitySteps.length
  const currentMessages = totalSteps > 0 ? activitySteps[viewStepIndex] || [] : []

  // When a new step is added, auto-navigate to it
  useEffect(() => {
    if (totalSteps > prevStepCountRef.current && totalSteps > 0) {
      setViewStepIndex(totalSteps - 1)
    }
    prevStepCountRef.current = totalSteps
  }, [totalSteps])

  // Sync local input when item.text is cleared externally (after send)
  useEffect(() => {
    if (item.text === '' && inputText !== '') {
      setInputText('')
    }
  }, [item.text]) // eslint-disable-line react-hooks/exhaustive-deps

  // Close menu on click outside
  useEffect(() => {
    if (!menuOpen) return
    const handleClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [menuOpen])

  // Auto-scroll to bottom when chat history changes
  useEffect(() => {
    const el = chatEndRef.current?.parentElement
    if (el) el.scrollTop = el.scrollHeight
  }, [chatMessages.length])

  // Auto-scroll activity panel when viewing latest step
  useEffect(() => {
    if (viewStepIndex === totalSteps - 1) {
      const el = activityEndRef.current?.parentElement
      if (el) el.scrollTop = el.scrollHeight
    }
  }, [currentMessages.length, viewStepIndex, totalSteps])

  // Maintain scroll position ratio when stageScale changes (zoom in/out).
  // Without this, scrollTop stays at its old pixel value while content rescales,
  // causing the view to drift away from where it was.
  useLayoutEffect(() => {
    if (docked) return
    if (prevScaleRef.current !== stageScale) {
      const ratio = stageScale / prevScaleRef.current
      const pairs: [HTMLDivElement | null, React.RefObject<boolean>][] = [
        [chatScrollRef.current, chatAtBottomRef],
        [activityScrollRef.current, activityAtBottomRef],
      ]
      for (const [el, atBottom] of pairs) {
        if (!el) continue
        if (atBottom.current) {
          el.scrollTop = el.scrollHeight
        } else {
          el.scrollTop = el.scrollTop * ratio
        }
      }
      prevScaleRef.current = stageScale
    }
  }, [stageScale, docked])

  // Keep the message box over its slot (which moves only with zoom, resizing and the panel layout)
  useLayoutEffect(() => {
    const slot = inputSlotRef.current
    if (!slot) return
    const next = { left: slot.offsetLeft, top: slot.offsetTop, width: slot.offsetWidth, height: slot.offsetHeight }
    setInputSlot((prev) => (prev && prev.left === next.left && prev.top === next.top && prev.width === next.width && prev.height === next.height ? prev : next))
  })

  // While typing, the message box grows downward to show the whole message, like the Prompt editor;
  // otherwise it fills its slot, scrolled to the end
  useLayoutEffect(() => {
    const el = textareaRef.current
    if (!el || !inputSlot) return
    if (inputFocused) {
      el.style.height = 'auto'
      // scrollHeight leaves out the 1px borders
      const height = Math.max(inputSlot.height, el.scrollHeight + 2)
      el.style.height = `${height}px`
      // Docked, the panel ends at the bottom of the screen, so it grows upward instead
      el.style.transform = docked ? `translateY(${inputSlot.height - height}px)` : ''
    } else {
      el.style.height = `${inputSlot.height}px`
      el.style.transform = ''
      el.scrollTop = el.scrollHeight
    }
  }, [inputFocused, inputText, inputSlot, scale, docked])

  // Forward wheel events to the Konva stage: always when not selected,
  // and on Ctrl+Wheel when selected (to zoom canvas instead of browser zoom).
  useEffect(() => {
    // A docked panel isn't on the canvas: it scrolls itself
    if (docked) return
    const handler = (e: WheelEvent) => {
      if (!isSelected || e.ctrlKey) {
        e.preventDefault()
        e.stopPropagation()
        const stageContainer = document.querySelector('.konvajs-content')
        if (stageContainer) {
          stageContainer.dispatchEvent(new WheelEvent('wheel', e))
        }
      }
    }
    const mainEl = mainContainerRef.current
    const activityEl = activityContainerRef.current
    const inputEl = textareaRef.current
    mainEl?.addEventListener('wheel', handler, { passive: false })
    activityEl?.addEventListener('wheel', handler, { passive: false })
    inputEl?.addEventListener('wheel', handler, { passive: false })
    return () => {
      mainEl?.removeEventListener('wheel', handler)
      activityEl?.removeEventListener('wheel', handler)
      inputEl?.removeEventListener('wheel', handler)
    }
  }, [isSelected, showActivity, docked])

  // Clear text selection when deselected
  useEffect(() => {
    if (!isSelected && !docked && mainContainerRef.current) {
      const sel = window.getSelection()
      if (sel && (mainContainerRef.current.contains(sel.anchorNode) ||
          activityContainerRef.current?.contains(sel.anchorNode))) {
        sel.removeAllRanges()
      }
    }
  }, [isSelected])

  const canSend = !isRunning && (!!inputText.trim() || !!selectedTextContent)

  const handleSend = () => {
    if (!canSend) return
    // Typed text, or else the selected text
    const typed = inputText.trim()
    const message = typed || selectedTextContent
    if (!message) return
    setLocalNotice(null)
    onSendMessage(item.id, message, !typed)
    setInputText('')
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSend()
    }
  }

  const handleTextChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setInputText(e.target.value)
  }

  const copyToClipboard = (text: string | null | undefined) => {
    if (!text) return
    void copyText(text).then((ok) => {
      if (!ok) return
      setCopyFeedback(true)
      setTimeout(() => setCopyFeedback(false), 1500)
    })
  }

  const copySessionId = () => {
    if (!session?.cliSessionId) return
    void copyText(session.cliSessionId).then((ok) => {
      if (!ok) return
      setSessionIdCopied(true)
      setTimeout(() => setSessionIdCopied(false), 1200)
    })
  }

  const handleResizeStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    const startX = e.clientX
    const currentCanvasWidth = item.activityPanelWidth ?? CODING_ROBOT_ACTIVITY_PANEL_WIDTH
    const startWidth = currentCanvasWidth * scale
    resizeDragRef.current = { startX, startWidth }

    const onMouseMove = (ev: MouseEvent) => {
      if (!resizeDragRef.current) return
      const delta = ev.clientX - resizeDragRef.current.startX
      const newWidthPx = Math.max(150 * scale, resizeDragRef.current.startWidth + delta)
      setLiveWidthPx(newWidthPx)
    }
    const onMouseUp = () => {
      if (resizeDragRef.current) {
        // Persist in canvas units
        setLiveWidthPx((current) => {
          if (current !== null) {
            const canvasWidth = Math.round(current / scale)
            onUpdateItem(item.id, { activityPanelWidth: canvasWidth })
          }
          return null
        })
      }
      resizeDragRef.current = null
      document.removeEventListener('mousemove', onMouseMove)
      document.removeEventListener('mouseup', onMouseUp)
    }
    document.addEventListener('mousemove', onMouseMove)
    document.addEventListener('mouseup', onMouseUp)
  }, [item.activityPanelWidth, item.id, scale, onUpdateItem])

  const statusBarHeight = 18 * scale
  const inputAreaHeight = CODING_ROBOT_INPUT_HEIGHT * scale
  const chatAreaHeight = displayHeight - borderInset - inputAreaHeight - statusBarHeight

  const activityPanelWidth = liveWidthPx ?? (item.activityPanelWidth ?? CODING_ROBOT_ACTIVITY_PANEL_WIDTH) * scale
  const activityPanelGap = CODING_ROBOT_ACTIVITY_PANEL_GAP * scale
  const activityPanelLeft = left + displayWidth + activityPanelGap

  const selectStyle: React.CSSProperties = {
    height: `${14 * scale}px`,
    fontSize: `${9 * scale}px`,
    padding: 0,
    border: '1px solid #bbb',
    borderRadius: `${3 * scale}px`,
    background: 'transparent',
    color: '#666',
    minWidth: 0,
    cursor: 'pointer',
  }
  const menuItemStyle = (disabled: boolean): React.CSSProperties => ({
    display: 'block',
    width: '100%',
    border: 'none',
    background: 'transparent',
    cursor: disabled ? 'default' : 'pointer',
    padding: `${4 * scale}px ${8 * scale}px`,
    fontSize: `${9 * scale}px`,
    color: disabled ? '#aaa' : '#333',
    textAlign: 'left',
    whiteSpace: 'nowrap',
  })

  const navBtnStyle: React.CSSProperties = {
    border: 'none',
    background: 'transparent',
    color: '#888',
    cursor: 'pointer',
    fontSize: `${10 * scale}px`,
    padding: `0 ${2 * scale}px`,
    lineHeight: 1,
  }
  const navBtnDisabledStyle: React.CSSProperties = {
    ...navBtnStyle,
    color: '#444',
    cursor: 'default',
  }

  // The activity log: beside the robot on the canvas, in place of the chat when docked
  const activityBody = (
    <>
      {/* Panel header with step navigation */}
      <div style={{
        padding: `${4 * scale}px ${8 * scale}px`,
        background: '#2d2d2d',
        borderBottom: '1px solid #333',
        fontSize: `${10 * scale}px`,
        color: '#aaa',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexShrink: 0,
      }}>
        {totalSteps > 0 ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: `${3 * scale}px` }}>
            <button
              onClick={() => setViewStepIndex((i) => Math.max(0, i - 1))}
              disabled={viewStepIndex <= 0}
              style={viewStepIndex <= 0 ? navBtnDisabledStyle : navBtnStyle}
              title="Previous step"
            >
              &lt;
            </button>
            <span>{viewStepIndex + 1}/{totalSteps}</span>
            <button
              onClick={() => setViewStepIndex((i) => Math.min(totalSteps - 1, i + 1))}
              disabled={viewStepIndex >= totalSteps - 1}
              style={viewStepIndex >= totalSteps - 1 ? navBtnDisabledStyle : navBtnStyle}
              title="Next step"
            >
              &gt;
            </button>
          </div>
        ) : (
          <span>Activity</span>
        )}
        <button
          onClick={() => setShowActivity(false)}
          style={{
            border: 'none',
            background: 'transparent',
            color: '#666',
            cursor: 'pointer',
            fontSize: `${10 * scale}px`,
            padding: 0,
          }}
        >
          X
        </button>
      </div>

      {/* Activity messages */}
      <div
        ref={activityScrollRef}
        onScroll={(e) => {
          const el = e.currentTarget
          activityAtBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 2
        }}
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: `${4 * scale}px`,
        }}
      >
        {currentMessages.length === 0 && (
          <div style={{
            color: '#555',
            fontStyle: 'italic',
            textAlign: 'center',
            marginTop: `${20 * scale}px`,
            fontSize: `${9 * scale}px`,
          }}>
            {isRunning ? 'Waiting for activity...' : 'No activity yet'}
          </div>
        )}
        {currentMessages.map((msg) => (
          <div
            key={msg.id}
            style={{
              borderLeft: `${3 * scale}px solid ${ACTIVITY_BORDER_COLORS[msg.type]}`,
              padding: `${3 * scale}px ${6 * scale}px`,
              marginBottom: `${3 * scale}px`,
              fontSize: `${9 * scale}px`,
              color: '#ccc',
              wordBreak: 'break-word',
              whiteSpace: 'pre-wrap',
              lineHeight: 1.3,
            }}
          >
            {msg.content}
          </div>
        ))}
        <div ref={activityEndRef} />
      </div>
    </>
  )

  return (
    <>
      <div
        ref={mainContainerRef}
        onMouseDown={(e) => {
          // A docked panel never changes the canvas selection: it's the context for its messages
          if (e.button !== 0 || isSelected || docked) return
          e.stopPropagation()
          // The input row leaves the selection alone: selected items are the message's context
          if (inputAreaRef.current?.contains(e.target as Node)) return
          // Elsewhere, select like a click on the header: replace, or add with Shift/Ctrl
          const add = e.shiftKey || e.ctrlKey || e.metaKey
          onSelectItems(add ? [...selectedIds, item.id] : [item.id])
        }}
        style={{
          position: 'absolute',
          left: left + borderInset,
          top,
          width: displayWidth - 2 * borderInset,
          height: displayHeight - borderInset,
          overflow: 'hidden',
          borderRadius: docked ? 0 : '0 0 4px 4px',
          zIndex: Z_IFRAME_OVERLAY,
          pointerEvents: isAnyDragActive && !docked ? 'none' : 'auto',
          display: 'flex',
          flexDirection: 'column',
          fontFamily: 'system-ui, -apple-system, sans-serif',
        }}
      >
        {/* Session ID status bar */}
        {(
          <div
            style={{
              height: statusBarHeight,
              display: 'flex',
              alignItems: 'center',
              padding: `0 ${4 * scale}px`,
              background: '#e8e8e8',
              borderBottom: `1px solid ${theme.border}`,
              fontSize: `${9 * scale}px`,
              color: '#999',
              gap: `${3 * scale}px`,
              flexShrink: 0,
            }}
          >
            {settingsLocked ? (
              <span
                title={session ? `Folder: ${session.cwd}${session.cliSessionId ? `\nSession: ${session.cliSessionId}` : ''}` : undefined}
                style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}
              >
                {agentLabel} · {item.agentModel ? LLM_MODEL_LABELS[item.agentModel] : 'default model'} · {(item.permissions ?? 'safe') === 'full' ? 'full access' : 'safe'}
                {session?.cliSessionId && (
                  <>
                    {' · '}
                    <span
                      onClick={copySessionId}
                      onMouseEnter={() => setSessionIdHover(true)}
                      onMouseLeave={() => setSessionIdHover(false)}
                      title={`${session.cliSessionId}\nClick to copy the ${agentLabel} session id (to resume the session in the CLI)`}
                      style={{ cursor: 'pointer', color: sessionIdHover ? '#444' : undefined }}
                    >
                      {sessionIdCopied ? 'Copied' : session.cliSessionId}
                    </span>
                  </>
                )}
              </span>
            ) : (
              <div style={{ display: 'flex', alignItems: 'center', gap: `${3 * scale}px`, flex: 1, minWidth: 0 }}>
                <select
                  value={agent}
                  onChange={(e) => onUpdateItem(item.id, { agent: e.target.value as CodingAgent, agentModel: null })}
                  title="Which agent CLI runs the session"
                  style={selectStyle}
                >
                  {(Object.keys(CODING_AGENT_LABELS) as CodingAgent[]).map((a) => (
                    <option key={a} value={a}>{CODING_AGENT_LABELS[a]}</option>
                  ))}
                </select>
                <select
                  value={item.agentModel ?? ''}
                  onChange={(e) => onUpdateItem(item.id, { agentModel: (e.target.value || null) as LLMModel | null })}
                  title="Model (default: the CLI's configured model)"
                  style={selectStyle}
                >
                  <option value="">Default model</option>
                  {CODING_AGENT_MODELS[agent].map((m) => (
                    <option key={m} value={m}>{LLM_MODEL_LABELS[m]}</option>
                  ))}
                </select>
                <select
                  value={item.permissions ?? 'safe'}
                  onChange={(e) => onUpdateItem(item.id, { permissions: e.target.value as AgentPermissions })}
                  title={'Safe: Claude Code approves routine actions and blocks risky ones; Codex edits only inside its folder, with sandboxed commands.\nFull access: no checks or sandbox.'}
                  style={selectStyle}
                >
                  <option value="safe">Safe</option>
                  <option value="full">Full access</option>
                </select>
              </div>
            )}
            <div ref={menuRef} style={{ position: 'relative', flexShrink: 0, marginRight: `${4 * scale}px` }}>
              <button
                onClick={() => setMenuOpen((v) => !v)}
                style={{
                  border: `1px solid #bbb`,
                  borderRadius: `${3 * scale}px`,
                  background: 'transparent',
                  cursor: 'pointer',
                  height: `${14 * scale}px`,
                  padding: `0 ${3 * scale}px`,
                  fontSize: `${9 * scale}px`,
                  color: menuOpen ? '#3b82f6' : '#999',
                  letterSpacing: `${1 * scale}px`,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {copyFeedback ? 'Copied' : '...'}
              </button>
              {menuOpen && (
                <div style={{
                  position: 'absolute',
                  top: '100%',
                  right: 0,
                  background: '#fff',
                  border: '1px solid #ccc',
                  borderRadius: `${3 * scale}px`,
                  boxShadow: '0 2px 8px rgba(0,0,0,0.15)',
                  zIndex: 10,
                  minWidth: `${80 * scale}px`,
                  overflow: 'hidden',
                }}>
                  <button
                    onClick={() => { copyToClipboard(session?.cliSessionId); setMenuOpen(false) }}
                    disabled={!session?.cliSessionId}
                    title={`The ${agentLabel} session id, to resume it in the CLI`}
                    style={menuItemStyle(!session?.cliSessionId)}
                    onMouseEnter={(e) => { if (session?.cliSessionId) (e.currentTarget).style.background = '#f0f0f0' }}
                    onMouseLeave={(e) => { (e.currentTarget).style.background = 'transparent' }}
                  >
                    Copy Session ID
                  </button>
                  <button
                    onClick={() => { copyToClipboard(session?.cwd); setMenuOpen(false) }}
                    disabled={!session}
                    title={session?.cwd}
                    style={menuItemStyle(!session)}
                    onMouseEnter={(e) => { if (session) (e.currentTarget).style.background = '#f0f0f0' }}
                    onMouseLeave={(e) => { (e.currentTarget).style.background = 'transparent' }}
                  >
                    Copy Folder Path
                  </button>
                  {browserIsOnServer() && (() => {
                    const disabled = !session?.cliSessionId || isRunning
                    return (
                      <button
                        onClick={() => {
                          setMenuOpen(false)
                          if (!session) return
                          setLocalNotice(null)
                          openAgentSessionTerminal(session.id).catch((error) => {
                            setLocalNotice(`Could not open the session in a terminal: ${error instanceof Error ? error.message : 'unknown error'}`)
                          })
                        }}
                        disabled={disabled}
                        title={isRunning
                          ? 'Wait for the running turn to finish first'
                          : `Continue this conversation in ${agentLabel} in a terminal window on this computer`}
                        style={menuItemStyle(disabled)}
                        onMouseEnter={(e) => { if (!disabled) (e.currentTarget).style.background = '#f0f0f0' }}
                        onMouseLeave={(e) => { (e.currentTarget).style.background = 'transparent' }}
                      >
                        Open Session Locally
                      </button>
                    )
                  })()}
                  {!item.agentSessionId && (
                    <>
                      <button
                        onClick={() => { setMenuOpen(false); onOpenFolderPrompt?.(item.id) }}
                        title="Type the path of the folder the agent works in"
                        style={menuItemStyle(false)}
                        onMouseEnter={(e) => { (e.currentTarget).style.background = '#f0f0f0' }}
                        onMouseLeave={(e) => { (e.currentTarget).style.background = 'transparent' }}
                      >
                        Type Folder Path...
                      </button>
                      <button
                        onClick={() => { onUpdateItem(item.id, { rootDirectory: '' }); setMenuOpen(false) }}
                        disabled={!item.rootDirectory}
                        title="Give the session a new folder of its own"
                        style={menuItemStyle(!item.rootDirectory)}
                        onMouseEnter={(e) => { if (item.rootDirectory) (e.currentTarget).style.background = '#f0f0f0' }}
                        onMouseLeave={(e) => { (e.currentTarget).style.background = 'transparent' }}
                      >
                        Use Own Folder
                      </button>
                    </>
                  )}
                  <button
                    onClick={() => {
                      setMenuOpen(false)
                      setConfirmingNewSession(true)
                    }}
                    disabled={isRunning}
                    style={{ ...menuItemStyle(isRunning), color: isRunning ? '#aaa' : '#c00' }}
                    onMouseEnter={(e) => { if (!isRunning) (e.currentTarget).style.background = '#f0f0f0' }}
                    onMouseLeave={(e) => { (e.currentTarget).style.background = 'transparent' }}
                  >
                    New Session
                  </button>
                </div>
              )}
            </div>
            <button
              onClick={() => setShowActivity((v) => !v)}
              title={showActivity ? 'Hide activity' : 'Show activity'}
              style={{
                border: `1px solid ${showActivity ? '#3b82f6' : '#bbb'}`,
                borderRadius: `${3 * scale}px`,
                background: 'transparent',
                cursor: 'pointer',
                height: `${14 * scale}px`,
                padding: `0 ${3 * scale}px`,
                fontSize: `${9 * scale}px`,
                color: showActivity ? '#3b82f6' : '#999',
                flexShrink: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              Activity
            </button>
          </div>
        )}

        {/* Chat history area */}
        <div
          ref={chatScrollRef}
          onScroll={(e) => {
            const el = e.currentTarget
            chatAtBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 2
          }}
          style={{
            flex: 1,
            height: chatAreaHeight,
            // Docked, the activity log takes the chat's place
            display: docked && showActivity ? 'none' : undefined,
            overflowY: 'auto',
            padding: `${4 * scale}px`,
            fontSize: `${12 * scale}px`,
            background: theme.itemBg,
          }}
        >
          {chatMessages.length === 0 && !notice && (
            <div style={{
              color: '#999',
              fontStyle: 'italic',
              textAlign: 'center',
              marginTop: `${20 * scale}px`,
              fontSize: `${11 * scale}px`,
            }}>
              Send a message to start a {agentLabel} session
            </div>
          )}
          {chatMessages.map((msg: ChatMessage, i: number) => (
            <div
              key={i}
              style={{
                marginBottom: `${4 * scale}px`,
                display: 'flex',
                justifyContent: msg.role === 'user' ? 'flex-end' : 'flex-start',
              }}
            >
              <div
                style={{
                  maxWidth: '85%',
                  padding: `${4 * scale}px ${8 * scale}px`,
                  borderRadius: `${6 * scale}px`,
                  background: msg.role === 'user' ? '#6a6a6a' : '#e0e0e0',
                  color: msg.role === 'user' ? '#fff' : '#333',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  lineHeight: 1.4,
                }}
              >
                {msg.role === 'assistant' ? <ChatMarkdown text={msg.content} /> : msg.content}
              </div>
            </div>
          ))}
          {isRunning && (
            <div style={{
              display: 'flex',
              justifyContent: 'flex-start',
              marginBottom: `${4 * scale}px`,
            }}>
              <div style={{
                padding: `${4 * scale}px ${8 * scale}px`,
                borderRadius: `${6 * scale}px`,
                background: '#e0e0e0',
                color: '#999',
                fontStyle: 'italic',
              }}>
                Thinking...
              </div>
            </div>
          )}
          {notice && (
            <div style={{
              margin: `${4 * scale}px 0`,
              padding: `${4 * scale}px ${8 * scale}px`,
              borderRadius: `${4 * scale}px`,
              background: '#fdecec',
              color: '#a11',
              fontSize: `${11 * scale}px`,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
            }}>
              {notice}
            </div>
          )}
          <div ref={chatEndRef} />
        </div>
        {docked && showActivity && (
          <div
            ref={activityContainerRef}
            style={{
              flex: 1,
              minHeight: 0,
              background: '#1e1e1e',
              display: 'flex',
              flexDirection: 'column',
              fontFamily: '"Cascadia Code", "Fira Code", "Consolas", monospace',
              overflow: 'hidden',
            }}
          >
            {activityBody}
          </div>
        )}

        {/* Input area: the context line and the message row (clicks here leave the selection alone) */}
        <div ref={inputAreaRef} style={{ flexShrink: 0 }}>
          {showContext && (
            <div
              style={{
                padding: `${2 * scale}px ${6 * scale}px`,
                fontSize: `${10 * scale}px`,
                color: theme.headerText,
                background: theme.headerBg,
                opacity: 0.8,
                borderTop: `1px solid ${theme.border}`,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              Context: {contextSummaryLines!.join(', ')}
            </div>
          )}
          <div
            style={{
              height: inputAreaHeight,
              display: 'flex',
              alignItems: 'stretch',
              gap: `${2 * scale}px`,
              padding: `${3 * scale}px`,
              background: theme.headerBg,
              borderTop: `1px solid ${theme.border}`,
            }}
          >
            {/* Where the message box sits; the box itself is drawn over the panel so it can grow past it */}
            <div ref={inputSlotRef} style={{ flex: 1 }} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: `${2 * scale}px` }}>
              <button
                onClick={handleSend}
                disabled={!canSend}
                title={contextSummaryLines?.join('\n')}
                style={{
                  width: CODING_ROBOT_SEND_BUTTON_WIDTH * scale,
                  height: BUTTON_HEIGHT * scale,
                  border: '1px solid #444',
                  borderRadius: `${4 * scale}px`,
                  background: canSend ? theme.runButton : '#787878',
                  color: '#fff',
                  fontSize: `${12 * scale}px`,
                  fontWeight: 'bold',
                  cursor: canSend ? 'pointer' : 'default',
                }}
              >
                Send
              </button>
              <button
                onClick={() => onStopMessage?.(item.id)}
                disabled={!isRunning}
                style={{
                  width: CODING_ROBOT_SEND_BUTTON_WIDTH * scale,
                  height: BUTTON_HEIGHT * scale,
                  border: '1px solid #444',
                  borderRadius: `${4 * scale}px`,
                  background: isRunning ? '#dc2626' : '#787878',
                  color: '#fff',
                  fontSize: `${12 * scale}px`,
                  fontWeight: 'bold',
                  cursor: isRunning ? 'pointer' : 'default',
                }}
              >
                Stop
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Message box, over its slot in the input row */}
      <textarea
        ref={textareaRef}
        value={inputText}
        onChange={handleTextChange}
        onKeyDown={handleKeyDown}
        onFocus={() => setInputFocused(true)}
        onBlur={() => setInputFocused(false)}
        // Like the rest of the input row, leaves the selection alone (it's the message's context)
        onMouseDown={(e) => { if (e.button === 0) e.stopPropagation() }}
        placeholder="Type a message..."
        style={{
          position: 'absolute',
          left: left + borderInset + (inputSlot?.left ?? 0),
          top: top + (inputSlot?.top ?? 0),
          width: inputSlot?.width ?? 0,
          visibility: inputSlot ? 'visible' : 'hidden',
          boxSizing: 'border-box',
          resize: 'none',
          // No scrollbar: clicking in grows the box to show everything
          overflowY: 'hidden',
          border: `1px solid ${theme.border}`,
          borderRadius: `${4 * scale}px`,
          padding: `${4 * scale}px ${6 * scale}px`,
          fontSize: `${12 * scale}px`,
          fontFamily: 'system-ui, -apple-system, sans-serif',
          background: '#fff',
          color: '#333',
          outline: 'none',
          // Over the robot's other parts while it's grown
          zIndex: inputFocused ? Z_IFRAME_OVERLAY + 1 : Z_IFRAME_OVERLAY,
          pointerEvents: isAnyDragActive && !docked ? 'none' : 'auto',
          boxShadow: inputFocused ? '0 2px 8px rgba(0, 0, 0, 0.2)' : undefined,
        }}
      />

      {folderPrompt && (
        <CodingRobotFolderPopup
          current={item.rootDirectory ?? ''}
          anchor={{ left, top, width: displayWidth }}
          notice={folderPrompt.notice}
          mode={folderPrompt.mode}
          onApply={(folder) => onUpdateItem(item.id, { rootDirectory: folder })}
          onClose={() => onCloseFolderPrompt?.()}
        />
      )}

      {confirmingNewSession && (
        <ConfirmDialog
          title="Start a new session?"
          message="This conversation will be deleted from the server."
          confirmLabel="New Session"
          destructive
          onConfirm={() => {
            setConfirmingNewSession(false)
            onNewSession?.(item.id)
          }}
          onCancel={() => setConfirmingNewSession(false)}
        />
      )}

      {/* Activity panel */}
      {showActivity && !docked && (
        <div
          ref={activityContainerRef}
          style={{
            position: 'absolute',
            left: activityPanelLeft,
            top,
            width: activityPanelWidth,
            height: displayHeight,
            background: '#1e1e1e',
            border: '1px solid #333',
            borderRadius: `${4 * scale}px`,
            zIndex: Z_IFRAME_OVERLAY,
            pointerEvents: isAnyDragActive && !docked ? 'none' : 'auto',
            display: 'flex',
            flexDirection: 'column',
            fontFamily: '"Cascadia Code", "Fira Code", "Consolas", monospace',
            overflow: 'hidden',
          }}
        >
          {activityBody}

          {/* Resize handle */}
          <div
            onMouseDown={handleResizeStart}
            style={{
              position: 'absolute',
              right: 0,
              top: 0,
              width: `${4 * scale}px`,
              height: '100%',
              cursor: 'col-resize',
              background: 'transparent',
            }}
            onMouseEnter={(e) => { (e.currentTarget as HTMLDivElement).style.background = '#555' }}
            onMouseLeave={(e) => { if (!resizeDragRef.current) (e.currentTarget as HTMLDivElement).style.background = 'transparent' }}
          />
        </div>
      )}
    </>
  )
}
