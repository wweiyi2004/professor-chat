import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import type { FontInstallRequest, InstalledFont } from './platform/types.js'

const maxExportBytes = 512 * 1024 * 1024
const shutdownErrorEvent = 'professor-chat://windows-shutdown-error'
const shutdownRequestEvent = 'professor-chat://windows-shutdown-request'

export const isWindowsHost = (): boolean =>
  typeof window !== 'undefined' && isTauri() && /\bWindows NT\b/i.test(navigator.userAgent)

const call = <T>(command: string, args?: Parameters<typeof invoke>[1]): Promise<T> => {
  if (!isWindowsHost()) {
    return Promise.reject(new Error('This operation requires the Windows host'))
  }
  return invoke<T>(command, args)
}

export const hasWindowsCredential = (serviceId: string): Promise<boolean> =>
  call('windows_credential_has', { serviceId })

export const setWindowsCredential = (serviceId: string, secret: string): Promise<void> =>
  call('windows_credential_set', { serviceId, secret })

export const deleteWindowsCredential = (serviceId: string): Promise<boolean> =>
  call('windows_credential_delete', { serviceId })

export const onWindowsShutdownError = (handler: (message: string) => void): Promise<UnlistenFn> =>
  isWindowsHost()
    ? listen<string>(shutdownErrorEvent, ({ payload }) => handler(payload))
    : Promise.resolve(() => {})

export const bindWindowsShutdown = (prepare: () => Promise<void>): UnlistenFn => {
  if (!isWindowsHost()) {
    return () => {}
  }
  let active = true
  let dispose: UnlistenFn | undefined
  void listen<number>(shutdownRequestEvent, async ({ payload: token }) => {
    let error: string | null = null
    try {
      await prepare()
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause)
    }
    await call('windows_chat_shutdown_done', { token, error }).catch(() => {})
  })
    .then(async (unlisten) => {
      if (active) {
        dispose = unlisten
        await call('windows_chat_ready', { ready: true })
      } else {
        unlisten()
      }
    })
    .catch(() => {})
  return () => {
    active = false
    dispose?.()
    if (dispose) {
      void call('windows_chat_ready', { ready: false }).catch(() => {})
    }
  }
}

/** Shows Save As. Returns false when the user cancels. */
export const saveWindowsFile = async (name: string, blob: Blob): Promise<boolean> => {
  if (!isWindowsHost()) {
    throw new Error('This operation requires the Windows host')
  }
  const fileName = new TextEncoder().encode(name)
  if (fileName.length === 0 || fileName.length > 1024 || blob.size > maxExportBytes) {
    throw new Error('Invalid file name or export size')
  }
  const bytes = new Uint8Array(2 + fileName.length + blob.size)
  new DataView(bytes.buffer).setUint16(0, fileName.length, true)
  bytes.set(fileName, 2)
  bytes.set(new Uint8Array(await blob.arrayBuffer()), 2 + fileName.length)
  return call('windows_save_file', bytes)
}

export const installWindowsFont = (request: FontInstallRequest): Promise<InstalledFont> =>
  call('windows_font_install', { request })

export const listWindowsFonts = (): Promise<InstalledFont[]> => call('windows_font_list')

export const removeWindowsFont = (fontId: string, version: string): Promise<boolean> =>
  call('windows_font_remove', { fontId, version })

/** The caller adds the face to document.fonts only while it is selected. */
export const loadWindowsFont = async (font: InstalledFont): Promise<FontFace> => {
  const bytes = await call<ArrayBuffer>('windows_font_read', {
    fontId: font.fontId,
    version: font.version,
  })
  return new FontFace(font.familyName, bytes).load()
}
