import { useSyncExternalStore } from 'react'
import { useSettings, type ThemePreference } from '../services/settings.js'
import { useAppearance, type Appearance } from '../components/settings/appearanceState.js'

export type Theme = 'light' | 'dark'

const query = window.matchMedia('(prefers-color-scheme: dark)')

const subscribeOsTheme = (listener: () => void) => {
  query.addEventListener('change', listener)
  return () => query.removeEventListener('change', listener)
}

const getOsTheme = (): Theme => (query.matches ? 'dark' : 'light')

const resolveTheme = (preference: ThemePreference, osTheme: Theme): Theme =>
  preference === 'system' ? osTheme : preference

export const useTheme = (): Theme => {
  const preference = useSettings((state) => state.themePreference)
  const osTheme = useSyncExternalStore(subscribeOsTheme, getOsTheme)
  return resolveTheme(preference, osTheme)
}

const resolvePalette = (theme: Theme, appearance: Appearance) =>
  theme === 'dark' ? appearance.lastDarkPalette : appearance.lastLightPalette

export const useActivePalette = () => {
  const theme = useTheme()
  return useAppearance((appearance) => resolvePalette(theme, appearance))
}

const syncPageBackground = () => {
  const backgroundColor = getComputedStyle(document.body).backgroundColor
  document.documentElement.style.backgroundColor = backgroundColor
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', backgroundColor)
}

const applyTheme = (theme: Theme, dataTheme: string) => {
  const root = document.documentElement
  const body = document.body
  body.classList.add('change-theme')
  root.setAttribute('data-theme', dataTheme)
  body.classList.toggle('dark', theme === 'dark')
  body.classList.toggle('light', theme === 'light')
  if (theme === 'dark') {
    body.setAttribute('data-ds-dark-theme', 'dark')
  } else {
    body.removeAttribute('data-ds-dark-theme')
  }
  root.style.colorScheme = theme
  if (document.readyState === 'complete') {
    syncPageBackground()
  }
  setTimeout(() => {
    body.classList.remove('change-theme')
  }, 0)
}

let appliedKey: string | null = null

const syncTheme = () => {
  const preference = useSettings.getState().themePreference
  const theme = resolveTheme(preference, getOsTheme())
  const dataTheme = resolvePalette(theme, useAppearance.getState())
  const nextKey = `${theme}:${dataTheme}`
  if (nextKey !== appliedKey) {
    appliedKey = nextKey
    applyTheme(theme, dataTheme)
  }
}

export const setupTheme = () => {
  syncTheme()
  if (document.readyState !== 'complete') {
    window.addEventListener('load', syncPageBackground, { once: true })
  }
  query.addEventListener('change', syncTheme)
  useSettings.subscribe(syncTheme)
  useAppearance.subscribe(syncTheme)
}
