import { ReactNode, useEffect, useRef, useState } from 'react'
import { CodingRobotItem, RobotDock } from '../../../types'
import {
  CODING_ROBOT_THEME,
  COLOR_SELECTED,
  ROBOT_DOCK_HEADER_HEIGHT as DOCK_HEADER_HEIGHT,
  ROBOT_DOCK_BORDER_WIDTH,
    ROBOT_DOCK_SCALE,
  ROBOT_UNDOCK_DISTANCE,
} from '../../../constants/canvas'
import { browserIsOnServer, copyText } from '../../../utils/robotFolder'

interface CodingRobotDockProps {
  item: CodingRobotItem & { dock: RobotDock }
  /** Current width (live while resizing) */
  width: number
  /** Height down to the status bar */
  height: number
  /** The session's own folder, once it has one */
  sessionFolder?: string | null
  onResize: (width: number) => void
  onResizeEnd: (width: number) => void
  /** The undock button: back to where it was on the canvas */
  onUndock: () => void
  /** Dragged out onto the canvas: undock to the pointer */
  onUndockAt: (clientX: number, clientY: number) => void
  onRename: (label: string) => void
  onFolderClick: () => void
  onOpenFolder: (folder: string) => void
  /** Collapses the dock to a narrow bar, or expands it again */
  onToggleCollapse: () => void
  /** The robot's panel (CodingRobotOverlay with a dockFrame), below the header */
  children: ReactNode
}

