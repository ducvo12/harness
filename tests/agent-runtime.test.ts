import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentRuntime } from '../src/backend/agents/runtime.ts'
import type { StreamDelta } from '../src/shared/chat.ts'

test('workspace viewing rejects traversal and links', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'atlas-boundary-'))
  await mkdir(join(dir, 'agents', 'atlas'), { recursive: true })
  const atlas = await AgentRuntime.open(dir)
  const workspace = await atlas.registry.workspace('atlas')

  try {
    assert.match(await atlas.read('atlas', '/identity.md'), /Atlas/)
    assert.ok((await atlas.entries('atlas', '/')).some(file => file.path === '/notes/'))
    await atlas.saveMarkdown('atlas', '/notes/hello.md', 'inside', null)
    await writeFile(join(dir, 'outside.md'), 'outside-secret')
    await symlink(dir, join(workspace.root, 'escape'))
    await symlink(join(workspace.root, 'identity.md'), join(workspace.root, 'alias.md'))

    await assert.rejects(atlas.read('atlas', '/../outside.md'), /inside this agent’s workspace/)
    for (const path of ['/escape/outside.md', '/alias.md']) {
      await assert.rejects(atlas.read('atlas', path), /Symbolic links/)
    }

    assert.ok(!(await atlas.entries('atlas', '/')).some(file => /escape|alias/.test(file.path)))
  } finally {
    atlas.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('workspace viewing refuses files over the byte limit', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'granite-workspace-size-'))
  const runtime = await AgentRuntime.open(directory)

  try {
    const agent = await runtime.createAgent('Reader')
    const workspace = await runtime.registry.workspace(agent.id)
    await writeFile(join(workspace.root, 'notes', 'oversized.md'), 'x'.repeat(1_000_001))

    await assert.rejects(runtime.read(agent.id, '/notes/oversized.md'), /1 MB workspace viewer limit/)
  } finally {
    runtime.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('workspace first send atomically records a message before model setup and can be retried by ID', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'granite-accept-message-'))
  const runtime = await AgentRuntime.open(directory)

  try {
    const agent = await runtime.createAgent('Writer')
    const location = { sectionId: runtime.store.organization.ensureGeneral(agent.id).id, projectId: null }
    await assert.rejects(runtime.acceptMessage(agent.id, 'bad-chat', 'first', 'Failed destination', {
      ...location, sectionId: 'missing'
    }))
    assert.deepEqual(runtime.store.list(agent.id), [])

    const saved = await runtime.acceptMessage(agent.id, 'new-chat', 'first', 'Keep this message', location)
    assert.equal(saved.id, 'new-chat')
    assert.deepEqual(saved.messages, [{ id: 'first', role: 'user', content: 'Keep this message', delivery: 'pending' }])
    const repeated = await runtime.acceptMessage(agent.id, saved.id, 'first', 'Keep this message', location)
    assert.deepEqual(repeated.messages, saved.messages)
    await assert.rejects(runtime.acceptMessage(agent.id, saved.id, 'first', 'Different text'), /already in use/)
    assert.equal(runtime.store.list(agent.id).length, 1)
  } finally {
    runtime.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('a disconnected run saves the accepted message and an assistant error across reopen', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'granite-disconnected-run-'))
  let runtime = await AgentRuntime.open(directory)

  try {
    const agent = await runtime.createAgent('Writer')
    const chat = await runtime.createConversation(agent.id)
    await runtime.acceptMessage(agent.id, chat.id, 'question', 'Keep this message')
    const legacyRun = JSON.stringify({ phase: 'streaming' })
    runtime.store.saver.db.exec('CREATE TABLE runs (id TEXT PRIMARY KEY, conversationId TEXT NOT NULL, data TEXT NOT NULL)')
    runtime.store.saver.db.prepare('INSERT INTO runs VALUES (?, ?, ?)').run('legacy', chat.id, legacyRun)
    const deltas: StreamDelta[] = []

    assert.throws(() => runtime.run('invalid', agent.id, chat.id, '', delta => deltas.push(delta), 'accepted', 'missing'),
      /no longer waiting/)
    assert.throws(() => runtime.run('reply', agent.id, chat.id, '', delta => deltas.push(delta), 'accepted', 'question'),
      { message: 'No agent connected yet.' })

    assert.throws(() => runtime.run('reply', agent.id, chat.id, '', delta => deltas.push(delta), 'accepted', 'question'),
      /already been accepted/)

    const saved = runtime.store.get(agent.id, chat.id)
    assert.equal(saved.messages[0].delivery, 'processed')
    assert.deepEqual(saved.messages.map(({ role, content, status, error }) => ({ role, content, status, error })), [
      { role: 'user', content: 'Keep this message', status: undefined, error: undefined },
      { role: 'assistant', content: '', status: 'error', error: 'No agent connected yet.' }
    ])
    assert.equal(deltas.length, 1)
    assert.equal(deltas[0].requestId, 'reply')
    assert.equal(deltas[0].run?.phase, 'error')
    assert.equal(deltas[0].run?.error, 'No agent connected yet.')
    assert.deepEqual(deltas[0].messages, saved.messages)

    runtime.close()
    runtime = await AgentRuntime.open(directory)
    assert.deepEqual(runtime.store.get(agent.id, chat.id).messages, saved.messages)
    assert.deepEqual(runtime.store.saver.db.prepare('SELECT data FROM runs').all(), [{ data: legacyRun }])
  } finally {
    runtime.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('disconnected direct sends and explicit pending restarts settle their input', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'granite-disconnected-input-'))
  const runtime = await AgentRuntime.open(directory)

  try {
    const agent = await runtime.createAgent('Writer')
    const chat = await runtime.createConversation(agent.id)
    const error = { message: 'No agent connected yet.' }

    assert.throws(() => runtime.run('direct', agent.id, chat.id, 'Direct send', () => {}), error)
    assert.equal(runtime.store.get(agent.id, chat.id).messages[0].delivery, 'processed')

    await runtime.acceptMessage(agent.id, chat.id, 'pending-message', 'Accepted before a restart')
    assert.throws(() => runtime.run('restart', agent.id, chat.id, '', () => {}, 'pending'), error)
    const pendingMessage = runtime.store.get(agent.id, chat.id).messages.find(message => message.id === 'pending-message')
    assert.equal(pendingMessage?.delivery, 'processed')
  } finally {
    runtime.close()
    await rm(directory, { recursive: true, force: true })
  }
})
