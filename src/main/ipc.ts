import { validMessageImages, type MessageImage } from '../shared/message-images'
import { app, BrowserWindow, dialog, ipcMain as main, utilityProcess } from 'electron'
import { join } from 'node:path'
import type { IpcCalls, WorkerAction, WorkerArgs } from '../shared/ipc.ts'
import { AgentClient } from './agent-client'
import type { Result } from '../shared/chat'
import type { RunIntent } from '../shared/run'
import type { ConversationLocation } from '../shared/organization'
import { realpath, stat } from 'node:fs/promises'
import { RepositoryEditors } from './repository-editors'
import { convertAttachment } from './attachment-conversion'
import { messageTextLimit } from '../shared/chat-limits'

async function safely<T>(action: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, value: await action() }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Desktop request failed.' }
  }
}

export function registerIpc(directory: string) {
  const ipcMain = {
    handle<Key extends keyof IpcCalls>(channel: Key, listener: (event: Electron.IpcMainInvokeEvent, ...args: Parameters<IpcCalls[Key]>) => Promise<Awaited<ReturnType<IpcCalls[Key]>>> | Awaited<ReturnType<IpcCalls[Key]>>) {
      main.handle(channel, listener)
    }
  }
  const repositoryEditors = new RepositoryEditors(directory)
  const active = new Set<string>()
  const agents = new AgentClient(directory, delta => {
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send('model:delta', delta)
  }, () => utilityProcess.fork(join(__dirname, 'agent-worker.js'), [], { serviceName: 'Granite Agents' }))
  let quitting = false
  app.on('before-quit', event => {
    if (quitting) return
    event.preventDefault()
    quitting = true
    void agents.shutdown().then(result => { if (!result.ok) console.error(result.error) }).finally(() => app.quit())
  })

  function trusted(event: Electron.IpcMainInvokeEvent) {
    if (
      event.senderFrame !== event.sender.mainFrame ||
      !BrowserWindow.fromWebContents(event.sender)
    ) {
      throw new Error('Invalid sender')
    }
  }

  ipcMain.handle('attachments:convert', (event, format, bytes) => {
    trusted(event)
    return safely(() => convertAttachment(format, bytes))
  })

  // Apply only to the requesting window; account for native frame dimensions.
  ipcMain.handle('window:setMinimumSize', (event, width, height) => {
    trusted(event)
    return safely(async () => {
      if (![width, height].every(value => Number.isInteger(value) && value > 0 && value < 2 ** 31)) {
        throw new Error('Invalid window minimum size.')
      }
      const window = BrowserWindow.fromWebContents(event.sender)!
      const outer = window.getBounds()
      const content = window.getContentBounds()
      window.setMinimumSize(Math.max(720, width + outer.width - content.width), Math.max(520, height + outer.height - content.height))
    })
  })

  async function repositoryFolder(agentId: unknown, projectId: unknown) {
    if (typeof agentId !== 'string' || !agentId || agentId.length > 100 || typeof projectId !== 'string' || !projectId || projectId.length > 100) throw new Error('Choose a repository project.')
    const result = await agents.call('organization:get', agentId)
    if (!result.ok) throw new Error(result.error)
    const project = result.value.projects.find(project => project.id === projectId)
    if (!project?.repositoryPath) throw new Error('This project has no repository folder.')
    try {
      const folder = await realpath(project.repositoryPath)
      if (!(await stat(folder)).isDirectory()) throw new Error('Not a folder')
      return folder
    } catch { throw new Error('The repository folder cannot be found. Check its location in Project settings.') }
  }

  async function chooseRepositoryEditor(event: Electron.IpcMainInvokeEvent, folder: string) {
    const selected = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender)!, {
      title: 'Open repository with…', buttonLabel: 'Open repository', properties: ['openFile'],
      ...(process.platform === 'darwin' ? { defaultPath: '/Applications', filters: [{ name: 'Applications', extensions: ['app'] }] }
        : process.platform === 'win32' ? { filters: [{ name: 'Applications', extensions: ['exe'] }] } : {})
    })
    return selected.canceled || !selected.filePaths[0] ? null : repositoryEditors.openApplication(folder, selected.filePaths[0])
  }

  ipcMain.handle('repositories:editors', event => {
    trusted(event)
    return safely(() => repositoryEditors.choices())
  })
  ipcMain.handle('repositories:open', (event, agentId, projectId, editorId) => {
    trusted(event)
    return safely(async () => {
      if (editorId !== undefined && (typeof editorId !== 'string' || editorId.length > 100)) throw new Error('Choose an installed editor.')
      const folder = await repositoryFolder(agentId, projectId)
      if (editorId === undefined && !(await repositoryEditors.choices()).selectedId) return chooseRepositoryEditor(event, folder)
      return repositoryEditors.open(folder, editorId)
    })
  })
  ipcMain.handle('repositories:chooseEditor', (event, agentId, projectId) => {
    trusted(event)
    return safely(async () => chooseRepositoryEditor(event, await repositoryFolder(agentId, projectId)))
  })

  ipcMain.handle('conversations:responseDuration', (event, agentId, id, messageId, durationMs) => {
    trusted(event)
    if ([agentId, id, messageId].some(value => typeof value !== 'string' || !value || value.length > 100) ||
      !Number.isSafeInteger(durationMs) || durationMs < 0) {
      return { ok: false, error: 'Invalid response timing.' }
    }
    return agents.call('responseDuration', agentId, id, messageId, durationMs)
  })

  ipcMain.handle('workspace:save', (event, agentId, path, content, expected) => {
    trusted(event)
    if (typeof agentId !== 'string' || agentId.length > 64 || typeof path !== 'string' || path.length > 1024 ||
        typeof content !== 'string' || content.length > 100_000 ||
        !(expected === null || typeof expected === 'string' && expected.length <= 100_000)) {
      return { ok: false, error: 'Invalid file edit.' }
    }
    return agents.call('workspace:save', agentId, path, content, expected)
  })

  const routes = {
    'organization:createRepository': { action: 'organization:createRepository', limits: [64, 100] },
    'organization:get': { action: 'organization:get', limits: [64] },
    'organization:createSection': { action: 'organization:createSection', limits: [64, 80, 6] },
    'organization:renameSection': { action: 'organization:renameSection', limits: [64, 100, 80] },
    'organization:shareSection': { action: 'organization:shareSection', limits: [64, 100] },
    'organization:deleteSection': { action: 'organization:deleteSection', limits: [64, 100] },
    'organization:renameProject': { action: 'organization:renameProject', limits: [64, 100, 80] },
    'organization:deleteProject': { action: 'organization:deleteProject', limits: [64, 100] },
    'organization:relinkProject': { action: 'organization:relinkProject', limits: [64, 100, 4096] },
    'agents:list': { action: 'agents:list', limits: [] },
    'agents:create': { action: 'agents:create', limits: [80] },
    'agents:delete': { action: 'agents:delete', limits: [64] },
    'agents:saveIdentity': { action: 'agents:saveIdentity', limits: [64, 32_000, 100_000] },
    'conversations:list': { action: 'list', limits: [64] },
    'conversations:keep': { action: 'keep', limits: [64, 100] },
    'conversations:rename': { action: 'rename', limits: [64, 100, 200] },
    'conversations:get': { action: 'get', limits: [64, 100] },
    'workspace:entries': { action: 'entries', limits: [64, 1024] },
    'workspace:renameNote': { action: 'workspace:renameNote', limits: [64, 1024, 120] },
    'workspace:read': { action: 'read', limits: [64, 1024] }
  } satisfies Partial<Record<keyof IpcCalls, { action: WorkerAction; limits: number[] }>>

  function validLocation(value: unknown, optional = false): value is Partial<ConversationLocation> {
    if (value === undefined) return optional
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false
    const location = value as Record<string, unknown>
    return Object.keys(location).every(key => key === 'sectionId' || key === 'projectId') &&
      (location.sectionId === undefined ? optional : typeof location.sectionId === 'string' && location.sectionId.length <= 100) &&
      (location.projectId === undefined ? optional : location.projectId === null || typeof location.projectId === 'string' && location.projectId.length <= 100)
  }
  ipcMain.handle('conversations:create', (event, agentId, location, retention = 'permanent') => {
    trusted(event)
    if (typeof agentId !== 'string' || agentId.length > 64 || !validLocation(location, true) || (retention !== 'permanent' && retention !== 'temporary')) return { ok: false, error: 'Invalid chat location.' }
    return agents.call('create', agentId, location, retention)
  })
  ipcMain.handle('conversations:delete', async (event, agentId, id) => {
    trusted(event)
    if (typeof agentId !== 'string' || agentId.length > 64 || typeof id !== 'string' || id.length > 100) {
      return { ok: false, error: 'Invalid chat.' }
    }
    const result = await agents.call('delete', agentId, id)
    if (result.ok) {
      for (const window of BrowserWindow.getAllWindows()) window.webContents.send('conversations:deleted', agentId, id)
    }
    return result
  })
  ipcMain.handle('conversations:acceptMessage', (event, agentId, id, messageId, text, location, images) => {
    trusted(event)
    if (quitting || typeof agentId !== 'string' || !agentId || agentId.length > 64 ||
        typeof id !== 'string' || !id || id.length > 100 ||
        typeof messageId !== 'string' || !messageId || messageId.length > 100 ||
        typeof text !== 'string' || text.length > messageTextLimit || !validMessageImages(images) || (!text.trim() && !images?.length) ||
        (location !== undefined && !validLocation(location))) {
      return { ok: false, error: 'Invalid message or chat location.' }
    }

    return agents.call('acceptMessage', agentId, id, messageId, text, location, images)
  })
  ipcMain.handle('conversations:move', (event, agentId, id, location) => {
    trusted(event)
    if (typeof agentId !== 'string' || agentId.length > 64 || typeof id !== 'string' || id.length > 100 || !validLocation(location)) return { ok: false, error: 'Invalid chat location.' }
    return agents.call('move', agentId, id, location)
  })
  async function pickRepositoryFolder(event: Electron.IpcMainInvokeEvent) {
    const selected = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender)!, {
      title: 'Choose a repository folder', properties: ['openDirectory'], buttonLabel: 'Choose folder'
    })
    return selected.canceled ? null : selected.filePaths[0] ?? null
  }
  ipcMain.handle('organization:pickRepositoryFolder', event => {
    trusted(event)
    return safely(() => pickRepositoryFolder(event))
  })
  ipcMain.handle('organization:createProject', (event, agentId, sectionId, name, repositoryPath = null, createRepository = false) => {
    trusted(event)
    if ([agentId, sectionId, name].some((value, index) => typeof value !== 'string' || value.length > [64, 100, 80][index]) ||
        repositoryPath !== null && (typeof repositoryPath !== 'string' || repositoryPath.length > 4096) ||
        typeof createRepository !== 'boolean' || createRepository && repositoryPath !== null) {
      return { ok: false, error: 'Invalid project details.' }
    }
    return agents.call('organization:createProject', agentId, sectionId, name, repositoryPath, createRepository)
  })
  ipcMain.handle('organization:chooseRepository', async (event, agentId, projectId) => {
    trusted(event)
    if (typeof agentId !== 'string' || agentId.length > 64 || typeof projectId !== 'string' || projectId.length > 100) {
      return { ok: false, error: 'Finish the current operation before linking a folder.' }
    }
    return safely(async () => {
      const selected = await pickRepositoryFolder(event)
      if (!selected) return null
      const result = await agents.call('organization:attachRepository', agentId, projectId, selected)
      if (!result.ok) throw new Error(result.error)
      return result.value
    })
  })

  for (const [channel, { action, limits }] of Object.entries(routes)) {
    ipcMain.handle(channel as keyof IpcCalls, (event, ...args: unknown[]) => {
      trusted(event)

      if (
        args.length !== limits.length ||
        args.some((arg, i) => typeof arg !== 'string' || arg.length > limits[i])
      ) {
        return { ok: false, error: 'Invalid request.' }
      }

      // The table erases the per-channel tuple; string arguments were checked above.
      return agents.call(action, ...args as WorkerArgs<typeof action>) as Promise<Awaited<ReturnType<IpcCalls[keyof IpcCalls]>>>
    })
  }

  ipcMain.handle(
    'model:stream',
    (
      event,
      requestId: string,
      agentId: string,
      conversationId: string,
      _connectionId: string | undefined,
      text: string,
      _model?: string,
      _effort?: string,
      intent: RunIntent = 'message',
      messageId?: string,
      images?: MessageImage[]
    ) => {
      trusted(event)

      return (async () => {
        if (
          typeof requestId !== 'string' ||
          !requestId ||
          requestId.length > 100 ||
          active.has(requestId) ||
          quitting ||
          typeof conversationId !== 'string' ||
          typeof agentId !== 'string' ||
          agentId.length > 64 || conversationId.length > 100 ||
          typeof text !== 'string' || text.length > messageTextLimit || !validMessageImages(images) ||
          (intent !== 'message' && images?.length) ||
          !['message', 'continue', 'pending', 'accepted'].includes(intent) ||
          (intent === 'accepted' && (typeof messageId !== 'string' || !messageId || messageId.length > 100 || messageId === requestId))
        ) {
          return { ok: false, error: 'This request is invalid or has already been accepted.' }
        }

        active.add(requestId)
        try {
          return await agents.call('run', requestId, agentId, conversationId, undefined, text, intent, messageId, images)
        } finally {
          active.delete(requestId)
        }
      })()
    }
  )

  ipcMain.handle('model:stop', async (event, requestId: string) => {
    trusted(event)
    if (typeof requestId !== 'string' || !requestId || requestId.length > 100) return
    await agents.call('stop', requestId)
  })
}
