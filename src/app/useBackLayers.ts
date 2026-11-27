import { useLayoutEffect, useRef } from 'react'
import { flushSync } from 'react-dom'

const markerKey = 'professorChatBackLayer'
const isMarker = () => window.history.state?.[markerKey] === true

declare global {
  interface Window {
    __professorChatHandleAndroidBack?: () => boolean
  }
}

type BackMode = 'android' | 'browser' | 'none'

export const useBackLayers = (mode: BackMode, hasLayer: boolean, closeLayer: () => void) => {
  const latest = useRef({ hasLayer, closeLayer })
  latest.current = { hasLayer, closeLayer }
  const syncRef = useRef<(() => void) | null>(null)

  useLayoutEffect(() => {
    const consumeBack = () => {
      if (!latest.current.hasLayer) {
        return false
      }
      flushSync(latest.current.closeLayer)
      return true
    }
    if (mode === 'android') {
      // Native Android dispatch avoids WebView skipping synthetic history entries.
      window.__professorChatHandleAndroidBack = consumeBack
      return () => {
        if (window.__professorChatHandleAndroidBack === consumeBack) {
          delete window.__professorChatHandleAndroidBack
        }
      }
    }
    if (mode !== 'browser') {
      return
    }
    let armed = isMarker()
    let removingMarker = false

    const sync = () => {
      if (removingMarker) {
        return
      }
      if (latest.current.hasLayer && !isMarker()) {
        window.history.pushState({ ...window.history.state, [markerKey]: true }, '')
        armed = true
      } else if (!latest.current.hasLayer && isMarker()) {
        removingMarker = true
        window.history.back()
      } else {
        armed = isMarker()
      }
    }

    const onPopState = () => {
      if (removingMarker) {
        removingMarker = false
        armed = isMarker()
      } else if (armed && !isMarker()) {
        armed = false
        consumeBack()
      }
      sync()
    }

    syncRef.current = sync
    window.addEventListener('popstate', onPopState)
    sync()
    return () => {
      syncRef.current = null
      window.removeEventListener('popstate', onPopState)
      if (isMarker() && !removingMarker) {
        window.history.back()
      }
    }
  }, [mode])

  useLayoutEffect(() => {
    syncRef.current?.()
  }, [hasLayer])
}
