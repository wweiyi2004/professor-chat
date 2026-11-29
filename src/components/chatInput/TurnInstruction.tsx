import { useState } from 'react'
import { setDraftInstruction, useDrafts } from '../../services/chat/drafts.js'
import { setSessionInstruction, useChatStore } from '../../services/chat/store.js'
import { useProjectWorkspace } from '../../services/project/workspace.js'
import { selectedSkillFor, useWorkbench } from '../../services/workbench.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { V2Icon } from '../base/v2Icons.js'
import styles from './ChatInput.module.css'

export function TurnInstruction({ sessionId, draftKey, zh, compact }: { sessionId: string | null; draftKey: string | null; zh: boolean; compact: boolean }) {
  const [open, setOpen] = useState(false)
  const draft = useDrafts(state => state.drafts.get(draftKey))
  const sessionRule = useChatStore(state => sessionId ? state.sessionCache[sessionId]?.systemInstruction : undefined)
  const projectRule = useProjectWorkspace(state => state.projects.find(p => p.id === state.activeProjectId)?.defaultInstruction)
  const localRule = sessionId ? sessionRule : draft?.sessionInstruction ?? projectRule
  const workbench = useWorkbench(state => state.data)
  const skill = selectedSkillFor(draft?.text ?? '', workbench)
  const [edit, setEdit] = useState('')
  const [omit, setOmit] = useState(false)
  const label = zh ? '本轮指令' : 'Turn instructions'
  const summary = draft?.omitInstructions ? (zh ? '已停用' : 'Off') : skill?.name ?? draft?.presetName
  return <>
    <button type="button" className={compact ? styles.desktopTool : styles.mobileOption} aria-label={label}
      title={summary ? label + ' · ' + summary : label}
      onClick={() => { setEdit(localRule ?? ''); setOmit(Boolean(draft?.omitInstructions)); setOpen(true) }}>
      <V2Icon name="settings" size={16} /> {compact ? null : label}{!compact && summary && <span>{summary}</span>}
    </button>
    {open && <Modal title={label} closable onClose={() => setOpen(false)}
      footer={<><Button variant="outlined" onClick={() => setOpen(false)}>{zh ? '取消' : 'Cancel'}</Button>
        <Button onClick={() => {
          if (sessionId && !setSessionInstruction(sessionId, edit)) { return }
          setDraftInstruction(draftKey, sessionId ? undefined : edit, omit)
          setOpen(false)
        }}>{zh ? '保存' : 'Save'}</Button></>}>
      <div className={styles.instructionFields}>
        {draft?.presetName && <p>{zh ? '提问中已填入模板' : 'Template in your question'} · {draft.presetName}</p>}
        {workbench.globalInstruction && <details><summary>{zh ? '全局指令' : 'Global instructions'}</summary><p>{workbench.globalInstruction}</p></details>}
        {skill && <details><summary>{zh ? '本轮技能' : 'Selected skill'} · {skill.name}</summary><p>{skill.instructions}</p></details>}
        <label>{zh ? '会话指令' : 'Session instructions'}
          <textarea rows={4} value={edit} onChange={e => setEdit(e.target.value)}
            placeholder={zh ? '例如：核对文件后，按日期列出差异。' : 'How should the assistant answer in this conversation?'} /></label>
        <small>{zh ? '从下一条消息起生效，已有回答保留当时的指令。' : 'Applies from your next message. Earlier answers retain their instructions.'}</small>
        <label><input type="checkbox" checked={omit} onChange={e => setOmit(e.target.checked)} /> {zh ? '仅本轮暂停全局、技能及会话指令' : 'Skip global, skill and session instructions for this turn'}</label>
      </div>
    </Modal>}
  </>
}
