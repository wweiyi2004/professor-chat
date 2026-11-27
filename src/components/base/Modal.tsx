import clsx from 'clsx'
import { useId, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslate } from '../../i18n/index.js'
import { IconCloseOutline16 } from './icons.js'
import { IconButton } from './IconButton.js'
import styles from './Modal.module.css'

type ModalLayer = {
  dialog: HTMLDivElement
  overlay: HTMLDivElement
  close: () => void
}

const openModals: ModalLayer[] = []
const listeners = new Set<() => void>()
const inertBeforeModal = new Map<HTMLElement, boolean>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
const getModalCount = () => openModals.length
export const useModalCount = () => useSyncExternalStore(subscribe, getModalCount)

export const closeTopModal = () => {
  const top = openModals.at(-1)
  top?.close()
  return top !== undefined
}

const setInert = (element: HTMLElement) => {
  if (!inertBeforeModal.has(element)) {
    inertBeforeModal.set(element, element.inert)
  }
  element.inert = true
}

const updateModalLayers = () => {
  for (const [element, value] of inertBeforeModal) {
    element.inert = value
  }
  inertBeforeModal.clear()
  if (openModals.length) {
    const root = document.getElementById('root')
    if (root && openModals.every((layer) => !root.contains(layer.dialog))) {
      setInert(root)
    }
    openModals.slice(0, -1).forEach((layer) => setInert(layer.overlay))
  }
  listeners.forEach((listener) => listener())
}

const focusable = (dialog: HTMLElement) => Array.from(dialog.querySelectorAll<HTMLElement>(
  'a[href], button, input, select, textarea, [contenteditable="true"], [tabindex]'
)).filter((element) => element.tabIndex >= 0 && !element.matches(':disabled') &&
  !element.closest('[hidden], [inert]') && element.getClientRects().length > 0 &&
  getComputedStyle(element).visibility !== 'hidden')

const focusDialog = (dialog: HTMLElement) =>
  (focusable(dialog)[0] ?? dialog).focus({ preventScroll: true })

/** 遮罩 + 居中卡片，Esc / 点遮罩关闭 */
export const Modal = ({
  title,
  children,
  footer,
  closable = false,
  className,
  mainClassName,
  onClose,
}: {
  title: ReactNode
  children?: ReactNode
  footer?: ReactNode
  /** 标题栏右侧显示关闭按钮 */
  closable?: boolean
  className?: string
  /** 内容区的 class */
  mainClassName?: string
  onClose: () => void
}) => {
  const t = useTranslate()
  const titleId = useId()
  const dialogRef = useRef<HTMLDivElement>(null)
  const overlayRef = useRef<HTMLDivElement>(null)
  const returnFocus = useRef(document.activeElement)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  useLayoutEffect(() => {
    const dialog = dialogRef.current
    const overlay = overlayRef.current
    if (!dialog || !overlay) {
      return
    }
    const previous = returnFocus.current
    const layer = { dialog, overlay, close: () => onCloseRef.current() }
    openModals.push(layer)
    updateModalLayers()
    if (!dialog.contains(document.activeElement)) {
      focusDialog(dialog)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || openModals.at(-1) !== layer) {
        return
      }
      if (event.key === 'Escape') {
        layer.close()
      } else if (event.key === 'Tab') {
        const items = focusable(dialog)
        const current = items.findIndex((item) => item === document.activeElement)
        const target = event.shiftKey ? items.at(-1) : items[0]
        if (current === -1 || (event.shiftKey ? current === 0 : current === items.length - 1)) {
          event.preventDefault()
          ;(target ?? dialog).focus({ preventScroll: true })
        }
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      const wasTop = openModals.at(-1) === layer
      openModals.splice(openModals.indexOf(layer), 1)
      updateModalLayers()
      if (wasTop) {
        const top = openModals.at(-1)
        if (previous instanceof HTMLElement && previous.isConnected && (!top || top.dialog.contains(previous))) {
          previous.focus({ preventScroll: true })
        } else if (top) {
          focusDialog(top.dialog)
        }
      }
    }
  }, [])

  return createPortal(
    <div
      ref={overlayRef}
      className={styles.overlay}
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <div
        ref={dialogRef}
        className={clsx(styles.content, className)}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <div className={styles.header}>
          <div id={titleId} className={styles.title}>
            {title}
          </div>
          {closable ? (
            <IconButton
              className={styles.close}
              tone="primary"
              icon={<IconCloseOutline16 />}
              aria-label={t('close')}
              onClick={onClose}
            />
          ) : null}
        </div>
        {children ? <div className={clsx(styles.main, mainClassName)}>{children}</div> : null}
        {footer ? <div className={styles.footer}>{footer}</div> : null}
      </div>
    </div>,
    document.body
  )
}
