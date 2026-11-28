import type { MessageImage } from './message-images'
import type { AttachmentFormat, ConvertedAttachment } from './attachment-conversion'
import type { Agent, Conversation, ConversationDetail, ToolActivity, WorkspaceEntry } from './agent'
import type { ApprovalRequest } from './harness'
import type { AgentOrganization, ChatRetention, ConversationLocation, Project, Section, SectionMode } from './organization'
import type { RunIntent, RunSnapshot } from './run'
import type { RepositoryEditorChoices } from './repository-editor'

export const bridgeError = 'Could not communicate with the desktop backend.'

export interface Connection {
  contextWindow?: number
  maxOutputTokens?: number
  maxConcurrentRequests?: number
  connectionId?: string
  provider?: 'openai' | 'codex' | 'chatgpt'
  protocol?: 'chat-completions' | 'responses'
  accountId?: string
  effort?: string
  baseUrl: string
  apiKey: string
  model: string
}

export interface Message {
  role: 'user' | 'assistant'
  content: string
  model?: string
  interrupted?: boolean
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: string; code?: 'not_found' }

export interface StreamDelta {
  requestId: string
  text: string
  tool?: ToolActivity
  approval?: ApprovalRequest | null
  run?: RunSnapshot
  messages?: import('./agent').AgentMessage[]
}

export interface GraniteBridge {
  platform: string
  attachments: {
    convert: (format: AttachmentFormat, bytes: Uint8Array) => Promise<Result<ConvertedAttachment>>
  }
  window: {
    setMinimumSize: (width: number, height: number) => Promise<Result<void>>
  }
  agents: {
    list: () => Promise<Result<Agent[]>>
    create: (name: string) => Promise<Result<Agent>>
    delete: (agentId: string) => Promise<Result<import('./agent').AgentDeletionResult>>
    saveIdentity: (agentId: string, identity: string, expected: string) => Promise<Result<string>>
  }
  conversations: {
    saveResponseDuration: (agentId: string, id: string, messageId: string, durationMs: number) => Promise<Result<void>>
    list: (agentId: string) => Promise<Result<Conversation[]>>
    create: (agentId: string, location?: Partial<ConversationLocation>, retention?: ChatRetention) => Promise<Result<ConversationDetail>>
    acceptMessage: (agentId: string, id: string, messageId: string, text: string, location?: ConversationLocation, images?: MessageImage[]) => Promise<Result<ConversationDetail>>
    keep: (agentId: string, id: string) => Promise<Result<ConversationDetail>>
    move: (agentId: string, id: string, location: ConversationLocation) => Promise<Result<ConversationDetail>>
    rename: (agentId: string, id: string, title: string) => Promise<Result<void>>
    delete: (agentId: string, id: string) => Promise<Result<void>>
    onDeleted: (callback: (agentId: string, id: string) => void) => () => void
    get: (agentId: string, id: string) => Promise<Result<ConversationDetail>>
  }
  organization: {
    get: (agentId: string) => Promise<Result<AgentOrganization>>
    createSection: (agentId: string, name: string, mode: SectionMode) => Promise<Result<Section>>
    renameSection: (agentId: string, id: string, name: string) => Promise<Result<Section>>
    deleteSection: (agentId: string, id: string) => Promise<Result<void>>
    shareSection: (agentId: string, id: string) => Promise<Result<Section>>
    createProject: (agentId: string, sectionId: string, name: string, repositoryPath?: string | null, createRepository?: boolean) => Promise<Result<Project>>
    pickRepositoryFolder: () => Promise<Result<string | null>>
    renameProject: (agentId: string, id: string, name: string) => Promise<Result<Project>>
    deleteProject: (agentId: string, id: string) => Promise<Result<void>>
    createRepository: (agentId: string, projectId: string) => Promise<Result<Project>>
    chooseRepository: (agentId: string, projectId: string) => Promise<Result<Project | null>>
    relinkProject: (agentId: string, projectId: string, repositoryPath: string) => Promise<Result<{ project: Project; warning?: string }>>
  }
  workspace: {
    entries: (agentId: string, path: string) => Promise<Result<WorkspaceEntry[]>>
    read: (agentId: string, path: string) => Promise<Result<string>>
    save: (agentId: string, path: string, content: string, expected: string | null) => Promise<Result<string>>
    renameNote: (agentId: string, path: string, name: string) => Promise<Result<string>>
  }
  repositories: {
    editors: () => Promise<Result<RepositoryEditorChoices>>
    open: (agentId: string, projectId: string, editorId?: string) => Promise<Result<RepositoryEditorChoices | null>>
    chooseEditor: (agentId: string, projectId: string) => Promise<Result<RepositoryEditorChoices | null>>
  }
  stream: (
    requestId: string,
    agentId: string,
    conversationId: string,
    connectionId: string | undefined,
    text: string,
    model?: string,
    effort?: string,
    intent?: RunIntent,
    messageId?: string,
    images?: MessageImage[]
  ) => Promise<Result<{ stopped: boolean; steered?: boolean; runId?: string }>>
  stop: (requestId: string) => Promise<void>
  onDelta: (callback: (delta: StreamDelta) => void) => () => void
}
