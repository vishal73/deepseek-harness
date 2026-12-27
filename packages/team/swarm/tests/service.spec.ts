import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { createTestAgent, mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { LlmAdapter, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionQueryEngine from '@deepseek-ai/dsh-session-query'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import SubagentService from '@deepseek-ai/dsh-subagent'
import * as SubagentFork from '@deepseek-ai/dsh-subagent-fork-in-process'
import * as SubagentSpawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import SwarmService, { SwarmError } from '../src/index.ts'

const roots: string[] = []
const contexts: Context[] = []
const prevDshHome = process.env['DSH_HOME']

class StubSessionQuery extends SessionQueryEngine {
  override searchSessions(): Promise<never> {
    return Promise.reject(new SwarmError('not used in test', 'SWARM_INVALID_ARGS'))
  }

  override searchEvents(): Promise<never> {
    return Promise.reject(new SwarmError('not used in test', 'SWARM_INVALID_ARGS'))
  }
}

class StubWorkingDirectory extends Service {
  private readonly dirs = new WeakMap<Session, string>()

  constructor(ctx: Context, private readonly defaultDir: string) {
    super(ctx, 'workingDirectory')
  }

  get(session: Session): string {
    return this.dirs.get(session) ?? session.header.cwd ?? this.defaultDir
  }

  async ensure(agent: Agent, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted()
    return this.get(agent.session)
  }

  async set(agent: Agent, path: string, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted()
    this.dirs.set(agent.session, path)
    return path
  }
}

class QuietReplyAdapter extends LlmAdapter {
  override async *stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'acknowledged' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'acknowledged' } }
    yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

afterEach(async () => {
  vi.restoreAllMocks()
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
  if (prevDshHome === undefined) delete process.env['DSH_HOME']
  else process.env['DSH_HOME'] = prevDshHome
})

async function createSwarmRuntime() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-swarm-test-'))
  roots.push(root)
  process.env['DSH_HOME'] = join(root, 'home')

  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(StubWorkingDirectory, root)
  await ctx.plugin(JsonlSessionPersistence, { root: join(root, 'sessions'), compression: 'none' })
  await ctx.plugin(StubSessionQuery)
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root: join(root, 'storage') })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  await ctx.plugin(SubagentService)
  await ctx.plugin(SubagentSpawn, { providerName: 'spawn' })
  await ctx.plugin(SubagentFork, { providerName: 'fork' })
  await ctx.plugin(SwarmService, { autoMonitorDefault: false })

  ctx.llm.registerAdapter(['mock'], new QuietReplyAdapter())
  const coordinator = await createTestAgent(
    ctx,
    brandString<SessionId>('swarm-coord-1'),
    { provider: 'mock', model: 'mock' },
  )
  return { ctx, coordinator, root }
}

