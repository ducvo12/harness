import { createContext, useContext, type RefObject } from 'react'
import type { Agent, Conversation } from '../../../../../../shared/agent'
import type { Result } from '../../../../../../shared/chat'
import type { useChatDrafts } from '../../../../app/useChatDrafts'
import type { useWorkspaceChats } from '../../../../app/useWorkspaceChats'
import type { ReadingPosition } from './transcript/Transcript'

interface ChatState {
  agents?: Result<Agent[]>
  chatDrafts: Pick<ReturnType<typeof useChatDrafts>, 'drafts' | 'get' | 'patch' | 'checkpoint' | 'clear'>
  chatSession: Pick<ReturnType<typeof useWorkspaceChats>, 'chats' | 'load' | 'submit' | 'setError'>
  showSavedChat: (saved: Conversation) => void
  positions: RefObject<Map<string, ReadingPosition>>
}

export const ChatContext = createContext<ChatState | undefined>(undefined)

export function useChatContext() {
  const context = useContext(ChatContext)
  if (!context) throw new Error('Chat views require a chat context.')
  return context
}
