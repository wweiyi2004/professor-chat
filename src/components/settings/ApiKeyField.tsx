import { useState } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import { isAndroidHost } from '../../services/platform/android.js'
import { useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { V2Icon } from '../base/v2Icons.js'
import { useApiKeyForm } from './useApiKeyForm.js'
import styles from './Settings.module.css'

/** API Key 的编辑状态：输入框与移动端底部的「确定」按钮共用 */
export const useApiKeyEditor = () => {
  const configured = useSettings((state) => state.credentialConfigured)
  const [editing, setEditing] = useState(false)
  const form = useApiKeyForm(() => setEditing(false))
  return { configured, editing, setEditing, form, showInput: !configured || editing }
}

type ApiKeyEditor = ReturnType<typeof useApiKeyEditor>

/** API Key 凭据盒：系统凭据状态徽章 + 掩码 + 内联替换 */
export const ApiKeyField = ({ editor }: { editor: ApiKeyEditor }) => {
  const t = useTranslate()
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const isMobile = useIsMobile()
  const { configured, editing, setEditing, form, showInput } = editor
  const vaultName = isAndroidHost()
    ? zh
      ? 'Android Keystore'
      : 'Android Keystore'
    : zh
      ? 'Windows 凭据管理器'
      : 'Windows Credential Manager'

  return (
    <div className={styles.credBox}>
      <div className={styles.credTop}>
        <div className={styles.credStatus}>
          <span className={configured ? styles.credBadgeOk : styles.credBadgeWarn}>
            <V2Icon name="shield" size={15} />
          </span>
          <span>
            {configured
              ? zh
                ? `密钥已安全存入 ${vaultName}`
                : `Key stored in ${vaultName}`
              : zh ? '内置服务尚未保存密钥' : 'No key saved for the built-in service'}
          </span>
        </div>
        {configured && !editing ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className={styles.credMask}>••••••••••••</span>
            <Button size="s" variant="outlined" onClick={() => setEditing(true)}>
              {t('apiKeyEdit')}
            </Button>
          </div>
        ) : null}
      </div>

      {showInput ? (
        <div className={styles.credInputRow}>
          <input
            className={`${styles.sInput} ${styles.sInputMono}`}
            type="password"
            placeholder={t('apiKeyPlaceholder')}
            autoComplete="off"
            spellCheck={false}
            aria-label={t('apiKeyPlaceholder')}
            autoFocus={editing}
            value={form.value}
            onChange={(event) => form.setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                void form.submit()
              }
            }}
            onBlur={() => {
              if (configured && !form.value.trim()) {
                setEditing(false)
              }
            }}
          />
          {!isMobile && form.value.trim() ? (
            <Button
              size="s"
              variant="primary"
              disabled={form.verifying}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void form.submit()}
            >
              {form.verifying ? t('apiKeyVerifying') : t('confirm')}
            </Button>
          ) : null}
        </div>
      ) : null}

      {showInput && form.error ? <div className={styles.error}>{form.error}</div> : null}
    </div>
  )
}

/** 移动端：输入 API Key 时在选项下方显示整行「确定」 */
export const ApiKeyConfirm = ({ editor: { showInput, form } }: { editor: ApiKeyEditor }) => {
  const t = useTranslate()
  return showInput && form.value.trim() ? (
    <button
      type="button"
      className={styles.mobileConfirm}
      disabled={form.verifying}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => void form.submit()}
    >
      {form.verifying ? t('apiKeyVerifying') : t('confirm')}
    </button>
  ) : null
}
