/**
 * The agent-kit Orca plugin catalog (`orca-catalog.json` at the kit's repo root): the file a catalog
 * subscriber reads, so a plugin that ships here reaches every Orca that added it (every company's Mac mini and
 * MacBook) without a step: Orca checks for catalog updates at startup and every 6 hours.
 * docs/orca.md "Updates on every machine". This file holds the pure parts; src/orca.mjs release
 * runs `orca plugin release-entry` and writes the file.
 */
export const OWNER = 'biering'
export const REPO_URL = 'https://github.com/biering/agent-kit.git'

export function emptyCatalog() {
  return { catalogVersion: 2, name: 'agent-kit Orca plugins', owner: OWNER, plugins: [] }
}

/**
 * Adds one release (from `orca plugin release-entry --json`) to the catalog, newest first.
 * Returns { catalog, changed }. Throws when the version is already released with other bytes:
 * a released version is never rebuilt, so the plugin's version must go up.
 */
export function addRelease(catalog, { manifest, sourcePath, entry }) {
  const id = `${OWNER}.${manifest.id}`
  const plugins = [...catalog.plugins]
  let i = plugins.findIndex((p) => p.id === id)
  if (i < 0) {
    plugins.push({
      id,
      source: { kind: 'git', url: REPO_URL, ref: 'main', path: sourcePath },
      description: manifest.description ?? '',
      categories: ['agent-kit'],
      releases: [],
    })
    i = plugins.length - 1
  }
  const plugin = { ...plugins[i], description: manifest.description ?? plugins[i].description }
  const same = plugin.releases.find((r) => r.version === entry.version)
  if (same) {
    if (same.contentHash !== entry.contentHash)
      throw new Error(
        `${id} ${entry.version} is released with other files: raise "version" in its orca-plugin.json`,
      )
    plugins[i] = plugin
    return {
      catalog: { ...catalog, plugins },
      changed: plugin.description !== catalog.plugins[i]?.description,
    }
  }
  plugin.releases = [entry, ...plugin.releases]
  plugins[i] = plugin
  return { catalog: { ...catalog, plugins }, changed: true }
}
