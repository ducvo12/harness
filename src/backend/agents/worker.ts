import { AgentRuntime } from './runtime.ts'
import type { StreamDelta } from '../../shared/chat.ts'
import type { WorkerRequest } from '../../shared/ipc.ts'

const port = process.parentPort!

let runtime: Promise<AgentRuntime> | undefined

const unscoped = new Set(['init', 'shutdown', 'agents:list', 'agents:create', 'stop', 'run'])

port.on('message', async ({ data }: { data: WorkerRequest }) => {
  const { id, action, args } = data

  try {
    if (action === 'init') {
      runtime = AgentRuntime.open(args[0])
    }

    const agent = await runtime

    if (!agent) {
      throw new Error('Agents are not ready.')
    }

    let value: unknown
    if (!unscoped.has(action)) agent.deletions.assertAvailable(args[0] as string)

    switch (action) {
      case 'init':
        value = true
        break
      case 'organization:createRepository':
        value = await agent.createRepository(...args)
        break
      case 'shutdown':
        agent.close()
        value = true
        break
      case 'agents:list':
        value = await agent.registry.list()
        break
      case 'agents:create':
        value = await agent.createAgent(...args)
        break
      case 'agents:delete':
        value = await agent.deleteAgent(...args)
        break
      case 'agents:saveIdentity':
        value = await agent.saveIdentity(...args)
        break
      case 'list':
        await agent.registry.get(args[0])
        value = agent.store.list(...args)
        break
      case 'acceptMessage':
        value = await agent.acceptMessage(...args)
        break
      case 'create':
        value = await agent.createConversation(...args)
        break
      case 'keep':
        value = await agent.keepConversation(...args)
        break
      case 'move':
        value = await agent.moveConversation(...args)
        break
      case 'organization:get':
        value = await agent.organization(...args)
        break
      case 'organization:createSection':
        value = await agent.createSection(...args)
        break
      case 'organization:renameSection':
        value = await agent.renameSection(...args)
        break
      case 'organization:deleteSection':
        value = await agent.deleteSection(...args)
        break
      case 'organization:shareSection':
        value = await agent.shareSection(...args)
        break
      case 'organization:createProject':
        value = await agent.createProject(...args)
        break
      case 'organization:renameProject':
        value = await agent.renameProject(...args)
        break
      case 'organization:deleteProject':
        value = await agent.deleteProject(...args)
        break
      case 'organization:attachRepository':
        value = await agent.attachRepository(...args)
        break
      case 'organization:relinkProject':
        value = await agent.relinkProject(...args)
        break
      case 'rename':
        value = await agent.renameConversation(...args)
        break
      case 'delete':
        value = await agent.deleteConversation(...args)
        break
      case 'get':
        value = agent.store.get(...args)
        break
      case 'responseDuration':
        value = agent.store.saveResponseDuration(...args)
        break
      case 'entries':
        value = await agent.entries(...args)
        break
      case 'read':
        value = await agent.read(...args)
        break
      case 'workspace:save':
        value = await agent.saveMarkdown(...args)
        break
      case 'workspace:renameNote':
        value = await agent.renameNote(...args)
        break
      case 'stop':
        break
      case 'run': {
        const [requestId, agentId, conversationId, , text, intent, messageId, images] = args
        value = agent.run(requestId, agentId, conversationId, text,
          (delta: StreamDelta) => port.postMessage({ delta }), intent, messageId, images)
        break
      }
      default:
        throw new Error('Unknown agent request.')
    }

    port.postMessage({ id, result: { ok: true, value } })
  } catch (error) {
    const fileError = action === 'read' ? (error as NodeJS.ErrnoException)?.code : undefined
    const code = fileError === 'ENOENT' || fileError === 'ENOTDIR' ? 'not_found' : undefined
    port.postMessage({
      id,
      result: { ok: false, error: error instanceof Error ? error.message : 'Agent request failed.', ...(code && { code }) }
    })
  }
})
