import { useEffect, useRef, useState } from 'react'
import { useChatStore } from '../../services/chat/store.js'
import type { ProjectAsset, ProjectRecord } from '../../services/project/types.js'
import { removeWorkspaceAsset, removeWorkspaceProject, useProjectWorkspace } from '../../services/project/workspace.js'
import { useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { V2Icon } from '../base/v2Icons.js'

type Props = ({ project: ProjectRecord; asset?: never } | { asset: ProjectAsset; project?: never }) & {
  className?: string
  iconOnly?: boolean
  disabled?: boolean
  onDeleted?: () => void
}

export function DeleteWorkspaceItemButton({ project, asset, className, iconOnly, disabled, onDeleted }: Props) {
  const zh = useSettings(state => state.locale === 'zh-CN')
  const [phase, setPhase] = useState<'idle' | 'confirm' | 'undo' | 'busy'>('idle')
  const busy = useRef(false)
  const sessionCount = useChatStore(state => project ? state.sessions.filter(s => s.projectId === project.id).length : 0)
  const assetCount = useProjectWorkspace(state => project ? state.assets.filter(a => a.projectId === project.id).length : 1)
  const memoryCount = useProjectWorkspace(state => project ? state.memories.filter(m => m.projectId === project.id && m.status !== 'dismissed').length : 0)
  const name = project ? project.name : asset.name
  const label = project ? (zh ? '删除此项目' : 'Delete project') : (zh ? '删除资料' : 'Delete file')
  const remove = async () => {
    if (busy.current) { return }
    busy.current = true
    setPhase('busy')
    try {
      const removed = project ? await removeWorkspaceProject(project.id) : await removeWorkspaceAsset(asset.id)
      if (!removed) { throw Error(zh ? '资料已变化，请刷新后重试。' : 'This item has changed. Refresh and try again.') }
      showToast(zh ? '已删除「' + name + '」' : 'Deleted “' + name + '”')
      onDeleted?.()
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error))
    } finally {
      busy.current = false
      setPhase('idle')
    }
  }
  const action = useRef(remove)
  action.current = remove
  useEffect(() => {
    if (phase !== 'undo') { return }
    const timer = setTimeout(() => { void action.current() }, 8000)
    return () => clearTimeout(timer)
  }, [phase])
  const cancel = () => { if (!busy.current) { setPhase('idle') } }
  return <>
    <button type="button" aria-label={label} title={label} className={className} disabled={disabled}
      onClick={() => setPhase('confirm')}>
      <V2Icon name="trash" size={14} />
      {!iconOnly && <span>{label}</span>}
    </button>
    {phase !== 'idle' && <Modal title={label} closable={phase !== 'busy'} onClose={cancel}
      footer={<>
        <Button variant="outlined" disabled={phase === 'busy'} onClick={cancel}>
          {phase === 'undo' ? (zh ? '撤销删除' : 'Undo deletion') : (zh ? '取消' : 'Cancel')}
        </Button>
        <Button variant="danger" disabled={phase === 'busy'}
          onClick={() => phase === 'confirm' ? setPhase('undo') : void remove()}>
          {phase === 'confirm' ? (zh ? '确认删除' : 'Confirm deletion') : (zh ? '立即删除' : 'Delete now')}
        </Button>
      </>}>
      <strong>{name}</strong>
      <p>{project
        ? (zh ? `将移除 ${assetCount} 份项目资料原件和 ${memoryCount} 条项目记忆。${sessionCount} 个会话将保留在最近对话中。` :
          `Removes ${assetCount} original files and ${memoryCount} project memories. ${sessionCount} conversations will remain in Recent chats.`)
        : (zh ? '将移除素材库中的原件。已有回答仍保留，但无法再从这份资料打开原件。' :
          'Removes the library original. Existing answers remain, but their links will no longer open this file.')}</p>
      {phase === 'undo' && <p role="status">{zh ? '8 秒后执行删除。现在仍可撤销。' : 'Deletion is scheduled in 8 seconds. You can still undo it.'}</p>}
    </Modal>}
  </>
}
