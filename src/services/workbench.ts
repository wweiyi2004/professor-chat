import { create } from 'zustand'
import { workspaceKey } from './workspaceCopies.js'

export type Skill = { id: string; name: string; keywords: string; instructions: string }
export type Character = { id: string; name: string; description: string }
export type WorldEntry = { id: string; name: string; keywords: string; description: string }
export type ScriptLine = { speaker: string; text: string }
export type Notebook = { scene: string; cast: string[]; outline: string; lines: ScriptLine[] }
export type Workbench = {
  globalInstruction: string
  autoSkills: boolean
  skills: Skill[]
  characters: Character[]
  world: WorldEntry[]
  notebooks: Record<string, Notebook>
}
export const workbenchStorage = 'professor-chat:workbench-v1'
const initial: Workbench = {
  globalInstruction: '',
  autoSkills: true,
  skills: [],
  characters: [],
  world: [],
  notebooks: {},
}
const string = (s: unknown, limit = 32000) => typeof s === 'string' && s.length <= limit
const list = (v: unknown, check: (r: Record<string, unknown>) => boolean, max = 300) =>
  Array.isArray(v) && v.length <= max && v.every((r) => r && typeof r === 'object' && check(r))
export function validateWorkbench(v: unknown): Workbench {
  if (!v || typeof v !== 'object') {
    throw new Error('Invalid workbench')
  }
  const p = v as Workbench
  const card = (r: Record<string, unknown>) =>
    string(r.id, 100) && string(r.name, 100) && string(r.description)
  if (
    !string(p.globalInstruction) ||
    typeof p.autoSkills !== 'boolean' ||
    !list(
      p.skills,
      (r) =>
        string(r.id, 100) &&
        string(r.name, 100) &&
        string(r.keywords, 1000) &&
        string(r.instructions)
    ) ||
    !list(p.characters, card) ||
    !list(p.world, (r) => card(r) && string(r.keywords, 1000)) ||
    !p.notebooks ||
    Array.isArray(p.notebooks) ||
    typeof p.notebooks !== 'object' ||
    !Object.values(p.notebooks).every(
      (n) =>
        n &&
        string(n.scene) &&
        string(n.outline) &&
        Array.isArray(n.cast) &&
        n.cast.every((s) => string(s, 100)) &&
        list(n.lines, (r) => string(r.speaker, 100) && string(r.text, 200000), 2000)
    )
  ) {
    throw new Error('Invalid workbench data')
  }
  return p
}
const read = (): Workbench => {
  try {
    return validateWorkbench(
      JSON.parse(localStorage.getItem(workspaceKey(workbenchStorage)) ?? 'null')
    )
  } catch {
    return initial
  }
}
export const useWorkbench = create<{ data: Workbench }>(() => ({ data: read() }))
export const updateWorkbench = (change: Partial<Workbench>) => {
  const data = validateWorkbench({ ...useWorkbench.getState().data, ...change })
  localStorage.setItem(workspaceKey(workbenchStorage), JSON.stringify(data))
  useWorkbench.setState({ data })
}
export const keywordsOf = (s: string) =>
  s
    .toLocaleLowerCase()
    .split(/[,，;；\n]+/)
    .map((w) => w.trim())
    .filter(Boolean)
export function selectedSkillFor(question: string, data = useWorkbench.getState().data) {
  const text = question.toLocaleLowerCase()
  const explicit = [...data.skills]
    .sort((a, b) => b.name.length - a.name.length)
    .find((skill) => {
      const prefix = '/' + skill.name.toLocaleLowerCase()
      return (
        text.startsWith(prefix) &&
        (text.length === prefix.length || /\s/.test(text.charAt(prefix.length)))
      )
    })
  const matches = data.skills.map((skill) => ({
    skill,
    score: keywordsOf(skill.keywords).filter((w) => text.includes(w)).length,
  }))
  return explicit ??
    (data.autoSkills
      ? matches.filter((s) => s.score).sort((a, b) => b.score - a.score)[0]?.skill
      : undefined)
}

export function instructionFor(question: string, local?: string, data = useWorkbench.getState().data) {
  const active = selectedSkillFor(question, data)
  return (
    [data.globalInstruction.trim(), active?.instructions.trim(), local?.trim()]
      .filter(Boolean)
      .join('\n\n') || undefined
  )
}
