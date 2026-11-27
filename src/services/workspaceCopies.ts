const catalogKey = 'professor-chat:workspaces'

type WorkspaceCatalog = { active: string | null; copies: Array<{ id: string; createdAt: number }> }

export const workspaceCatalog = (): WorkspaceCatalog => {
  const value = typeof localStorage === 'undefined' ? null : localStorage.getItem(catalogKey)
  return value ? JSON.parse(value) as WorkspaceCatalog : { active: null, copies: [] }
}

// Bind this WebView to its database until reload, including late writes on pagehide.
export const currentWorkspace = workspaceCatalog().active
export const workspaceKey = (base: string, id = currentWorkspace): string =>
  id ? `${base}:${id}` : base

export const openStoredWorkspace = (id: string | null, created = false) => {
  const catalog = workspaceCatalog()
  if (created && id) {catalog.copies.push({ id, createdAt: Date.now() })}
  if (id && !catalog.copies.some((copy) => copy.id === id)) {throw new Error('Unknown workspace')}
  localStorage.setItem(catalogKey, JSON.stringify({ ...catalog, active: id }))
  window.location.reload()
}
