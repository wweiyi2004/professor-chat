import { workspaceKey } from '../../services/workspaceCopies.js'
import { useEffect, useLayoutEffect } from 'react'
import { create } from 'zustand'
import { loadSourceHanSerif, sourceHanSerif, useFontCache } from '../../services/fonts.js'
import { setThemePreference } from '../../services/settings.js'

export const textFonts = {
  system: '',
  sans: '"SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif',
  serif: '"Newsreader", "Iowan Old Style", Georgia, "Songti SC", "Source Han Serif SC", "Noto Serif CJK SC", serif',
  sourceHan: `"${sourceHanSerif.familyName}", "Newsreader", Georgia, "Noto Serif CJK SC", SimSun, serif`,
}

export const codeFonts = {
  system: '',
  plex: '"IBM Plex Mono Latin", "JetBrains Mono", "Cascadia Mono", Consolas, monospace',
  monospace: '"Cascadia Mono", Consolas, "Roboto Mono", monospace',
  courier: '"Courier New", Courier, monospace',
}

export const v2Themes = [
  {
    id: 'sakura',
    nameZh: '猫娘 · 樱花',
    nameEn: 'Catgirl · Sakura',
    dark: false,
    sw: ['#F0E5EC', '#FCF8F8', '#271E26', '#A73765'] as const,
  },
  {
    id: 'paper',
    nameZh: '宣纸 · 陶釉',
    nameEn: 'Paper · Terracotta',
    dark: false,
    sw: ['#F3F0E8', '#FAF9F5', '#1F1D1A', '#B85A3A'] as const,
  },
  {
    id: 'celadon',
    nameZh: '青瓷 · 苔墨',
    nameEn: 'Celadon · Moss',
    dark: false,
    sw: ['#EFF2EC', '#F8F9F6', '#1D2520', '#2F6652'] as const,
  },
  {
    id: 'oxford',
    nameZh: '牛津 · 靛墨',
    nameEn: 'Oxford · Indigo',
    dark: false,
    sw: ['#F1F0EC', '#FAFAF8', '#1B2029', '#325086'] as const,
  },
  {
    id: 'plum',
    nameZh: '猫娘 · 夜梅',
    nameEn: 'Catgirl · Plum',
    dark: true,
    sw: ['#1C151E', '#231B25', '#F5E9EF', '#F49AB7'] as const,
  },
  {
    id: 'espresso',
    nameZh: '夜读 · 炭纸',
    nameEn: 'Espresso · Charcoal',
    dark: true,
    sw: ['#151412', '#1C1A17', '#EDE7DD', '#DE8563'] as const,
  },
  {
    id: 'slate',
    nameZh: '极夜 · 墨蓝',
    nameEn: 'Slate · Midnight',
    dark: true,
    sw: ['#14181F', '#191D26', '#E6EAF0', '#82AEE0'] as const,
  },
] as const

export type V2ThemeId = (typeof v2Themes)[number]['id']
type LightPalette = Extract<(typeof v2Themes)[number], { dark: false }>['id']
type DarkPalette = Extract<(typeof v2Themes)[number], { dark: true }>['id']

export const isDarkThemeId = (id: unknown): id is DarkPalette =>
  v2Themes.some((theme) => theme.dark && theme.id === id)

const isLightThemeId = (id: unknown): id is LightPalette =>
  v2Themes.some((theme) => !theme.dark && theme.id === id)

const normalizePalette = (raw: unknown): V2ThemeId => {
  if (raw === 'green') {return 'celadon'}
  if (raw === 'blue') {return 'oxford'}
  return v2Themes.find((theme) => theme.id === raw)?.id ?? 'paper'
}

export type Appearance = {
  palette: V2ThemeId
  lastLightPalette: LightPalette
  lastDarkPalette: DarkPalette
  uiFont: keyof typeof textFonts
  chatFont: keyof typeof textFonts
  codeFont: keyof typeof codeFonts
  chatSize: number
}

export const appearanceStorageKey = 'professor-chat:appearance'
const defaults: Appearance = {
  palette: 'sakura',
  lastLightPalette: 'sakura',
  lastDarkPalette: 'plum',
  uiFont: 'system',
  chatFont: 'system',
  codeFont: 'plex',
  chatSize: 15,
}

