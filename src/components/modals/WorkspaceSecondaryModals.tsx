import { useState } from 'react'
import { useSettings } from '../../services/settings.js'
import { saveLocalBlob, shareOrCopyText } from '../../utils/saveLocalFile.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { closeMessageShare, useWorkspaceModals } from './workspaceModalsState.js'
import styles from '../project/WorkspaceModal.module.css'

/**
 * 选中片段分享 / 导出弹窗（来源原文预览已统一由右侧浮动 SourceInspector 承载）
 */
export const WorkspaceSecondaryModals = () => {
  const shareDraft = useWorkspaceModals((s) => s.shareDraft)
  const zh = useSettings((s) => s.locale === 'zh-CN')
  const [selectedText, setSelectedText] = useState('')

  if (!shareDraft) {
    return null
  }

  return (
    <Modal
      title={zh ? '分享或导出选中内容' : 'Share or Export Selection'}
      closable
      className={styles.modal}
      onClose={() => {
        setSelectedText('')
        closeMessageShare()
      }}
      footer={
        <div className={styles.row}>
          <Button
            variant="outlined"
            size="m"
            onClick={() => {
              const content = (selectedText || shareDraft.text).trim()
              void saveLocalBlob(
                'message-excerpt.md',
                new Blob([content], { type: 'text/markdown' })
              )
            }}
          >
            {zh ? '保存为 Markdown' : 'Save Markdown'}
          </Button>
          <Button
            variant="primary"
            size="m"
            onClick={() => {
              const content = (selectedText || shareDraft.text).trim()
              void shareOrCopyText(shareDraft.title, content).then((mode) => {
                showToast(
                  mode === 'shared'
                    ? zh
                      ? '已分享'
                      : 'Shared'
                    : zh
                      ? '已复制'
                      : 'Copied'
                )
                setSelectedText('')
                closeMessageShare()
              })
            }}
          >
            {zh ? '分享 / 复制' : 'Share / Copy'}
          </Button>
        </div>
      }
    >
      <div className={styles.section}>
        <div className={styles.meta}>
          {zh
            ? '可编辑要分享或导出的选中片段，不会修改原始对话记录。'
            : 'Edit excerpt before sharing or saving; original messages remain unchanged.'}
        </div>
        <textarea
          className={styles.textarea}
          style={{ minHeight: '180px' }}
          value={selectedText || shareDraft.text}
          onChange={(e) => setSelectedText(e.target.value)}
        />
      </div>
    </Modal>
  )
}
