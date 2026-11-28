import { realpath, lstat } from 'node:fs/promises'
import { join, resolve, relative, sep } from 'node:path'

// Reject symbolic links, including links into the workspace. This also prevents
// aliases from bypassing protection of identity.md. The OS filesystem is not a
// sandbox against other local processes changing paths concurrently.
export class AgentFilesystem {
  root: string

  constructor(root: string) {
    this.root = root
  }

  async check(path: string) {
    if (
      typeof path !== 'string' ||
      path.includes('\\') ||
      path.split('/').some(p => p === '..' || p === '.' || p === '.git') ||
      path.includes('\0')
    ) {
      throw new Error('Use a path inside this agent’s workspace.')
    }

    const parts = path.split('/').filter(Boolean)

    for (let i = 1; i <= parts.length; i++) {
      const target = join(this.root, ...parts.slice(0, i))

      try {
        if ((await lstat(target)).isSymbolicLink()) {
          throw new Error('Symbolic links are not available to agents.')
        }

        const actual = await realpath(target)
        const realRoot = await realpath(this.root)
        const rel = relative(realRoot, actual)

        if (rel === '..' || rel.startsWith(`..${sep}`) || resolve(realRoot, rel) !== actual) {
          throw new Error('Path is outside this agent’s workspace.')
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw error
        }

        break
      }
    }
  }
}
