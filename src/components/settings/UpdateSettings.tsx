import { useEffect, useState } from 'react'
import { inNativeHost } from '../../services/api/nativeModelTransport.js'
import { useChatStore } from '../../services/chat/store.js'
import { useDrafts } from '../../services/chat/drafts.js'
import {
  changeUiVersion,
  checkUpdates,
  openUpdateDownload,
  readInstalledUpdate,
  setAutomaticUpdates,
  updateErrorMessage,
  useUpdates,
} from '../../services/updates.js'
import { Button } from '../base/Button.js'
import styles from './Settings.module.css'

export function UpdateSettings({ zh }: { zh: boolean }) {
  const { installed, available, phase, checkedAt, automatic, error, rememberedVersion } =
    useUpdates()
  const native = inNativeHost()
  const streaming = useChatStore(
    (state) => state.importingHistory || Object.keys(state.streaming).length > 0
  )
  const reading = useDrafts((state) => state.reading.size > 0)
  const [confirmRollback, setConfirmRollback] = useState(false)
  const working = phase !== 'idle'
  const active = streaming || reading
  const current =
    installed?.uiVersion ??
    document.querySelector<HTMLMetaElement>('meta[name="application-version"]')?.content ??
    '—'
  useEffect(() => {
    void readInstalledUpdate()
  }, [])
  const status =
    phase === 'checking'
      ? zh
        ? '正在检查 GitHub 发布版本…'
        : 'Checking GitHub Releases…'
      : phase === 'applying'
        ? zh
          ? '正在下载并验证界面资源…'
          : 'Downloading and verifying the interface…'
        : phase === 'rollingBack'
          ? zh
            ? '正在恢复上一个界面版本…'
            : 'Restoring the previous interface…'
          : available?.kind === 'current'
            ? zh
              ? '已是最新可用版本。'
              : 'You have the latest available version.'
            : available
              ? (zh ? '发现更新 ' : 'Update available: ') + available.version
              : ''
  return (
    <>
      <div className={styles.sectionHeader}>
        <h3 className={styles.sectionTitle}>{zh ? '版本与更新' : 'Version & updates'}</h3>
      </div>
      <section className={styles.sCard}>
        <h4 className={styles.sLabel}>Professor Chat {installed?.nativeVersion ?? current}</h4>
        <div className={styles.sDesc}>
          {zh ? '当前界面版本' : 'Current interface'} · {current}
        </div>
        {native ? (
          <>
            <label className={styles.updateAuto}>
              <input
                type="checkbox"
                checked={automatic}
                onChange={(e) => setAutomaticUpdates(e.target.checked)}
                disabled={working}
              />
              {zh ? '自动检查更新' : 'Automatically check for updates'}
            </label>
            <p className={styles.sDesc}>
              {zh
                ? '联网且应用在前台时，每天检查一次。下载和应用由你确认。'
                : 'Checks daily while online and in the foreground. You choose when to apply an update.'}
            </p>
            <div className={styles.updateActions}>
              <Button size="s" disabled={working} onClick={() => void checkUpdates()}>
                {zh ? '检查更新' : 'Check for updates'}
              </Button>
              <Button
                size="s"
                variant="outlined"
                disabled={working}
                onClick={() => void openUpdateDownload()}
              >
                {zh ? 'GitHub 发布页' : 'GitHub Releases'}
              </Button>
            </div>
            {checkedAt > 0 && (
              <small className={styles.sDesc}>
                {zh ? '上次检查' : 'Last checked'} ·{' '}
                {new Date(checkedAt).toLocaleString(zh ? 'zh-CN' : 'en-US')}
              </small>
            )}
          </>
        ) : (
          <p className={styles.sDesc}>
            {zh
              ? '请在 Windows 或 Android 安装版中检查和应用更新。'
              : 'Check for and apply updates in the Windows or Android app.'}
          </p>
        )}
        {!available && rememberedVersion && !error && (
          <p>
            {zh ? '上次检查发现版本 ' : 'Previously found version '}
            {rememberedVersion}
            {zh ? '，请检查以获取更新。' : '. Check again to apply it.'}
          </p>
        )}
        {status && !error && <p role="status">{status}</p>}
        {error && (
          <p role="alert" className={styles.updateError}>
            {updateErrorMessage(error, zh)}
          </p>
        )}
      </section>
      {native && available && available.kind !== 'current' && (
        <section className={styles.sCard}>
          <h4 className={styles.sLabel}>
            {available.kind === 'hot'
              ? zh
                ? '界面热更新'
                : 'Interface update'
              : zh
                ? '安装包更新'
                : 'Installer update'}{' '}
            · {available.version}
          </h4>
          {available.notes && <p className={styles.updateNotes}>{available.notes}</p>}
          <p className={styles.sDesc}>
            {available.kind === 'hot'
              ? zh
                ? '签名验证通过后重新加载界面。会话和草稿保存在当前设备。'
                : 'After verification the interface reloads. Your conversations and drafts stay on this device.'
              : zh
                ? '此版本包含原生功能变化，需要下载当前平台的完整安装包。'
                : 'This version needs a full installer for your platform.'}
          </p>
          {active && available.kind === 'hot' && (
            <p role="status">
              {zh
                ? '当前回复或文件操作完成后即可应用。'
                : 'Apply after the active reply or file operation finishes.'}
            </p>
          )}
          <div className={styles.updateActions}>
            {available.kind === 'hot' && (
              <Button disabled={working || active} size="s" onClick={() => void changeUiVersion()}>
                {zh ? '应用界面更新' : 'Apply interface update'}
              </Button>
            )}
            <Button
              size="s"
              disabled={working}
              variant={available.kind === 'hot' ? 'outlined' : 'primary'}
              onClick={() =>
                void openUpdateDownload(available.installerUrl ?? available.releaseUrl)
              }
            >
              {zh ? '下载完整安装包' : 'Download installer'}
            </Button>
          </div>
        </section>
      )}
      {native && installed?.canRollback && (
        <section className={styles.sCard}>
          <h4 className={styles.sLabel}>{zh ? '界面恢复' : 'Interface recovery'}</h4>
          <p className={styles.sDesc}>
            {zh
              ? '恢复上一个可用界面版本，保留当前工作区。'
              : 'Restore the previous working interface and keep the current workspace.'}
          </p>
          <div className={styles.updateActions}>
            <Button
              size="s"
              variant="outlined"
              disabled={working || active}
              onClick={() => {
                if (confirmRollback) {
                  void changeUiVersion(true)
                } else {
                  setConfirmRollback(true)
                }
              }}
            >
              {confirmRollback
                ? zh
                  ? '确认恢复'
                  : 'Confirm restore'
                : zh
                  ? '恢复上一个界面'
                  : 'Restore previous interface'}
            </Button>
            {confirmRollback && (
              <Button
                size="s"
                variant="outlined"
                disabled={working}
                onClick={() => setConfirmRollback(false)}
              >
                {zh ? '取消' : 'Cancel'}
              </Button>
            )}
          </div>
        </section>
      )}
    </>
  )
}
