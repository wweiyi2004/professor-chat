import { useSyncExternalStore } from 'react'
import { openImageModal, useWorkspaceModals } from '../modals/workspaceModalsState.js'

export type StudioEntry = { assetId: string; projectId: string | null; preview: boolean }
let studioEntry: StudioEntry | null = null
const listeners = new Set<() => void>()

const updateEntry = (entry: StudioEntry | null) => {
  studioEntry = entry
  listeners.forEach((listener) => listener())
}

useWorkspaceModals.subscribe((state) => {
  if (!state.imageModalOpen && studioEntry) {
    updateEntry(null)
  }
})

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {listeners.delete(listener)}
}

export const useImageStudioEntry = () => useSyncExternalStore(subscribe, () => studioEntry)

const openStudio = (entry: StudioEntry) => {
  updateEntry(entry)
  openImageModal()
}

export const openImageStudioForSource = (assetId: string, projectId: string | null) =>
  openStudio({ assetId, projectId, preview: false })

export const openImageStudioForRecord = (assetId: string, projectId: string | null) =>
  openStudio({ assetId, projectId, preview: true })