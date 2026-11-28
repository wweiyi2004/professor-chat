import type { ProjectAsset } from './types.js'

export function visibleLibraryAssets(assets: readonly ProjectAsset[], sessionId: string | null, projectId: string | null) {
  return assets.filter(asset => asset.projectId !== null || !asset.sessionRefs.length ||
    (sessionId !== null && projectId === null && asset.sessionRefs.includes(sessionId)))
}
