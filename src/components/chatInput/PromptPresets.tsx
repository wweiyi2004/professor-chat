import { useId, useState } from 'react'
import { type Locale, useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { IconDataOutline16 } from '../base/icons.js'
import { V2Icon } from '../base/v2Icons.js'
import { Modal } from '../base/Modal.js'
import { deletePromptPreset, type PromptPreset, savePromptPreset, usePromptPresets } from './presetStorage.js'
import styles from './PromptPresets.module.css'

const copy = {
  'zh-CN': {
    title: '快捷提问',
    remove: '删除',
    saveFromMessage: '存为预设',
    newPreset: '新建预设',
    edit: '编辑',
    duplicate: '复制',
    copySuffix: '（副本）',
    name: '预设名称',
    text: '提问内容',
    use: '填入草稿',
    save: '保存',
    cancel: '取消',
    saveError: '无法保存预设。请检查设备上的应用存储。',
    builtIns: [
      ['论文精读', '请概括论文的研究问题、方法和主要发现，并标明支持这些结论的页码。'],
      ['对照比较', '请按实验条件、方法、结果和局限比较这些资料，标明可核验的出处。'],
      ['审稿质疑', '请以审稿人的视角列出证据薄弱的主张，并说明需要哪些补充实验或分析。'],
      ['学术润色', '请润色以下段落，保留技术含义、数值和引用，并指出任何仍需确认的表述。'],
    ],
  },
  'en-US': {
    title: 'Quick prompts',
    remove: 'Delete',
    saveFromMessage: 'Save as prompt',
    newPreset: 'New prompt',
    edit: 'Edit',
    duplicate: 'Duplicate',
    copySuffix: ' (copy)',
    name: 'Prompt name',
    text: 'Prompt text',
    use: 'Insert into draft',
    save: 'Save',
    cancel: 'Cancel',
    saveError: 'The prompt could not be saved. Check the app’s storage on this device.',
    builtIns: [
      [
        'Read a paper closely',
        'Summarize the research question, methods, and main findings. Give the page numbers that support each finding.',
      ],
      [
        'Compare sources',
        'Compare the experimental conditions, methods, results, and limitations. Give a source for each comparison.',
      ],
      [
        'Review critically',
        'Identify claims that need stronger evidence and suggest the additional experiments or analyses a peer reviewer would ask for.',
      ],
      [
        'Polish academic writing',
        'Polish the following paragraph, preserving its technical meaning, figures, and citations. Flag any statement that needs checking.',
      ],
    ],
  },
} satisfies Record<Locale, { [key: string]: string | [string, string][] }>

type Editor = { id?: string; name: string; text: string }

type DialogProps = {
  onClose: () => void
  initialText?: string
  onInsert?: (text: string, name: string) => void
}

export function PromptPresetDialog({ onClose, initialText, onInsert }: DialogProps) {
  const labels = copy[useSettings((state) => state.locale)]
  const { presets } = usePromptPresets()
  const [editor, setEditor] = useState<Editor | null>(
    initialText === undefined ? null : { name: '', text: initialText }
  )
  const [showError, setShowError] = useState(false)
  const nameId = useId()
  const textId = useId()

  const openEditor = (value: Editor) => {
    setShowError(false)
    setEditor(value)
  }

  const save = () => {
    if (!editor || !savePromptPreset(editor.id, editor.name, editor.text)) {
      setShowError(true)
      return
    }
    if (initialText !== undefined) {
      onClose()
    } else {
      setEditor(null)
    }
  }

  if (editor) {
    return (
      <Modal
        title={editor.id ? labels.edit : labels.newPreset}
        className={styles.dialog}
        mainClassName={styles.body}
        closable
        onClose={onClose}
        footer={
          <>
            <Button
              size="m"
              variant="outlined"
              onClick={initialText === undefined ? () => setEditor(null) : onClose}
            >
              {labels.cancel}
            </Button>
            <Button size="m" disabled={!editor.name.trim() || !editor.text.trim()} onClick={save}>
              {labels.save}
            </Button>
          </>
        }
      >
        <div className={styles.editor}>
          <label htmlFor={nameId}>{labels.name}</label>
          <input
            id={nameId}
            autoFocus
            maxLength={80}
            value={editor.name}
            onChange={(event) => {
              setEditor({ ...editor, name: event.target.value })
            }}
          />
          <label htmlFor={textId}>{labels.text}</label>
          <textarea
            id={textId}
            rows={5}
            value={editor.text}
            onChange={(event) => {
              setEditor({ ...editor, text: event.target.value })
            }}
          />
          {showError ? <p role="alert">{labels.saveError}</p> : null}
        </div>
      </Modal>
    )
  }

  const builtIns: PromptPreset[] = labels.builtIns.map(([name, text], index) => ({
    id: `built-in-${index}`,
    name,
    text,
  }))
  return (
    <Modal
      title={labels.title}
      className={styles.dialog}
      mainClassName={styles.body}
      closable
      onClose={onClose}
      footer={
        <Button size="m" onClick={() => openEditor({ name: '', text: '' })}>
          {labels.newPreset}
        </Button>
      }
    >
      {showError && <p role="alert">{labels.saveError}</p>}
      <ul className={styles.list}>
        {[...builtIns, ...presets].map((preset, index) => (
          <li key={preset.id} className={styles.row}>
            <strong>{preset.name}</strong>
            <p>{preset.text}</p>
            <div className={styles.actions}>
              <Button
                size="s"
                onClick={() => {
                  onInsert?.(preset.text, preset.name)
                  onClose()
                }}
              >
                {labels.use}
              </Button>
              {index >= builtIns.length && <Button size="s" variant="outlined" onClick={() => {
                if (!deletePromptPreset(preset.id)) { setShowError(true) }
              }}>{labels.remove}</Button>}
              {index >= builtIns.length ? (
                <Button size="s" variant="outlined" onClick={() => openEditor(preset)}>
                  {labels.edit}
                </Button>
              ) : null}
              <Button
                size="s"
                variant="outlined"
                onClick={() => {
                  openEditor({
                    name: (preset.name + labels.copySuffix).slice(0, 80),
                    text: preset.text,
                  })
                }}
              >
                {labels.duplicate}
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </Modal>
  )
}

export function PromptPresets({
  disabled,
  onInsert,
}: {
  disabled: boolean
  onInsert: (text: string, name: string) => void
}) {
  const [open, setOpen] = useState(false)
  const labels = copy[useSettings((state) => state.locale)]
  return (
    <>
      <button
        type="button"
        className={styles.trigger}
        title={labels.title}
        aria-label={labels.title}
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <V2Icon name="spark" size={15} />
      </button>
      {open ? <PromptPresetDialog onInsert={onInsert} onClose={() => setOpen(false)} /> : null}
    </>
  )
}

export function SaveAsPrompt({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  const labels = copy[useSettings((state) => state.locale)]
  return (
    <>
      <IconButton
        icon={<IconDataOutline16 />}
        tooltip={labels.saveFromMessage}
        tooltipPlacement="bottom"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      />
      {open ? <PromptPresetDialog initialText={text} onClose={() => setOpen(false)} /> : null}
    </>
  )
}
