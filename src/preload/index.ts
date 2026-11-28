import { contextBridge, ipcRenderer as renderer } from 'electron'
import type { IpcCalls } from '../shared/ipc.ts'
import type { GraniteBridge, StreamDelta } from '../shared/chat'

const ipcRenderer = {
  invoke<Key extends keyof IpcCalls>(channel: Key, ...args: Parameters<IpcCalls[Key]>): ReturnType<IpcCalls[Key]> {
    return renderer.invoke(channel, ...args) as ReturnType<IpcCalls[Key]>
  },
  on: renderer.on.bind(renderer),
  removeListener: renderer.removeListener.bind(renderer)
}

contextBridge.exposeInMainWorld('granite', {
  platform: process.platform,
  attachments: {
    convert: (format, bytes) => ipcRenderer.invoke('attachments:convert', format, bytes)
  },
  window: {
    setMinimumSize: (width, height) => ipcRenderer.invoke('window:setMinimumSize', width, height)
  },
  agents: {
    list: () => ipcRenderer.invoke('agents:list'),
    create: name => ipcRenderer.invoke('agents:create', name),
    delete: id => ipcRenderer.invoke('agents:delete', id),
    saveIdentity: (id, identity, expected) =>
      ipcRenderer.invoke('agents:saveIdentity', id, identity, expected)
  },
  conversations: {
    saveResponseDuration: (agentId, id, messageId, durationMs) => ipcRenderer.invoke('conversations:responseDuration', agentId, id, messageId, durationMs),
    list: agentId => ipcRenderer.invoke('conversations:list', agentId),
    create: (agentId, location, retention) => ipcRenderer.invoke('conversations:create', agentId, location, retention),
    acceptMessage: (agentId, id, messageId, text, location, images) =>
      ipcRenderer.invoke('conversations:acceptMessage', agentId, id, messageId, text, location, images),
    keep: (agentId, id) => ipcRenderer.invoke('conversations:keep', agentId, id),
    move: (agentId, id, location) => ipcRenderer.invoke('conversations:move', agentId, id, location),
    rename: (agentId, id, title) => ipcRenderer.invoke('conversations:rename', agentId, id, title),
    delete: (agentId, id) => ipcRenderer.invoke('conversations:delete', agentId, id),
    onDeleted: callback => {
      const listener = (_event: Electron.IpcRendererEvent, agentId: string, id: string) => callback(agentId, id)
      ipcRenderer.on('conversations:deleted', listener)
      return () => ipcRenderer.removeListener('conversations:deleted', listener)
    },
    get: (agentId, id) => ipcRenderer.invoke('conversations:get', agentId, id)
  },
  organization: {
    get: agentId => ipcRenderer.invoke('organization:get', agentId),
    createSection: (agentId, name, mode) => ipcRenderer.invoke('organization:createSection', agentId, name, mode),
    renameSection: (agentId, id, name) => ipcRenderer.invoke('organization:renameSection', agentId, id, name),
    deleteSection: (agentId, id) => ipcRenderer.invoke('organization:deleteSection', agentId, id),
    shareSection: (agentId, id) => ipcRenderer.invoke('organization:shareSection', agentId, id),
    createProject: (agentId, sectionId, name, repositoryPath, createRepository) => ipcRenderer.invoke('organization:createProject', agentId, sectionId, name, repositoryPath, createRepository),
    pickRepositoryFolder: () => ipcRenderer.invoke('organization:pickRepositoryFolder'),
    renameProject: (agentId, id, name) => ipcRenderer.invoke('organization:renameProject', agentId, id, name),
    deleteProject: (agentId, id) => ipcRenderer.invoke('organization:deleteProject', agentId, id),
    createRepository: (agentId, projectId) => ipcRenderer.invoke('organization:createRepository', agentId, projectId),
    chooseRepository: (agentId, projectId) => ipcRenderer.invoke('organization:chooseRepository', agentId, projectId),
    relinkProject: (agentId, id, repositoryPath) => ipcRenderer.invoke('organization:relinkProject', agentId, id, repositoryPath)
  },
  workspace: {
    entries: (agentId, path) => ipcRenderer.invoke('workspace:entries', agentId, path),
    read: (agentId, path) => ipcRenderer.invoke('workspace:read', agentId, path),
    save: (agentId, path, content, expected) => ipcRenderer.invoke('workspace:save', agentId, path, content, expected),
    renameNote: (agentId, path, name) => ipcRenderer.invoke('workspace:renameNote', agentId, path, name)
  },
  repositories: {
    editors: () => ipcRenderer.invoke('repositories:editors'),
    open: (agentId, projectId, editorId) => ipcRenderer.invoke('repositories:open', agentId, projectId, editorId),
    chooseEditor: (agentId, projectId) => ipcRenderer.invoke('repositories:chooseEditor', agentId, projectId)
  },
  stream: (requestId, agentId, conversationId, connectionId, text, model, effort, intent, messageId, images) =>
    ipcRenderer.invoke('model:stream', requestId, agentId, conversationId, connectionId, text, model, effort, intent, messageId, images),
  stop: requestId => ipcRenderer.invoke('model:stop', requestId),
  onDelta: callback => {
    const listener = (_event: Electron.IpcRendererEvent, delta: StreamDelta) => callback(delta)
    ipcRenderer.on('model:delta', listener)

    return () => ipcRenderer.removeListener('model:delta', listener)
  }
} satisfies GraniteBridge)
