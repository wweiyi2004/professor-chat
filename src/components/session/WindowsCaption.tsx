import { getCurrentWindow } from '@tauri-apps/api/window'
import clsx from 'clsx'
import { useEffect, useState } from 'react'
import { showToast } from '../base/toastState.js'
import styles from './TopBar.module.css'

export const WindowsCaption = ({ zh }: { zh: boolean }) => {
  const [maximized, setMaximized] = useState(false)
  const [hostWindow] = useState(getCurrentWindow)

  useEffect(() => {
    let active = true
    let request = 0
    const update = async () => {
      const current = ++request
      const value = await hostWindow.isMaximized().catch(() => undefined)
      if (value !== undefined && active && current === request) {
        setMaximized(value)
      }
    }
    const unlisten = hostWindow.onResized(update)
    void unlisten.then(update, update)
    return () => {
      active = false
      void unlisten.then((dispose) => dispose()).catch(() => {})
    }
  }, [hostWindow])

  const run = (action: () => Promise<void>) => {
    void action().catch(() => {
      showToast(zh ? '窗口操作失败' : 'Could not change the window')
    })
  }
  const minimizeLabel = zh ? '最小化' : 'Minimize'
  const maximizeLabel = maximized
    ? zh
      ? '还原窗口'
      : 'Restore window'
    : zh
      ? '最大化'
      : 'Maximize'
  const closeLabel = zh ? '关闭窗口' : 'Close window'

  return (
    <div className={styles.caption} role="group" aria-label={zh ? '窗口控制' : 'Window controls'}>
      <button
        type="button"
        className={styles.captionButton}
        aria-label={minimizeLabel}
        title={minimizeLabel}
        onClick={() => run(() => hostWindow.minimize())}
      >
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <path d="M1 6h10" />
        </svg>
      </button>
      <button
        type="button"
        className={styles.captionButton}
        aria-label={maximizeLabel}
        title={maximizeLabel}
        onClick={() => run(() => hostWindow.toggleMaximize())}
      >
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <path d={maximized ? 'M3.5 3.5v-2h7v7h-2m-7-5h7v7h-7z' : 'M1.5 1.5h9v9h-9z'} />
        </svg>
      </button>
      <button
        type="button"
        className={clsx(styles.captionButton, styles.captionClose)}
        aria-label={closeLabel}
        title={closeLabel}
        onClick={() => run(() => hostWindow.close())}
      >
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <path d="M2 2l8 8m0-8-8 8" />
        </svg>
      </button>
    </div>
  )
}
