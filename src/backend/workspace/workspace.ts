import { mkdir, open, readdir, writeFile, lstat } from 'node:fs/promises'
import { extname, join, relative, sep } from 'node:path'
import type { Agent, WorkspaceEntry } from '../../shared/agent.ts'
import { AgentFilesystem } from './filesystem.ts'
import { constants, lstatSync, mkdirSync, writeFileSync } from 'node:fs'
import type { AgentOrganization } from '../../shared/organization.ts'

export async function createWorkspace(directory: string, agent: Agent, identity = '') {
  const root = join(directory, 'agents', agent.id)
  await mkdir(root, { recursive: true, mode: 0o700 })

  for (const name of ['notes', 'projects', 'sections', 'tools/skills']) {
    await new AgentFilesystem(root).check(`/${name}`)
    await mkdir(join(root, name), { recursive: true })
  }

  for (const [name, content] of [
    ['identity.md', identity],
    ['memory.md', '# User memory\n\nNo preferences saved yet.\n']
  ]) {
    try {
      await writeFile(join(root, name), content, { flag: 'wx', mode: 0o600 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error
      }
    }
  }

  return new AgentFilesystem(root)
}

// Internal IDs, not display names, determine disk paths. Check every existing
// component before creating directories, including on application reopen.
export function ensureOrganizationStorage(root: string, organization: AgentOrganization) {
  function directory(parts: string[]) {
    let current = root
    for (const part of parts) {
      if (!/^[a-zA-Z0-9_-]+$/.test(part)) throw new Error('Invalid organization storage path.')
      current = join(current, part)
      try {
        const info = lstatSync(current)
        if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Organization storage must use real directories, not symbolic links.')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        mkdirSync(current, { mode: 0o700 })
      }
    }
    return current
  }
  directory(['notes'])
  directory(['tools', 'skills'])
  for (const section of organization.sections) {
    const parts = ['sections', section.id]
    const path = directory(parts)
    directory([...parts, 'notes'])
    directory([...parts, 'projects'])
    try {
      writeFileSync(join(path, 'summary.md'), '# Section context\n', { flag: 'wx', mode: 0o600 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      if (lstatSync(join(path, 'summary.md')).isSymbolicLink()) throw new Error('Section context cannot be a symbolic link.')
    }
  }
  for (const project of organization.projects) {
    directory(['sections', project.sectionId, 'projects', project.id])
  }
}

export async function workspaceEntries(
  backend: AgentFilesystem,
  path = '/'
): Promise<WorkspaceEntry[]> {
  await backend.check(path)
  const folder = join(backend.root, path)
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => [])
  const files: WorkspaceEntry[] = []

  for (const entry of entries) {
    if (!entry.isFile() && !entry.isDirectory()) continue
    const relativePath = relative(backend.root, join(folder, entry.name)).split(sep).join('/')
    const directory = entry.isDirectory()
    const virtualPath = `/${relativePath}${directory ? '/' : ''}`

    try {
      await backend.check(virtualPath)
      files.push({ path: virtualPath, directory })
    } catch {
      // Hide entries that cannot be accessed through this workspace.
    }
  }

  return files.sort((a, b) => a.path.localeCompare(b.path)).slice(0, 500)
    .sort((a, b) => Number(b.directory) - Number(a.directory) || a.path.localeCompare(b.path))
}

// These formats were classified as binary by the previous workspace reader.
const binaryExtensions = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.heic', '.heif',
  '.mp3', '.wav', '.aiff', '.aac', '.ogg', '.flac',
  '.mp4', '.webm', '.mpeg', '.mov', '.avi', '.flv', '.mpg', '.wmv', '.3gpp',
  '.pdf', '.ppt', '.pptx'
])

export async function workspaceText(backend: AgentFilesystem, path: string) {
  await backend.check(path)
  const target = join(backend.root, path)
  if (!(await lstat(target)).isFile()) throw new Error(`File '${path}' not found`)
  if (binaryExtensions.has(extname(path).toLowerCase())) {
    throw new Error('The workspace viewer supports text files only.')
  }

  const file = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    if ((await file.stat()).size > 1_000_000) throw new Error('This file exceeds the 1 MB workspace viewer limit.')
    const content = await file.readFile('utf8')
    if (content.length > 100_000) throw new Error('This file is too large for the workspace viewer.')
    return content
  } finally {
    await file.close()
  }
}
