import { isAbsolute, relative, sep } from 'node:path'

export function within(root: string, path: string) {
  const rel = relative(root, path)
  return rel === '' || rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}
