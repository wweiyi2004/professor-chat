import type { Session } from '../../services/chat/types.js'
import { ChatInput } from '../chatInput/ChatInput.js'
import { MessageList } from '../messages/MessageList.js'
import { Welcome } from './Welcome.js'
import styles from './SessionView.module.css'

/** 欢迎工作台和会话共用底部输入区，正文单独滚动。 */
export const SessionView = ({
  session,
  streaming,
}: {
  session: Session | null
  streaming: boolean
}) => (
  <div className={styles.view}>
    {session ? <MessageList session={session} streaming={streaming} /> : <Welcome />}
    <ChatInput sessionId={session?.id ?? null} />
  </div>
)
