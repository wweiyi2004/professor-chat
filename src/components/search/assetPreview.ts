import { formatLocator } from '../../services/project/parsers.js'
import type { ProjectAsset } from '../../services/project/types.js'
import { openSourcePreview } from '../modals/workspaceModalsState.js'

export const openAssetPreview = (asset: ProjectAsset, chunkId?: string) => {
  const chunk = asset.chunks.find((item) => item.id === chunkId) ?? asset.chunks[0]
  const excerpt = chunk && {
    assetId: asset.id,
    chunkId: chunk.id,
    name: asset.name,
    locator: chunk.locator,
    text: chunk.text,
  }
  openSourcePreview({
    assetId: asset.id,
    title: asset.name,
    content: chunk?.text ?? asset.parseNotice ?? '',
    source: {
      url: `asset://${asset.id}`,
      title: asset.name,
      snippet: chunk?.text ?? null,
      siteName: chunk ? formatLocator(chunk.locator) : '',
      publishedAt: null,
      siteIcon: null,
      index: 0,
      projectExcerpt: excerpt,
    },
  })
}
