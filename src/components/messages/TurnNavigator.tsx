import { create } from 'zustand'
import { openProjectModal } from '../modals/workspaceModalsState.js'
import { V2Icon } from '../base/v2Icons.js'
import styles from './MessageList.module.css'

export const useTurnIndicator = create(() => ({ sessionId: '', turn: 0, total: 0 }))

export const updateReadingTurn = (sessionId: string, turn: number, total: number) => {
  const p = useTurnIndicator.getState()
  if (p.sessionId !== sessionId || p.turn !== turn || p.total !== total) {
    useTurnIndicator.setState({ sessionId, turn, total })
  }
}

export const TurnNavigator = ({ sessionId, zh }: { sessionId: string; zh: boolean }) => {
  const p = useTurnIndicator()
  if (p.sessionId !== sessionId || p.total < 1) {
    return null
  }
  const label = zh
    ? `对话大纲，第 ${p.turn} / ${p.total} 轮`
    : `Conversation outline, turn ${p.turn} of ${p.total}`
  return (
    <button
      type="button"
      className={styles.turnCounter}
      title={label}
      aria-label={label}
      onClick={() => openProjectModal('outline')}
    >
      <span className={styles.counterIcon}>
        <V2Icon name="list" size={15} />
      </span>{' '}
      <span>
        {p.turn} / {p.total}
      </span>
    </button>
  )
}
