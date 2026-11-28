export type RunPhase = 'compacting' | 'queued' | 'preparing' | 'streaming' | 'tools' | 'approval' |
  'question' | 'reconnecting' | 'stopping' | 'complete' | 'stopped' | 'error' | 'interrupted' | 'not_started'

export interface UserQuestion {
  id: string
  questions: { title: string; options?: string[]; optional?: boolean }[]
}

export function isQuestionOptional(question: UserQuestion['questions'][number]) {
  return Boolean(question.options?.length) || question.optional === true
}

export interface RunSnapshot {
  id: string
  agentId: string
  conversationId: string
  phase: RunPhase
  model: string
  createdAt: number
  startedAt: number | null
  endedAt: number | null
  messageIds: string[]
  queue?: { reason: string; position?: number }
  error?: string
}

export type RunIntent = 'message' | 'continue' | 'pending' | 'accepted'

export function isLiveRun(run: RunSnapshot) {
  return !['complete', 'stopped', 'error', 'interrupted', 'not_started'].includes(run.phase)
}
