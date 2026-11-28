import clsx from 'clsx'
import { useState, type ReactNode } from 'react'
import type { ReasoningEffort } from '../../services/api/types.js'
import type { TurnPreferences } from '../../services/modelServices.js'
import { Modal } from '../base/Modal.js'
import { V2Icon } from '../base/v2Icons.js'
import styles from './ChatInput.module.css'
import { PromptPresetDialog } from './PromptPresets.js'

export const EFFORT_LABELS: Record<ReasoningEffort, { zh: string; en: string }> = {
  low: { zh: '低', en: 'Low' },
  high: { zh: '高', en: 'High' },
  max: { zh: '最大', en: 'Max' },
}

type Props = {
  zh: boolean
  uploadButton: ReactNode
  onInsertPrompt: (text: string, name: string) => void
  busy: boolean
  streaming: boolean
  canGenerateImage: boolean
  imageGeneration: boolean
  thinkingOn: boolean
  thinkingLabel: string
  reasoningEffort: ReasoningEffort
  efforts: ReasoningEffort[]
  searchOn: boolean
  searchLabel: string
  choose: (update: TurnPreferences) => void
}

export function MobileComposerTools({
  zh, uploadButton, onInsertPrompt, busy, streaming, canGenerateImage, imageGeneration,
  thinkingOn, thinkingLabel, reasoningEffort, efforts, searchOn, searchLabel, choose,
}: Props) {
  const [panel, setPanel] = useState<'thinking' | 'tools' | null>(null)
  const [promptsOpen, setPromptsOpen] = useState(false)
  const close = () => setPanel(null)
  const effortLabel = (effort: ReasoningEffort) => EFFORT_LABELS[effort][zh ? 'zh' : 'en']
  const promptLabel = zh ? '快捷提问' : 'Quick prompts'
  const toolsLabel = zh ? '对话工具' : 'Chat tools'
  const imageLabel = zh ? '模型生图' : 'Image tool'
  const onOff = (enabled: boolean) => enabled ? (zh ? '开启' : 'On') : (zh ? '关闭' : 'Off')
  const thinkButtonLabel = `${thinkingLabel} · ${thinkingOn ? effortLabel(reasoningEffort) : onOff(false)}`

  return (
    <div className={clsx(styles.mobileControls, canGenerateImage && styles.mobileControlsWithImage)}>
      {uploadButton}
      <button type="button" className={clsx(styles.cBtn, styles.cBtnIconOnly, styles.mobileDirect)}
        aria-label={promptLabel} title={promptLabel} aria-haspopup="dialog" disabled={busy}
        onClick={() => setPromptsOpen(true)}>
        <V2Icon name="spark" size={15} />
      </button>
      <button type="button" className={clsx(styles.cBtn, styles.mobileThinking, thinkingOn && styles.cBtnActive)}
        aria-label={thinkButtonLabel} title={thinkButtonLabel} aria-haspopup="dialog"
        aria-expanded={panel === 'thinking'} onClick={() => setPanel('thinking')}>
        <V2Icon name="brain" size={15} />
        {thinkingOn ? effortLabel(reasoningEffort) : (zh ? '思考' : 'Think')}
        <V2Icon name="chev-down" size={10} />
      </button>
      <button type="button" className={clsx(styles.cBtn, styles.cBtnIconOnly, styles.mobileDirect, searchOn && styles.cBtnActive)}
        aria-label={searchLabel} title={searchLabel} aria-pressed={searchOn}
        onClick={() => choose({ search: !searchOn })}>
        <V2Icon name="globe" size={15} />
      </button>
      <button type="button" className={clsx(styles.cBtn, styles.mobileToolsButton,
        (searchOn || (canGenerateImage && imageGeneration)) && styles.cBtnActive)}
        aria-label={toolsLabel} title={toolsLabel} aria-haspopup="dialog" aria-expanded={panel === 'tools'}
        onClick={() => setPanel('tools')}>
        <V2Icon name="more" size={16} />
        {zh ? '工具' : 'Tools'}
      </button>

      {panel === 'thinking' ? (
        <Modal title={thinkingLabel} className={styles.mobilePanel} mainClassName={styles.mobileOptions} closable onClose={close}>
          <button type="button" className={styles.mobileOption} aria-pressed={!thinkingOn}
            onClick={() => { choose({ thinking: false }); close() }}>
            {zh ? '关闭思考' : 'Turn off reasoning'}
            {!thinkingOn && <V2Icon className={styles.mobileCheck} name="check" size={16} />}
          </button>
          {efforts.map((effort) => {
            const selected = thinkingOn && effort === reasoningEffort
            return (
              <button key={effort} type="button" className={styles.mobileOption} aria-pressed={selected}
                onClick={() => { choose({ thinking: true, reasoningEffort: effort }); close() }}>
                {effortLabel(effort)}
                {selected && <V2Icon className={styles.mobileCheck} name="check" size={16} />}
              </button>
            )
          })}
        </Modal>
      ) : null}

      {panel === 'tools' ? (
        <Modal title={toolsLabel} className={styles.mobilePanel} mainClassName={styles.mobileOptions} closable onClose={close}>
          <button type="button" className={styles.mobileOption} aria-pressed={searchOn}
            onClick={() => { choose({ search: !searchOn }); close() }}>
            <V2Icon name="globe" size={16} />
            {searchLabel}
            <span>{onOff(searchOn)}</span>
          </button>
          {canGenerateImage ? (
            <button type="button" className={styles.mobileOption} aria-pressed={imageGeneration} disabled={busy || streaming}
              onClick={() => { choose({ imageGeneration: !imageGeneration }); close() }}>
              <V2Icon name="image" size={16} />
              {imageLabel}
              <span>{onOff(imageGeneration)}</span>
            </button>
          ) : null}
          <button type="button" className={styles.mobileOption} aria-haspopup="dialog" disabled={busy}
            onClick={() => setPromptsOpen(true)}>
            <V2Icon name="spark" size={16} />
            {promptLabel}
          </button>
        </Modal>
      ) : null}

      {promptsOpen ? (
        <PromptPresetDialog onClose={() => setPromptsOpen(false)} onInsert={(text, name) => {
          onInsertPrompt(text, name)
          close()
        }} />
      ) : null}
    </div>
  )
}