const readAppearance = (): Appearance => {
  try {
    const stored = localStorage.getItem(workspaceKey(appearanceStorageKey))
    if (!stored) { return defaults }
    const value: Partial<Appearance> = JSON.parse(stored) ?? {}
    const palette = normalizePalette(value.palette)
    return {
      palette,
      lastLightPalette:
        isLightThemeId(value.lastLightPalette)
          ? value.lastLightPalette
          : isLightThemeId(palette)
            ? palette
            : palette === 'plum' ? 'sakura' : 'paper',
      lastDarkPalette:
        isDarkThemeId(value.lastDarkPalette)
          ? value.lastDarkPalette
          : isDarkThemeId(palette)
            ? palette
            : palette === 'sakura' ? 'plum' : 'espresso',
      uiFont:
        value.uiFont && Object.hasOwn(textFonts, value.uiFont) ? value.uiFont : defaults.uiFont,
      chatFont:
        value.chatFont && Object.hasOwn(textFonts, value.chatFont)
          ? value.chatFont
          : defaults.chatFont,
      codeFont:
        value.codeFont && Object.hasOwn(codeFonts, value.codeFont)
          ? value.codeFont
          : defaults.codeFont,
      chatSize:
        typeof value.chatSize === 'number' && value.chatSize >= 12 && value.chatSize <= 22
          ? value.chatSize
          : defaults.chatSize,
    }
  } catch {
    return defaults
  }
}

export const useAppearance = create<Appearance>(readAppearance)

export const setAppearance = (change: Partial<Appearance>) => {
  const prev = useAppearance.getState()
  const next: Appearance = { ...prev, ...change }
  if (change.palette) {
    if (isDarkThemeId(change.palette)) {
      next.lastDarkPalette = change.palette
      if (change.palette === 'plum') { next.lastLightPalette = 'sakura' }
      setThemePreference('dark')
    } else {
      next.lastLightPalette = change.palette
      if (change.palette === 'sakura') { next.lastDarkPalette = 'plum' }
      setThemePreference('light')
    }
  }
  useAppearance.setState(next)
  try {
    localStorage.setItem(workspaceKey(appearanceStorageKey), JSON.stringify(next))
  } catch {
    // 存储故障时当前窗口仍应用设置。
  }
}

export const toggleQuickDarkTheme = (currentlyDark: boolean) => {
  const state = useAppearance.getState()
  if (currentlyDark) {
    setAppearance({ palette: state.lastLightPalette })
  } else {
    setAppearance({ palette: state.lastDarkPalette })
  }
}

export function useApplyAppearance() {
  const { palette, uiFont, chatFont, codeFont, chatSize } = useAppearance()
  const fontRevision = useFontCache((state) => state.revision)
  const useSourceHan = uiFont === 'sourceHan' || chatFont === 'sourceHan'

  useLayoutEffect(() => {
    const root = document.documentElement
    const body = document.body
    body.dataset.pcPalette = palette
    root.style.setProperty('--reading-size', `${chatSize}px`)
    root.style.setProperty('--prose-size', `${chatSize}px`)
    body.style.setProperty('--pc-chat-size', `${chatSize}px`)
    if (textFonts[uiFont]) {
      root.style.setProperty('--font-sans', textFonts[uiFont])
      body.style.setProperty('--dsw-font-family', textFonts[uiFont])
    } else {
      root.style.removeProperty('--font-sans')
      body.style.removeProperty('--dsw-font-family')
    }
    if (textFonts[chatFont]) {
      root.style.setProperty('--font-read', textFonts[chatFont])
      root.style.setProperty('--font-reading', textFonts[chatFont])
      body.style.setProperty('--pc-chat-font', textFonts[chatFont])
    } else {
      root.style.removeProperty('--font-read')
      root.style.removeProperty('--font-reading')
      body.style.removeProperty('--pc-chat-font')
    }
    if (codeFonts[codeFont]) {
      root.style.setProperty('--font-mono', codeFonts[codeFont])
      body.style.setProperty('--ds-font-family-code', codeFonts[codeFont])
    } else {
      root.style.removeProperty('--font-mono')
      body.style.removeProperty('--ds-font-family-code')
    }
  }, [palette, uiFont, chatFont, codeFont, chatSize])

  useEffect(() => {
    if (!useSourceHan) {
      return
    }
    let registered: FontFace | null = null
    let current = true
    void loadSourceHanSerif()
      .then((face) => {
        if (face && current) {
          document.fonts.add(face)
          registered = face
        }
      })
      .catch(() => {})
    return () => {
      current = false
      if (registered) {
        document.fonts.delete(registered)
      }
    }
  }, [useSourceHan, fontRevision])
}
