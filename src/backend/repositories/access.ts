import { join } from 'node:path'

export function internalRepository(directory: string, agentId: string, sectionId: string, projectId: string) {
  return join(directory, 'agents', agentId, 'sections', sectionId, 'projects', projectId, 'repository')
}
