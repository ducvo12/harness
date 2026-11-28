import type { Connection, GraniteBridge, Result, StreamDelta } from './chat.ts'
import type { MessageImage } from './message-images.ts'
import type { RunIntent } from './run.ts'

type Method = (...args: any[]) => Promise<unknown>
type RequestFor<Fn extends Method> = { args: Parameters<Fn>; value: Awaited<ReturnType<Fn>> extends Result<infer Value> ? Value : never }
type Group<Prefix extends string, Methods> = {
  [Key in keyof Methods as Methods[Key] extends Method ? `${Prefix}:${Key & string}` : never]: Methods[Key]
}

export type IpcCalls = Group<'agents', GraniteBridge['agents']> &
  Group<'conversations', Omit<GraniteBridge['conversations'], 'saveResponseDuration'>> &
  Group<'organization', GraniteBridge['organization']> & Group<'workspace', GraniteBridge['workspace']> &
  Group<'repositories', GraniteBridge['repositories']> & Group<'attachments', GraniteBridge['attachments']> & {
    'conversations:responseDuration': GraniteBridge['conversations']['saveResponseDuration']
    'window:setMinimumSize': GraniteBridge['window']['setMinimumSize']
    'model:stream': GraniteBridge['stream']
    'model:stop': GraniteBridge['stop']
  }

type WorkerChannels = Exclude<keyof IpcCalls,
  'window:setMinimumSize' | `model:${string}` | `conversations:${string}` | `attachments:${string}` |
  `workspace:${string}` | 'organization:pickRepositoryFolder' | 'organization:chooseRepository' |
  'repositories:editors' | 'repositories:open' | 'repositories:chooseEditor'>

export type WorkerActions = { [Key in WorkerChannels]: RequestFor<IpcCalls[Key]> } & {
  init: { args: [directory: string]; value: true }
  shutdown: { args: []; value: true }
  list: RequestFor<GraniteBridge['conversations']['list']>
  create: RequestFor<GraniteBridge['conversations']['create']>
  'acceptMessage': RequestFor<GraniteBridge['conversations']['acceptMessage']>
  keep: RequestFor<GraniteBridge['conversations']['keep']>
  move: RequestFor<GraniteBridge['conversations']['move']>
  rename: RequestFor<GraniteBridge['conversations']['rename']>
  delete: RequestFor<GraniteBridge['conversations']['delete']>
  get: RequestFor<GraniteBridge['conversations']['get']>
  responseDuration: RequestFor<GraniteBridge['conversations']['saveResponseDuration']>
  entries: RequestFor<GraniteBridge['workspace']['entries']>
  read: RequestFor<GraniteBridge['workspace']['read']>
  'workspace:save': RequestFor<GraniteBridge['workspace']['save']>
  'workspace:renameNote': RequestFor<GraniteBridge['workspace']['renameNote']>
  'organization:attachRepository': { args: [agentId: string, projectId: string, path: string]; value: import('./organization.ts').Project }
  // Keep the connection slot in the request tuple while adapters are disconnected.
  run: { args: [requestId: string, agentId: string, conversationId: string, connection: Connection | undefined, text: string, intent?: RunIntent, messageId?: string, images?: MessageImage[]]; value: { stopped: boolean; steered?: boolean; runId?: string } }
  stop: { args: [requestId: string]; value: void }
}

export type WorkerAction = keyof WorkerActions
export type WorkerArgs<Key extends WorkerAction> = WorkerActions[Key]['args']
export type WorkerValue<Key extends WorkerAction> = WorkerActions[Key]['value']
export type WorkerRequest = { [Key in WorkerAction]: { id: string; action: Key; args: WorkerArgs<Key> } }[WorkerAction]
export type WorkerReply = { delta: StreamDelta } | { id: string; result: Result<unknown> }
