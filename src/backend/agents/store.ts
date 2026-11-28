import type { MessageImage } from '../../shared/message-images.ts'
import { createHash, randomUUID } from 'node:crypto'
import { chmodSync } from 'node:fs'
import { SqliteSaver } from '@langchain/langgraph-checkpoint-sqlite'
import type {
  AgentMessage,
  Conversation,
  ConversationDetail
} from '../../shared/agent.ts'
import { OrganizationStore } from './organization.ts'
import type { ChatRetention, ConversationLocation } from '../../shared/organization.ts'

export class AgentStore {
  saver: SqliteSaver
  organization: OrganizationStore

  constructor(path: string) {
    this.saver = SqliteSaver.fromConnString(path)
    // Existing profiles can have message triggers that call this function.
    this.saver.db.function('context_hash', { deterministic: true }, (value: unknown) => createHash('sha256').update(String(value ?? '')).digest('hex'))
    chmodSync(path, 0o600)
    this.saver.db.pragma('journal_mode = WAL')
    this.saver.db.transaction(() => {
      const legacy = this.saver.db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'atlas_conversations'"
        )
        .get()

      if (legacy) {
        this.saver.db.exec(
          'ALTER TABLE atlas_conversations RENAME TO conversations; ALTER TABLE atlas_messages RENAME TO messages;'
        )
      }
    })()
    this.saver.db
      .exec(`CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, title TEXT NOT NULL, updatedAt INTEGER NOT NULL, graphId TEXT NOT NULL, recover INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, conversationId TEXT NOT NULL, createdAt INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS message_conversation ON messages(conversationId, createdAt);`)
    const columns = this.saver.db.pragma('table_info(conversations)') as { name: string }[]

    if (!columns.some(column => column.name === 'agentId')) {
      this.saver.db.exec(
        "ALTER TABLE conversations ADD COLUMN agentId TEXT NOT NULL DEFAULT 'atlas'"
      )
    }

    if (!columns.some(column => column.name === 'engine')) {
      this.saver.db.exec(
        "ALTER TABLE conversations ADD COLUMN engine TEXT NOT NULL DEFAULT 'openai'"
      )
    }

    if (!columns.some(column => column.name === 'createdAt')) {
      // Legacy records have no exact creation time. Their earliest saved message
      // is the best available estimate; empty records fall back to updatedAt.
      this.saver.db.transaction(() => this.saver.db.exec(`ALTER TABLE conversations ADD COLUMN createdAt INTEGER NOT NULL DEFAULT 0;
        UPDATE conversations SET createdAt = COALESCE(
          (SELECT MIN(createdAt) FROM messages WHERE conversationId = conversations.id), updatedAt);`))()
    }

    this.saver.db.exec(
      'CREATE INDEX IF NOT EXISTS conversation_agent ON conversations(agentId, updatedAt)'
    )
    this.organization = new OrganizationStore(this.saver.db)

