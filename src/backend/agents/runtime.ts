import type { MessageImage } from '../../shared/message-images.ts'
import { messageTextLimit } from '../../shared/chat-limits.ts'
import { isAbsolute, join } from 'node:path'
import { mkdirSync, rmdirSync } from 'node:fs'
import { mkdir, realpath, rm, stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import type { RunIntent, RunSnapshot } from '../../shared/run.ts'
import type { StreamDelta } from '../../shared/chat.ts'
import { internalRepository } from '../repositories/access.ts'
import { within } from '../repositories/paths.ts'
import { ensureOrganizationStorage, workspaceEntries, workspaceText } from '../workspace/workspace.ts'
import type { ChatRetention, ConversationLocation, Project, SectionMode } from '../../shared/organization.ts'
import { AgentStore } from './store.ts'
import { AgentRegistry } from './registry.ts'
import { AgentDeletions } from './deletion.ts'

export class AgentRuntime {
  store: AgentStore
  registry: AgentRegistry
  deletions: AgentDeletions
  private editingIdentity = false
  private changingAgents = false

  private directory: string
  private constructor(store: AgentStore, registry: AgentRegistry, directory: string, deletions: AgentDeletions) {
    this.deletions = deletions
    this.directory = directory
    this.store = store
    this.registry = registry
  }

  static async open(directory: string) {
    await mkdir(directory, { recursive: true })
    directory = await realpath(directory)
    // Retain the original database filename, including existing WAL/checkpoints.
    const store = new AgentStore(join(directory, 'atlas.sqlite'))
    let runtime: AgentRuntime | undefined
    try {
      const deletions = new AgentDeletions(directory, store)
      deletions.recover()
      const registry = await AgentRegistry.open(directory, deletions.blocked)
      runtime = new AgentRuntime(store, registry, directory, deletions)
      for (const agent of await registry.list()) {
        runtime.store.organization.ensureGeneral(agent.id)
        const workspace = await registry.workspace(agent.id)
        ensureOrganizationStorage(workspace.root, runtime.store.organization.snapshot(agent.id))
      }
      runtime.recoverTemporaryChats()
      runtime.startExpirySweep()
      return runtime
    } catch (error) {
      if (runtime) runtime.close()
      else store.close()
      throw error
    }
  }

  private expiryInterval?: NodeJS.Timeout

  startExpirySweep() {
    if (!this.expiryInterval) {
      this.expiryInterval = setInterval(() => { void this.sweepExpiredChats() }, 30_000)
    }
  }

  async sweepExpiredChats() {
    if (this.changingAgents) return
    const now = Date.now()
    const rows = this.store.saver.db.prepare(
      "SELECT id, agentId FROM conversations WHERE retention = 'temporary' AND expiresAt IS NOT NULL AND expiresAt <= ?"
    ).all(now) as { id: string; agentId: string }[]

    for (const { id, agentId } of rows) {
      try {
        await this.deleteConversation(agentId, id)
      } catch {}
    }
  }

  recoverTemporaryChats() {
    const now = Date.now()
    const rows = this.store.saver.db.prepare(
      "SELECT id, agentId, expiresAt FROM conversations WHERE retention = 'temporary'"
    ).all() as { id: string; agentId: string; expiresAt: number | null }[]

    for (const { id, agentId, expiresAt } of rows) {
      if (expiresAt !== null && expiresAt <= now) {
        try {
          this.store.deleteConversation(agentId, id)
        } catch {}
      } else if (expiresAt === null) {
        this.store.touchConversation(agentId, id, now + 60 * 60 * 1000)
      }
    }
  }

  async createRepository(agentId: string, projectId: string) {
    const project = this.store.organization.project(agentId, projectId)
    const path = internalRepository(this.directory, agentId, project.sectionId, projectId)
    if (project.repositoryPath) throw new Error('This project already has a repository.')
    const workspace = await this.registry.workspace(agentId)
    ensureOrganizationStorage(workspace.root, this.store.organization.snapshot(agentId))
    await mkdir(path, { recursive: false })
    try { return await this.attachRepository(agentId, projectId, path) }
    catch (error) { await (await import('node:fs/promises')).rmdir(path).catch(() => {}); throw error }
  }

  async entries(agentId: string, path: string) {
    return workspaceEntries(await this.registry.workspace(agentId), path)
  }

  async read(agentId: string, path: string) {
    return workspaceText(await this.registry.workspace(agentId), path)
  }

  async saveMarkdown(agentId: string, path: string, content: string, expected: string | null) {
    if (this.editingIdentity || this.changingAgents) {
      throw new Error('Finish the current operation before editing files.')
    }
    this.editingIdentity = true
    try { return await this.registry.saveMarkdown(agentId, path, content, expected) }
    finally { this.editingIdentity = false }
  }

  async renameNote(agentId: string, path: string, name: string) {
    if (this.editingIdentity || this.changingAgents) {
      throw new Error('Finish the current operation before renaming notes.')
    }
    this.editingIdentity = true
    try { return await this.registry.renameNote(agentId, path, name) }
    finally { this.editingIdentity = false }
  }

  async saveIdentity(agentId: string, identity: string, expected: string) {
    if (this.editingIdentity || this.changingAgents) {
      throw new Error('Finish the current operation before editing an identity.')
    }

    this.editingIdentity = true

    try {
      return await this.registry.saveIdentity(agentId, identity, expected)
    } finally {
      this.editingIdentity = false
    }
  }

  async createAgent(name: string) {
    if (this.editingIdentity || this.changingAgents) {
      throw new Error('Finish the current operation before creating an agent.')
    }

    this.changingAgents = true

    try {
      const agent = await this.registry.create(name)
      this.store.organization.ensureGeneral(agent.id)
      const workspace = await this.registry.workspace(agent.id)
      ensureOrganizationStorage(workspace.root, this.store.organization.snapshot(agent.id))
      return agent
    } finally {
      this.changingAgents = false
    }
  }

  async deleteAgent(agentId: string) {
    if (this.editingIdentity || this.changingAgents) {
      throw new Error('Finish the current operation before deleting an agent.')
    }

    this.changingAgents = true

    try {
      await this.registry.workspace(agentId)
      return this.deletions.delete(agentId, () => this.store.deleteAgent(agentId))
    } finally {
      this.changingAgents = false
    }
  }

  async createConversation(agentId: string, location?: Partial<ConversationLocation>, retention: ChatRetention = 'permanent') {
    if (this.editingIdentity || this.changingAgents) {
      throw new Error('Finish the current operation before creating a conversation.')
    }

    // Hold the same guard while validating the folder and inserting the row,
    // so an in-flight request cannot recreate records after agent deletion.
    this.changingAgents = true

    try {
      await this.registry.get(agentId)

      return this.store.create(agentId, location, retention)
    } finally {
      this.changingAgents = false
    }
  }

  async acceptMessage(agentId: string, id: string, messageId: string, text: string, location?: ConversationLocation, images?: MessageImage[]) {
    await this.registry.get(agentId)
    if (this.changingAgents) throw new Error('Finish the current operation before sending a message.')
    return this.store.acceptMessage(agentId, id, messageId, text.trim(), location, images)
  }

  async organization(agentId: string) {
    await this.registry.get(agentId)
    return this.store.organization.snapshot(agentId)
  }

  private async changeOrganization<T>(agentId: string, change: (workspaceRoot: string) => T) {
    if (this.editingIdentity || this.changingAgents) {
      throw new Error('Finish the current operation before changing sections, projects or chat locations.')
    }
    this.changingAgents = true
    try {
      const workspace = await this.registry.workspace(agentId)
      return this.store.saver.db.transaction(() => {
        const result = change(workspace.root)
        ensureOrganizationStorage(workspace.root, this.store.organization.snapshot(agentId))
        return result
      })()
    } finally {
      this.changingAgents = false
    }
  }

  createSection(agentId: string, name: string, mode: SectionMode) {
    return this.changeOrganization(agentId, () => this.store.organization.createSection(agentId, name, mode))
  }

  renameSection(agentId: string, id: string, name: string) {
    return this.changeOrganization(agentId, () => this.store.organization.renameSection(agentId, id, name))
  }

  async deleteSection(agentId: string, sectionId: string) {
    if (this.editingIdentity || this.changingAgents) {
      throw new Error('Finish the current operation before deleting a section.')
    }
    const section = this.store.organization.section(agentId, sectionId)
    if (section.kind === 'general') throw new Error('General is the built-in section and cannot be deleted.')

    this.changingAgents = true
    try {
      const workspace = await this.registry.workspace(agentId)
      const internalFolder = join(workspace.root, 'sections', section.id)
      try {
        await rm(internalFolder, { recursive: true, force: true })
      } catch {}

      this.store.deleteSection(agentId, sectionId)
    } finally {
      this.changingAgents = false
    }
  }

  shareSection(agentId: string, id: string) {
    return this.changeOrganization(agentId, () => this.store.organization.shareSection(agentId, id))
  }

  async createProject(agentId: string, sectionId: string, name: string, repositoryPath: string | null = null, createRepository = false) {
    if (typeof createRepository !== 'boolean' || createRepository && repositoryPath !== null) throw new Error('Choose either a linked folder or a new repository folder.')
    const canonical = repositoryPath === null ? null : await this.resolveRepositoryFolder(repositoryPath)
    let createdFolder: string | undefined
    try {
      return await this.changeOrganization(agentId, workspaceRoot => {
        const project = this.store.organization.createProject(agentId, sectionId, name, canonical)
        if (!createRepository) return project
        ensureOrganizationStorage(workspaceRoot, this.store.organization.snapshot(agentId))
        const folder = internalRepository(this.directory, agentId, sectionId, project.id)
        mkdirSync(folder, { mode: 0o700 })
        createdFolder = folder
        return this.store.organization.attachRepository(agentId, project.id, folder)
      })
    } catch (error) {
      if (createdFolder) { try { rmdirSync(createdFolder) } catch {} }
      throw error
    }
  }

  renameProject(agentId: string, id: string, name: string) {
    return this.changeOrganization(agentId, () => this.store.organization.renameProject(agentId, id, name))
  }

  async deleteProject(agentId: string, projectId: string) {
    if (this.editingIdentity || this.changingAgents) {
      throw new Error('Finish the current operation before deleting a project.')
    }
    const project = this.store.organization.project(agentId, projectId)
    this.changingAgents = true
    try {
      const workspace = await this.registry.workspace(agentId)
      const internalFolder = join(workspace.root, 'sections', project.sectionId, 'projects', project.id)
      try {
        await rm(internalFolder, { recursive: true, force: true })
      } catch {}

      this.store.deleteProject(agentId, projectId)
    } finally {
      this.changingAgents = false
    }
  }

  async relinkProject(agentId: string, projectId: string, path: string): Promise<{ project: Project; warning?: string }> {
    const project = this.store.organization.project(agentId, projectId)
    const canonical = await this.resolveRepositoryFolder(path, internalRepository(this.directory, agentId, project.sectionId, projectId))
    const duplicate = this.store.organization.findDuplicateLink(agentId, projectId, canonical)
    let warning: string | undefined
    if (duplicate) {
      warning = `This folder is already linked to Project "${duplicate.name}". Concurrent edits across projects may conflict.`
    }

    const updated = await this.changeOrganization(agentId, () => {
      return this.store.organization.relinkRepository(agentId, projectId, canonical)
    })

    return { project: updated, warning }
  }

  private async resolveRepositoryFolder(path: string, internal?: string) {
    if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0')) throw new Error('Choose an existing repository folder.')
    const canonical = await realpath(path)
    if (!(await stat(canonical)).isDirectory()) throw new Error('Choose a repository folder, not a file.')
    if (within(this.directory, canonical) && canonical !== internal) throw new Error('Link a code folder outside Granite storage, or create a repository inside this project.')
    return canonical
  }

  async attachRepository(agentId: string, projectId: string, path: string) {
    // Resolve the selected directory before publishing the reference. No copying,
    // symlinking or modification of the selected codebase is performed here.
    const project = this.store.organization.project(agentId, projectId)
    if (project.repositoryPath) throw new Error('This project already has a repository. Relinking is not available yet.')
    const canonical = await this.resolveRepositoryFolder(path, internalRepository(this.directory, agentId, project.sectionId, projectId))
    return this.changeOrganization(agentId, () => {
      return this.store.organization.attachRepository(agentId, projectId, canonical)
    })
  }

  async moveConversation(agentId: string, id: string, location: ConversationLocation) {
    return this.changeOrganization(agentId, () => {
      this.store.organization.move(agentId, id, location)
      return this.store.get(agentId, id)
    })
  }

  async renameConversation(agentId: string, id: string, title: string) {
    if (this.editingIdentity || this.changingAgents) {
      throw new Error('Finish the current operation before renaming a conversation.')
    }
    this.changingAgents = true
    try {
      await this.registry.get(agentId)
      this.store.renameConversation(agentId, id, title)
    } finally {
      this.changingAgents = false
    }
  }

  async deleteConversation(agentId: string, id: string) {
    if (this.editingIdentity || this.changingAgents) {
      throw new Error('Finish the current operation before deleting a conversation.')
    }

    this.changingAgents = true

    try {
      await this.registry.get(agentId)
      this.store.deleteConversation(agentId, id)
    } finally {
      this.changingAgents = false
    }
  }

  async keepConversation(agentId: string, id: string) {
    if (this.editingIdentity || this.changingAgents) {
      throw new Error('Finish the current operation before keeping this chat.')
    }
    return this.store.keepConversation(agentId, id)
  }

  run(
    requestId: string, agentId: string, conversationId: string, text: string,
    emit: (delta: StreamDelta) => void, intent: RunIntent = 'message', messageId?: string, images?: MessageImage[]
  ) {
    if (this.editingIdentity || this.changingAgents) throw new Error('Finish the current settings operation first.')
    this.deletions.assertAvailable(agentId)

    const chat = this.store.get(agentId, conversationId)
    if (this.store.saver.db.prepare('SELECT 1 FROM messages WHERE id = ?').get(requestId)) {
      throw new Error('This request has already been accepted.')
    }
    if (intent === 'message' && (!text.trim() && !images?.length || text.length > messageTextLimit)) {
      throw new Error('Invalid or oversized message.')
    }
    let inputs: typeof chat.messages = []
    if (intent === 'accepted') {
      const accepted = chat.messages.find(message =>
        message.id === messageId && message.role === 'user' && message.delivery === 'pending' && !message.runId
      )
      if (!accepted) throw new Error('This message is no longer waiting for a reply.')
      inputs = [accepted]
    } else if (intent === 'pending') {
      inputs = chat.messages.filter(message => message.delivery === 'pending')
      if (!inputs.length) throw new Error('There are no pending messages to run.')
    }
    if (intent === 'continue' && ![...chat.messages].reverse().find(message => message.role === 'assistant')?.interrupted) {
      throw new Error('There is no interrupted reply to continue.')
    }

    const error = 'No agent connected yet.'
    const now = Date.now()
    const run: RunSnapshot = {
      id: requestId, agentId, conversationId, phase: 'error', model: '',
      createdAt: now, startedAt: null, endedAt: now, messageIds: inputs.map(message => message.id), error
    }
    this.store.saver.db.transaction(() => {
      if (intent === 'message') {
        const id = randomUUID()
        this.store.saveUserMessage(chat, { id, role: 'user', content: text.trim(), images, delivery: 'processed' })
        run.messageIds.push(id)
      }
      for (const message of inputs) {
        this.store.saveMessage(conversationId, { ...message, delivery: 'processed' })
      }
      this.store.saveMessage(conversationId, { id: requestId, runId: requestId, role: 'assistant', content: '', status: 'error', error })
    })()
    emit({ requestId, text: '', run, messages: this.store.get(agentId, conversationId).messages })
    throw new Error(error)
  }

  close() {
    if (this.expiryInterval) clearInterval(this.expiryInterval)
    this.store.close()
  }
}
