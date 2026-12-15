import { TextItem } from '../../../types'
import { Z_MENU } from '../../../constants/canvas'

interface TextContextMenuProps {
  position: { x: number; y: number }
  textItem: TextItem | undefined
  onDuplicate: (textItem: TextItem) => void
  onClose: () => void
}

/** The right-click menu of a text block */
export default function TextContextMenu({ position, textItem, onDuplicate, onClose }: TextContextMenuProps) {
  const buttonStyle: React.CSSProperties = {
    display: 'block',
    width: '100%',
    padding: '5px 12px',
    border: 'none',
    background: 'none',
    textAlign: 'left',
    cursor: 'pointer',
    fontSize: 12,
    color: '#ddd',
  }

  const handleDuplicate = () => {
    if (textItem) onDuplicate(textItem)
    onClose()
  }

  const handleCopyText = async () => {
    if (textItem) {
      try {
        await navigator.clipboard.writeText(textItem.text)
      } catch (error) {
        console.error('Failed to copy text:', error)
        alert('Failed to copy the text to the clipboard.')
      }
    }
    onClose()
  }

  return (
    <div
      style={{
        position: 'fixed',
        top: position.y,
        left: position.x,
        background: '#3a3a3a',
        border: '1px solid #555',
        borderRadius: 4,
        boxShadow: '0 2px 8px rgba(0,0,0,0.3)',
        zIndex: Z_MENU,
        minWidth: 150,
      }}
      onClick={(e) => e.stopPropagation()}
    >
      {([['Duplicate', handleDuplicate], ['Copy Text', handleCopyText]] as const).map(([label, onClick]) => (
        <button
          key={label}
          onClick={onClick}
          style={buttonStyle}
          onMouseEnter={(e) => (e.currentTarget.style.background = '#4a4a4a')}
          onMouseLeave={(e) => (e.currentTarget.style.background = 'none')}
        >
          {label}
        </button>
      ))}
    </div>
  )
}