    // Keep the ownership of legacy checkpoints for explicit conversation deletion.
    this.saver.db.exec(`
      CREATE TABLE IF NOT EXISTS conversation_threads (
        graphId TEXT PRIMARY KEY,
        conversationId TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS thread_conversation ON conversation_threads(conversationId);
      INSERT OR IGNORE INTO conversation_threads (graphId, conversationId)
        SELECT graphId, id FROM conversations;
    `)
  }

  list(agentId: string): Conversation[] {
    return this.saver.db
      .prepare(
        `SELECT id, agentId, title, updatedAt, createdAt, sectionId, projectId, retention, expiresAt,
          (SELECT MAX(createdAt) FROM messages WHERE conversationId = conversations.id) AS lastChattedAt
          FROM conversations WHERE agentId = ? ORDER BY updatedAt DESC, rowid DESC`
      )
      .all(agentId) as Conversation[]
  }

  create(agentId: string, location?: Partial<ConversationLocation>, retention: ChatRetention = 'permanent', id: string = randomUUID()): ConversationDetail {
    if (retention !== 'permanent' && retention !== 'temporary') throw new Error('Invalid chat retention.')
    const expiresAt = retention === 'temporary' ? Date.now() + 60 * 60 * 1000 : null
    const conversation = {
      id,
      agentId,
      title: 'New conversation',
      updatedAt: Date.now(),
      createdAt: Date.now(),
      lastChattedAt: null,
      ...this.organization.location(agentId, location, retention),
      retention,
      expiresAt
    }
    const graphId = randomUUID()

    this.saver.db.transaction(() => {
      this.saver.db
        .prepare(
          'INSERT INTO conversations (id, title, updatedAt, createdAt, graphId, recover, agentId, sectionId, projectId, retention, expiresAt) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)'
        )
        .run(conversation.id, conversation.title, conversation.updatedAt, conversation.createdAt, graphId, agentId, conversation.sectionId, conversation.projectId, retention, expiresAt)
      this.saver.db
        .prepare('INSERT INTO conversation_threads (graphId, conversationId) VALUES (?, ?)')
        .run(graphId, conversation.id)
    })()

    return { ...conversation, messages: [] }
  }

  acceptMessage(agentId: string, id: string, messageId: string, text: string, location?: ConversationLocation, images?: MessageImage[]) {
    return this.saver.db.transaction(() => {
      const prior = this.saver.db.prepare('SELECT conversationId, data FROM messages WHERE id = ?').get(messageId) as
        { conversationId: string; data: string } | undefined
      if (prior) {
        const message = JSON.parse(prior.data) as AgentMessage
        if (prior.conversationId !== id || message.role !== 'user' || message.content !== text ||
            JSON.stringify(message.images ?? []) !== JSON.stringify(images ?? [])) {
          throw new Error('This message ID is already in use.')
        }
        return this.get(agentId, id)
      }

      const chat = location ? this.create(agentId, location, 'permanent', id) : this.get(agentId, id)
      this.saveUserMessage(chat, { id: messageId, role: 'user', content: text, images, delivery: 'pending' })
      return this.get(agentId, id)
    })()
  }

  saveUserMessage(chat: ConversationDetail, message: AgentMessage) {
    if (!chat.messages.length && chat.title === 'New conversation') {
      this.saver.db.prepare('UPDATE conversations SET title = ? WHERE id = ?')
        .run((message.content || message.images?.[0]?.name || '').slice(0, 64), chat.id)
    }
    this.saveMessage(chat.id, message)
  }

  touchConversation(agentId: string, id: string, expiresAt: number | null) {
    this.saver.db.prepare('UPDATE conversations SET expiresAt = ? WHERE id = ? AND agentId = ?').run(expiresAt, id, agentId)
  }

  keepConversation(agentId: string, id: string): ConversationDetail {
    const chat = this.get(agentId, id)
    if (chat.retention !== 'temporary') throw new Error('This chat is already permanent.')
    this.saver.db.prepare("UPDATE conversations SET retention = 'permanent', expiresAt = NULL WHERE id = ? AND agentId = ?").run(id, agentId)
    return this.get(agentId, id)
  }

  get(agentId: string, id: string): ConversationDetail {
    const row = this.saver.db
      .prepare(
        `SELECT id, agentId, title, updatedAt, createdAt, sectionId, projectId, retention, expiresAt,
          (SELECT MAX(createdAt) FROM messages WHERE conversationId = conversations.id) AS lastChattedAt
          FROM conversations WHERE id = ? AND agentId = ?`
      )
      .get(id, agentId) as Conversation | undefined

    if (!row) {
      throw new Error('Conversation not found.')
    }

    const rows = this.saver.db
      .prepare('SELECT data FROM messages WHERE conversationId = ? ORDER BY createdAt, rowid')
      .all(id) as { data: string }[]

    return { ...row, messages: rows.map(row => JSON.parse(row.data) as AgentMessage) }
  }

  saveResponseDuration(agentId: string, conversationId: string, messageId: string, durationMs: number) {
    if (!Number.isSafeInteger(durationMs) || durationMs < 0) {
      throw new Error('Invalid response duration.')
    }
    const message = this.get(agentId, conversationId).messages.find(item => item.id === messageId)
    if (!message || message.role !== 'assistant' || message.status !== 'complete') {
      throw new Error('Completed response not found.')
    }
    if (message.responseDurationMs !== undefined) return
    // Update only the message metadata; timing must not reorder conversations.
    this.saver.db.prepare('UPDATE messages SET data = ? WHERE id = ? AND conversationId = ?')
      .run(JSON.stringify({ ...message, responseDurationMs: durationMs }), messageId, conversationId)
  }

  saveMessage(conversationId: string, message: AgentMessage) {
    this.saver.db
      .prepare(
        'INSERT INTO messages VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data'
      )
      .run(message.id, conversationId, Date.now(), JSON.stringify(message))
    this.saver.db
      .prepare('UPDATE conversations SET updatedAt = ? WHERE id = ?')
      .run(Date.now(), conversationId)
  }

  close() {
    this.saver.db.close()
  }

  renameConversation(agentId: string, id: string, title: string) {
    if (typeof title !== 'string' || !title.trim() || title.trim().length > 200) {
      throw new Error('Chat names must contain between 1 and 200 characters.')
    }
    this.get(agentId, id)
    this.saver.db.prepare('UPDATE conversations SET title = ? WHERE id = ? AND agentId = ?')
      .run(title.trim(), id, agentId)
  }

  deleteConversation(agentId: string, id: string) {
    this.saver.db.transaction(() => {
      this.get(agentId, id)
      const tables = this.saver.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('checkpoints', 'writes')")
        .all() as { name: string }[]

      for (const { name } of tables) {
        this.saver.db.prepare(`DELETE FROM ${name} WHERE thread_id IN (
          SELECT graphId FROM conversation_threads WHERE conversationId = ?
        )`).run(id)
      }

      this.deleteLegacyChatRows('?', id)
      this.saver.db.prepare('DELETE FROM messages WHERE conversationId = ?').run(id)
      this.saver.db.prepare('DELETE FROM conversation_threads WHERE conversationId = ?').run(id)
      this.saver.db.prepare('DELETE FROM conversations WHERE id = ? AND agentId = ?').run(id, agentId)
    })()
  }

  deleteProject(agentId: string, projectId: string) {
    this.saver.db.transaction(() => {
      const chats = this.saver.db.prepare('SELECT id FROM conversations WHERE agentId = ? AND projectId = ?').all(agentId, projectId) as { id: string }[]
      for (const { id } of chats) {
        this.deleteConversation(agentId, id)
      }
      this.saver.db.prepare('DELETE FROM projects WHERE id = ? AND agentId = ?').run(projectId, agentId)
    })()
  }

  deleteSection(agentId: string, sectionId: string) {
    this.saver.db.transaction(() => {
      const section = this.saver.db.prepare('SELECT kind FROM sections WHERE id = ? AND agentId = ?').get(sectionId, agentId) as { kind: string } | undefined
      if (!section) throw new Error('Section not found.')
      if (section.kind === 'general') throw new Error('General is the built-in section and cannot be deleted.')
      const projects = this.saver.db.prepare('SELECT id FROM projects WHERE sectionId = ? AND agentId = ?').all(sectionId, agentId) as { id: string }[]
      for (const { id } of projects) {
        this.deleteProject(agentId, id)
      }
      const directChats = this.saver.db.prepare('SELECT id FROM conversations WHERE sectionId = ? AND agentId = ? AND projectId IS NULL').all(sectionId, agentId) as { id: string }[]
      for (const { id } of directChats) {
        this.deleteConversation(agentId, id)
      }
      this.saver.db.prepare('DELETE FROM sections WHERE id = ? AND agentId = ?').run(sectionId, agentId)
    })()
  }

  private deleteLegacyChatRows(conversations: string, id: string) {
    const tables = this.saver.db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('harness_state', 'runs', 'chat_sessions')"
    ).all() as { name: string }[]
    for (const { name } of tables) {
      this.saver.db.prepare(`DELETE FROM ${name} WHERE conversationId IN (${conversations})`).run(id)
    }
  }

  deleteAgent(agentId: string) {
    this.saver.db.transaction(() => {
      this.deleteLegacyChatRows('SELECT id FROM conversations WHERE agentId = ?', agentId)
      // Checkpoint tables exist only on profiles that saved checkpoints.
      const tables = this.saver.db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('checkpoints', 'writes')"
        )
        .all() as { name: string }[]

      for (const { name } of tables) {
        this.saver.db
          .prepare(
            `
          DELETE FROM ${name} WHERE thread_id IN (
            SELECT graphId FROM conversation_threads
            WHERE conversationId IN (SELECT id FROM conversations WHERE agentId = ?)
          )
        `
          )
          .run(agentId)
      }

      this.saver.db
        .prepare(
          `
        DELETE FROM messages
        WHERE conversationId IN (SELECT id FROM conversations WHERE agentId = ?)
      `
        )
        .run(agentId)
      this.saver.db
        .prepare(
          `
        DELETE FROM conversation_threads
        WHERE conversationId IN (SELECT id FROM conversations WHERE agentId = ?)
      `
        )
        .run(agentId)
      this.saver.db.prepare('DELETE FROM conversations WHERE agentId = ?').run(agentId)
      this.saver.db.prepare('DELETE FROM projects WHERE agentId = ?').run(agentId)
      this.saver.db.prepare('DELETE FROM sections WHERE agentId = ?').run(agentId)
    })()
  }
}
