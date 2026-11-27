import { useChatStore } from '../../services/chat/store.js'
import type { TurnPreferences } from '../../services/modelServices.js'
import { useProjectWorkspace } from '../../services/project/workspace.js'
import { resolveTurnOptions, setTurnChoice, turnChoiceScope, useSettings, useTurnChoices } from '../../services/settings.js'

export const useTurnOptions = (sessionId: string | null) => {
  const settings = useSettings()
  const session = useChatStore((state) => sessionId === null ? undefined : state.sessionCache[sessionId])
  const activeProjectId = useProjectWorkspace((state) => state.activeProjectId)
  const projectId = sessionId ? session?.projectId : activeProjectId
  const defaults = useProjectWorkspace((state) => sessionId ? session?.projectPreferences :
    state.projects.find((project) => project.id === projectId)?.defaultTurnPreferences)
  const scope = turnChoiceScope(sessionId, projectId)
  const choices = useTurnChoices((state) => state.choices.get(scope))
  return {
    ...resolveTurnOptions(settings, defaults, choices),
    choose: (update: TurnPreferences) => setTurnChoice(scope, update),
  }
}
