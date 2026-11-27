import { workspaceKey } from '../../services/workspaceCopies.js'
import { create } from 'zustand'
import { createId } from '../../utils/id.js'

export type PromptPreset = { id: string; name: string; text: string }

export const presetStorageKey = 'professor-chat:prompt-presets'

const isPromptPreset = (value: unknown): value is PromptPreset =>
  Boolean(
    value &&
    typeof value === 'object' &&
    'id' in value &&
    typeof value.id === 'string' &&
    value.id &&
    'name' in value &&
    typeof value.name === 'string' &&
    value.name.trim() &&
    'text' in value &&
    typeof value.text === 'string' &&
    value.text.trim()
  )

const readPresets = (): PromptPreset[] => {
  try {
    const values: unknown = JSON.parse(localStorage.getItem(workspaceKey(presetStorageKey)) ?? '[]')
    return Array.isArray(values) ? values.filter(isPromptPreset) : []
  } catch {
    return []
  }
}

export const usePromptPresets = create<{ presets: PromptPreset[] }>(() => ({
  presets: readPresets(),
}))

export const savePromptPreset = (id: string | undefined, name: string, text: string): boolean => {
  const preset = { id: id ?? createId(), name: name.trim(), text: text.trim() }
  if (!preset.name || !preset.text) {
    return false
  }
  const { presets } = usePromptPresets.getState()
  const next = id ? presets.map((item) => (item.id === id ? preset : item)) : [...presets, preset]
  try {
    localStorage.setItem(workspaceKey(presetStorageKey), JSON.stringify(next))
  } catch {
    return false
  }
  usePromptPresets.setState({ presets: next })
  return true
}

export const deletePromptPreset = (id: string): boolean => {
  const presets = usePromptPresets.getState().presets.filter((p) => p.id !== id)
  try { localStorage.setItem(workspaceKey(presetStorageKey), JSON.stringify(presets)) } catch { return false }
  usePromptPresets.setState({ presets })
  return true
}

export const replacePromptPresets = (presets: PromptPreset[]): void => {
  const valid = presets.filter(isPromptPreset)
  try {
    localStorage.setItem(workspaceKey(presetStorageKey), JSON.stringify(valid))
  } catch {
    // 非持久环境下只在内存中更新
  }
  usePromptPresets.setState({ presets: valid })
}
