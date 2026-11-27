import { isWindowsHost, saveWindowsFile } from '../services/windowsPlatform.js'
import { isAndroidHost, saveAndroidBlob } from '../services/platform/android.js'

/** Windows 和 Android 使用系统保存选择器。浏览器预览使用 Blob 下载。 */
export const saveLocalBlob = async (filename: string, blob: Blob): Promise<boolean> => {
  if (isWindowsHost()) {
    return saveWindowsFile(filename, blob)
  }
  if (isAndroidHost()) {
    return saveAndroidBlob(filename, blob)
  }
  const url = URL.createObjectURL(blob)
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    link.click()
    return true
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }
}

export const shareOrCopyText = async (
  title: string,
  text: string
): Promise<'shared' | 'copied'> => {
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title, text })
      return 'shared'
    } catch {
      // 用户取消或 WebView 未暴露系统 Share 时回退复制到剪贴板。
    }
  }
  await navigator.clipboard.writeText(text)
  return 'copied'
}