describe('SwarmService live runtime integration', () => {
  it('activates, spawns workers, routes channels & mentions, wakes waiters, writes plan.json, and kills cleanly', async () => {
    const { ctx, coordinator } = await createSwarmRuntime()

    // Inactive before activation.
    expect(ctx.swarm.isActive(coordinator)).toBe(false)
    expect(await ctx.swarm.getSnapshot(coordinator.session)).toBeNull()

    // Activate & set title.
    const activated = await ctx.swarm.activate(coordinator, { title: 'Initial Swarm' })
    expect(activated.active).toBe(true)
    expect(activated.title).toBe('Initial Swarm')
    expect(ctx.swarm.isActive(coordinator)).toBe(true)

    const titled = await ctx.swarm.setTitle(coordinator, 'Parser Overhaul')
    expect(titled.title).toBe('Parser Overhaul')

    // Channels: create, reject duplicate, reject @#main.
    const createdCh = await ctx.swarm.channelOp(coordinator, {
      op: 'create',
      channel: 'parser',
      topic: 'Parser workstream',
    })
    expect(createdCh.channels.map(c => c.name)).toContain('parser')

    await expect(ctx.swarm.postMessage(coordinator, {
      text: '@#main hello everyone',
    })).rejects.toThrow(/@#main is refused/u)

    // Add a real spawned worker into #parser.
    const added = await ctx.swarm.addWorkers(coordinator, {
      name: 'parser',
      brief: 'Implement tokenizer fixes',
      channels: ['parser'],
    })
    expect(added.added).toHaveLength(1)
    expect(added.added[0]?.name).toBe('parser')
    expect(added.briefSeqs).toEqual([1])

    const workerSessionId = added.added[0]!.sessionId
    await vi.waitFor(() => {
      const worker = ctx.agents.get(workerSessionId)
      expect(worker).toBeDefined()
      expect(worker?.status).toBe('idle')
    }, { timeout: 5_000 })

    const workerAgent = ctx.agents.get(workerSessionId)!
    expect(ctx.swarm.isActive(workerAgent)).toBe(true)

    // Park coordinator via waitForBoard and wake it immediately with worker @coordinator post.
    const waitController = new AbortController()
    const waitPromise = ctx.swarm.waitForBoard(coordinator, {
      since: 1,
      mentionsOnly: true,
      timeoutMs: 10_000,
    }, waitController.signal)

    const workerPost = await ctx.swarm.postMessage(workerAgent, {
      text: '@coordinator [done] tokenizer fixes ready',
    })
    expect(workerPost.seq).toBe(2)
    expect(workerPost.channel).toBe('parser')
    expect(workerPost.isDone).toBe(true)

    const woken = await waitPromise
    expect(woken.timedOut).toBe(false)
    expect(woken.messages.map(m => m.seq)).toEqual([2])

    // Monitor status table reflects read cursors and lastPostSeq.
    const table = ctx.swarm.statusTable(coordinator)
    expect(table.headSeq).toBe(2)
    expect(table.killedCount).toBe(0)
    expect(table.members.find(m => m.name === 'parser')?.lastPostSeq).toBe(2)

    // Update Overview plan and confirm atomic plan.json write on disk.
    const plan = await ctx.swarm.updatePlan(coordinator, {
      goal: { title: 'Overhaul parser', line: 'Clean lexer and parser pipeline.' },
      tasks: { parser: 'Tokenizer fixes' },
      threads: [{ id: 't-parser', title: 'Parser', goal: 'All parser specs pass', tasks: ['parser'] }],
    })
    expect(plan.goal.title).toBe('Overhaul parser')
    const planPath = ctx.swarm.planFilePath(coordinator.id)
    expect(existsSync(planPath)).toBe(true)
    expect(JSON.parse(readFileSync(planPath, 'utf8'))).toMatchObject({
      goal: { title: 'Overhaul parser' },
    })

    // Remote stream `follow` emits live snapshot and reacts to user posts & watchdog toggle.
    const followController = new AbortController()
    const iterator = ctx.swarm.follow(coordinator.session, followController.signal)[Symbol.asyncIterator]()
    const first = await iterator.next()
    expect(first.done).toBe(false)
    if (!first.done) expect(first.value?.headSeq).toBe(2)

    const userPost = await ctx.swarm.postUserMessage(coordinator, '@parser thanks!', 'parser')
    expect(userPost.author).toBe('user')
    const second = await iterator.next()
    expect(second.done).toBe(false)
    if (!second.done) expect(second.value?.headSeq).toBe(3)

    const toggled = await ctx.swarm.toggleAutoMonitor(coordinator, true)
    expect(toggled.autoMonitor).toBe(true)
    followController.abort()
    await iterator.next()

    // Kill worker permanently and verify name cannot be reused.
    const killed = await ctx.swarm.killWorkers(coordinator, 'parser')
    expect(killed).toEqual(['parser'])

    await expect(ctx.swarm.addWorkers(coordinator, {
      name: 'parser',
      brief: 'Try reusing killed name',
    })).rejects.toThrow(/already used/u)

    const finalSnap = await ctx.swarm.getSnapshot(coordinator.session)
    expect(finalSnap?.members.find(m => m.name === 'parser')?.state).toBe('killed')
  })
})