const displayPath = (path: string) => (navigator.platform.startsWith('Win') ? path.replace(/\//g, '\\') : path)

// The collapse tab on the dock's edge, and how close the pointer must come for it to pop out
const TAB_WIDTH = 18
// Level with the header, and as tall
const TAB_HEIGHT = DOCK_HEADER_HEIGHT
const TAB_TOP = 0
const TAB_REVEAL_DISTANCE = 50

/**
 * A Coding Robot docked to a side of the canvas: a full-height panel with its own header (title,
 * folder, undock), the robot's panel below, and a resize handle on the inner edge. Dragging the
 * header out onto the canvas undocks it. A tab on the edge facing the canvas, which pops out near
 * the top corner, collapses it to a narrow bar (and stays, to expand it again).
 */
export default function CodingRobotDock({
  item,
  width,
  height,
  sessionFolder,
  onResize,
  onResizeEnd,
  onUndock,
  onUndockAt,
  onRename,
  onFolderClick,
  onOpenFolder,
  onToggleCollapse,
  children,
}: CodingRobotDockProps) {
  const theme = CODING_ROBOT_THEME
  const side = item.dock.side
  const [editingLabel, setEditingLabel] = useState(false)
  const [pathCopied, setPathCopied] = useState(false)
  const [handleHover, setHandleHover] = useState(false)
  const [resizing, setResizing] = useState(false)
  // The pointer is near the collapse tab (it's always shown when collapsed)
  const [nearTab, setNearTab] = useState(false)
  const tabRef = useRef<HTMLButtonElement>(null)
  const collapsed = !!item.dock.collapsed

  // Pop the tab out when the pointer comes within reach of it, from any direction
  useEffect(() => {
    if (collapsed) return
    const handleMove = (e: MouseEvent) => {
      const rect = tabRef.current?.getBoundingClientRect()
      if (!rect) return
      const dx = Math.max(rect.left - e.clientX, 0, e.clientX - rect.right)
      const dy = Math.max(rect.top - e.clientY, 0, e.clientY - rect.bottom)
      const near = Math.hypot(dx, dy) <= TAB_REVEAL_DISTANCE
      setNearTab((prev) => (prev === near ? prev : near))
    }
    document.addEventListener('mousemove', handleMove)
    return () => document.removeEventListener('mousemove', handleMove)
  }, [collapsed])
  const endGestureRef = useRef<(() => void) | null>(null)

  // Stop following a drag if the dock goes away mid-gesture
  useEffect(() => () => endGestureRef.current?.(), [])

  const folderPath = item.rootDirectory || sessionFolder || null
  const canOpen = browserIsOnServer()
  const s = ROBOT_DOCK_SCALE

  /** Follows the mouse until it's released */
  const followMouse = (onMove: (e: MouseEvent) => void, onEnd?: (e: MouseEvent) => void) => {
    const handleUp = (e: MouseEvent) => {
      endGesture()
      onEnd?.(e)
    }
    const endGesture = () => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', handleUp)
      endGestureRef.current = null
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', handleUp)
    endGestureRef.current = endGesture
    return endGesture
  }

  const handleHeaderMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0 || editingLabel) return
    e.preventDefault()
    const startX = e.clientX
    const startY = e.clientY
    const end = followMouse((ev) => {
      // Past a click's worth of movement it's a drag: the robot comes off the dock and follows the mouse
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) > ROBOT_UNDOCK_DISTANCE) {
        end()
        onUndockAt(ev.clientX, ev.clientY)
      }
    })
  }

  const handleResizeMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    const startX = e.clientX
    const startWidth = width
    let latest = width
    setResizing(true)
    followMouse(
      (ev) => {
        const delta = side === 'left' ? ev.clientX - startX : startX - ev.clientX
        latest = startWidth + delta
        onResize(latest)
      },
      () => {
        setResizing(false)
        onResizeEnd(latest)
      },
    )
  }

  const headerButtonStyle: React.CSSProperties = {
    width: 20 * s,
    height: 20 * s,
    padding: 0,
    border: `1px solid rgba(42, 42, 42, 0.5)`,
    borderRadius: 3 * s,
    background: 'rgba(0, 0, 0, 0.08)',
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  }
  const hoverDarken = {
    onMouseEnter: (e: React.MouseEvent<HTMLButtonElement>) => { e.currentTarget.style.background = 'rgba(0, 0, 0, 0.22)' },
    onMouseLeave: (e: React.MouseEvent<HTMLButtonElement>) => { e.currentTarget.style.background = 'rgba(0, 0, 0, 0.08)' },
  }

  // Points toward the screen edge to collapse, away from it to expand
  const chevronPointsLeft = (side === 'left') !== collapsed
  const collapseTab = (
    <button
      ref={tabRef}
      onClick={onToggleCollapse}
      onMouseDown={(e) => e.stopPropagation()}
      title={collapsed ? 'Expand' : 'Collapse'}
      style={{
        position: 'absolute',
        top: TAB_TOP,
        [side === 'left' ? 'right' : 'left']: -TAB_WIDTH - ROBOT_DOCK_BORDER_WIDTH,
        width: TAB_WIDTH,
        height: TAB_HEIGHT,
        boxSizing: 'border-box',
        padding: 0,
        display: 'flex',
        // Hidden (but measurable) until the pointer is near
        opacity: collapsed || nearTab ? 1 : 0,
        pointerEvents: collapsed || nearTab ? 'auto' : 'none',
        transition: 'opacity 0.12s',
        alignItems: 'center',
        justifyContent: 'center',
        background: theme.headerBg,
        border: `1px solid ${theme.border}`,
        [side === 'left' ? 'borderLeft' : 'borderRight']: 'none',
        borderRadius: side === 'left' ? '0 5px 5px 0' : '5px 0 0 5px',
        boxShadow: '0 1px 4px rgba(0, 0, 0, 0.25)',
        cursor: 'pointer',
        zIndex: 31,
      }}
      onMouseEnter={(e) => { e.currentTarget.style.background = '#9c9c9c' }}
      onMouseLeave={(e) => { e.currentTarget.style.background = theme.headerBg }}
    >
      <svg width={10} height={14} viewBox="0 0 10 14" aria-hidden="true" fill="none" stroke={theme.headerText} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
        <path d={chevronPointsLeft ? 'M7 2L2 7l5 5' : 'M3 2l5 5-5 5'} />
      </svg>
    </button>
  )

  // Collapsed: a narrow bar with the robot's name down it
  if (collapsed) {
    return (
      <div
        style={{
          position: 'relative',
          width,
          height: '100%',
          flexShrink: 0,
          background: theme.headerBg,
          [side === 'left' ? 'borderRight' : 'borderLeft']: `${ROBOT_DOCK_BORDER_WIDTH}px solid ${theme.border}`,
          boxSizing: 'border-box',
          zIndex: 20,
          fontFamily: 'system-ui, -apple-system, sans-serif',
        }}
      >
        <div
          onClick={onToggleCollapse}
          title="Expand"
          style={{
            position: 'absolute',
            inset: 0,
            paddingTop: TAB_TOP + TAB_HEIGHT + 12,
            display: 'flex',
            justifyContent: 'center',
            cursor: 'pointer',
            userSelect: 'none',
          }}
        >
          <span
            style={{
              writingMode: 'vertical-rl',
              fontWeight: 'bold',
              fontSize: 13 * s,
              color: theme.headerText,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              maxHeight: height - TAB_TOP - TAB_HEIGHT - 24,
            }}
          >
            {item.label || 'Coding Robot'}
          </span>
        </div>
        {collapseTab}
      </div>
    )
  }

  return (
    <div
      style={{
        position: 'relative',
        width,
        height: '100%',
        flexShrink: 0,
        background: theme.itemBg,
        // The edge facing the canvas
        // Blue while the resize handle on it is hovered or dragged
        [side === 'left' ? 'borderRight' : 'borderLeft']: `${ROBOT_DOCK_BORDER_WIDTH}px solid ${handleHover || resizing ? COLOR_SELECTED : theme.border}`,
        boxSizing: 'border-box',
        zIndex: 20,
        fontFamily: 'system-ui, -apple-system, sans-serif',
      }}
    >
      {/* Header: drag it to undock */}
      <div
        onMouseDown={handleHeaderMouseDown}
        title="Drag to undock"
        style={{
          height: DOCK_HEADER_HEIGHT,
          display: 'flex',
          alignItems: 'center',
          gap: 6 * s,
          padding: `0 ${4 * s}px 0 ${8 * s}px`,
          background: theme.headerBg,
          color: theme.headerText,
          borderBottom: `1px solid ${theme.border}`,
          boxSizing: 'border-box',
          cursor: 'grab',
          userSelect: 'none',
        }}
      >
        {editingLabel ? (
          <input
            autoFocus
            defaultValue={item.label || 'Coding Robot'}
            onFocus={(e) => e.target.select()}
            onMouseDown={(e) => e.stopPropagation()}
            onBlur={(e) => {
              onRename(e.target.value)
              setEditingLabel(false)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
              else if (e.key === 'Escape') setEditingLabel(false)
            }}
            style={{
              flex: '0 1 50%',
              minWidth: 0,
              height: 20 * s,
              fontSize: 14 * s,
              fontWeight: 'bold',
              fontFamily: 'sans-serif',
              padding: '0 2px',
              border: `2px solid ${COLOR_SELECTED}`,
              borderRadius: 2,
              outline: 'none',
              background: theme.inputBg,
              color: theme.inputText,
              boxSizing: 'border-box',
            }}
          />
        ) : (
          <span
            onDoubleClick={() => setEditingLabel(true)}
            style={{ fontWeight: 'bold', fontSize: 14 * s, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flexShrink: 1, minWidth: 0 }}
          >
            {item.label || 'Coding Robot'}
          </span>
        )}
        {/* Folder path: click opens it (browser on the server machine), Shift+click copies it */}
        <span
          onClick={(e) => {
            if (!folderPath) return
            if (e.shiftKey) {
              void copyText(displayPath(folderPath)).then((ok) => {
                if (!ok) return
                setPathCopied(true)
                setTimeout(() => setPathCopied(false), 1200)
              })
            } else if (canOpen) {
              onOpenFolder(folderPath)
            }
          }}
          title={folderPath
            ? `${displayPath(folderPath)}\n${canOpen ? 'Click to open in the file manager. ' : ''}Shift+click to copy the path.`
            : undefined}
          style={{
            flex: 1,
            minWidth: 0,
            textAlign: 'right',
            fontSize: 11 * s,
            opacity: 0.6,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            cursor: folderPath ? (canOpen ? 'pointer' : 'copy') : undefined,
          }}
          onMouseEnter={(e) => { if (folderPath) e.currentTarget.style.opacity = '1' }}
          onMouseLeave={(e) => { e.currentTarget.style.opacity = '0.6' }}
        >
          {pathCopied ? 'Copied' : item.rootDirectory ? displayPath(item.rootDirectory) : 'own folder'}
        </span>
        {/* The folder is set when the session starts, so there's nothing to choose once there is one */}
        {!item.agentSessionId && <button
          onMouseDown={(e) => e.stopPropagation()}
          onClick={onFolderClick}
          title="Choose the folder the agent works in"
          style={headerButtonStyle}
          {...hoverDarken}
        >
          <svg width={12 * s} height={12 * s} viewBox="2 2 20 20" aria-hidden="true">
            <path d="M10 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z" fill="#f2b33d" />
          </svg>
        </button>}
        <button
          onMouseDown={(e) => e.stopPropagation()}
          onClick={onUndock}
          title="Undock (back to where it was on the canvas)"
          style={headerButtonStyle}
          {...hoverDarken}
        >
          {/* A window popping out of the panel */}
          <svg width={12 * s} height={12 * s} viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke={theme.headerText} strokeWidth={1.6}>
            <path d="M9 2h5v5" />
            <path d="M14 2L8 8" />
            <path d="M12 9.5V13a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3.5" />
          </svg>
        </button>
      </div>

      {/* The robot's panel */}
      <div style={{ position: 'absolute', left: 0, right: 0, top: DOCK_HEADER_HEIGHT, height: height - DOCK_HEADER_HEIGHT }}>
        {children}
      </div>

      {/* Resize handle on the edge facing the canvas */}
      <div
        onMouseDown={handleResizeMouseDown}
        onMouseEnter={() => setHandleHover(true)}
        onMouseLeave={() => setHandleHover(false)}
        title="Drag to resize"
        style={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          [side === 'left' ? 'right' : 'left']: -4,
          width: 7,
          cursor: 'col-resize',
          zIndex: 30,
        }}
      />
      {collapseTab}
    </div>
  )
}
