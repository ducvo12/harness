import PromptChoices from './PromptChoices'
import type { RunSnapshot } from '../../../../../../../shared/run'
import type { AgentMessage } from '../../../../../../../shared/agent'

export function runLabel(run: RunSnapshot) {
  if (run.phase === 'queued') return `${run.queue?.reason ?? 'Queued'}${run.queue?.position ? ` · position ${run.queue.position}` : ''}`
  return ({ compacting: 'Compacting context', preparing: 'Preparing reply', streaming: 'Responding', tools: 'Using tools', question: 'Waiting for your answer', approval: 'Waiting for your approval',
    reconnecting: 'Reconnecting · one retry', stopping: 'Stopping', complete: 'Finished', stopped: 'Stopped',
    interrupted: 'Interrupted — Granite restarted', not_started: 'Not started — Granite restarted', error: 'Reply could not finish' })[run.phase]
}

export default function RunControls({ run, messages, disabled, onContinue, onRunPending }: {
  run?: RunSnapshot
  messages: AgentMessage[]
  disabled: boolean
  onContinue: () => Promise<void>
  onRunPending: () => Promise<void>
}) {
  // Rendered only while no run is live, so these prompts restart settled work.
  const pending = messages.some(message => message.delivery === 'pending')
  const interrupted = [...messages].reverse().find(message => message.role === 'assistant')?.interrupted
  if (!pending && !interrupted) return null
  const runError = run?.error && !messages.some(message => message.runId === run.id && message.error === run.error)
    ? run.error : undefined
  return <div className="run-status-bar run-status-prompt" role="status" aria-live="polite">
    <span>{run ? runLabel(run) : pending ? 'Messages pending' : 'Reply interrupted'}{runError && <span role="alert"> · {runError}</span>}{pending ? ' · messages awaiting an explicit restart' : ''}</span>
    <div className="run-status-actions">
      <PromptChoices key={pending ? 'pending' : 'interrupted'} label={pending ? 'Pending messages' : 'Interrupted reply'} autoFocus={false} disabled={disabled}
        options={pending ? ['Run pending messages'] : ['Continue']}
        onChoose={() => { void (pending ? onRunPending() : onContinue()) }} />
    </div>
  </div>
}
