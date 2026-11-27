import { create } from 'zustand'
import {
  base64ToUint8Array,
  installFont as installAndroidFont,
  isAndroidHost,
  listInstalledFonts as listAndroidFonts,
  readFontBinary as readAndroidFont,
  removeInstalledFont as removeAndroidFont,
} from './platform/android.js'
import type { FontInstallRequest, InstalledFont } from './platform/types.js'
import {
  installWindowsFont,
  isWindowsHost,
  listWindowsFonts,
  loadWindowsFont,
  removeWindowsFont,
} from './windowsPlatform.js'

export const sourceHanSerif = {
  fontId: 'source-han-serif-sc',
  version: '2.003',
  familyName: 'Source Han Serif SC',
  url: 'https://raw.githubusercontent.com/adobe-fonts/source-han-serif/7889f11bf31170b5d092a083b357c8c8130f89e0/OTF/SimplifiedChinese/SourceHanSerifSC-Regular.otf',
  expectedSha256: '78aa7a328fd974df2d688c8a9fd74a33d8334dfa84ab24d9d11efb2ffc464117',
  maxBytes: 24543332,
} satisfies FontInstallRequest

export const hasNativeFontLibrary = (): boolean => isWindowsHost() || isAndroidHost()

export async function findSourceHanSerif(): Promise<InstalledFont | null> {
  const fonts = isWindowsHost()
    ? await listWindowsFonts()
    : isAndroidHost()
      ? await listAndroidFonts()
      : []
  return (
    fonts.find(
      (font) =>
        font.fontId === sourceHanSerif.fontId &&
        font.version === sourceHanSerif.version &&
        font.sha256 === sourceHanSerif.expectedSha256
    ) ?? null
  )
}

export const useFontCache = create(() => ({ revision: 0 }))

export const installSourceHanSerif = async (): Promise<InstalledFont> => {
  const installed = await (isWindowsHost()
    ? installWindowsFont(sourceHanSerif)
    : installAndroidFont(sourceHanSerif))
  useFontCache.setState(({ revision }) => ({ revision: revision + 1 }))
  return installed
}

export const removeSourceHanSerif = async (): Promise<boolean> => {
  const removed = await (isWindowsHost()
    ? removeWindowsFont(sourceHanSerif.fontId, sourceHanSerif.version)
    : removeAndroidFont(sourceHanSerif.fontId, sourceHanSerif.version))
  useFontCache.setState(({ revision }) => ({ revision: revision + 1 }))
  return removed
}

export async function loadSourceHanSerif(): Promise<FontFace | null> {
  const installed = await findSourceHanSerif()
  if (!installed) {
    return null
  }
  if (isWindowsHost()) {
    return loadWindowsFont(installed)
  }
  const binary = await readAndroidFont(installed.fontId, installed.version)
  if (binary.sha256 !== sourceHanSerif.expectedSha256) {
    throw new Error('The installed font did not match the catalog')
  }
  const decoded = base64ToUint8Array(binary.base64)
  return new FontFace(sourceHanSerif.familyName, decoded.buffer as ArrayBuffer).load()
}
