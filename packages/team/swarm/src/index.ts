/**
 * Shared-message-board Swarm orchestration service, channels, isolated workspaces,
 * stall watchdog, `plan.json` sync, screenshot timeline, and Typert Remote stream.
 * @module @deepseek-ai/dsh-swarm
 */

import { createHash } from 'node:crypto'
import { existsSync, statSync, watch, type FSWatcher } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, relative, resolve as resolvePath } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { brandString } from '@deepseek-ai/dsh-brand'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm/types'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import type { SubagentActivation } from '@deepseek-ai/dsh-subagent'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-working-directory'
import { SwarmError } from './error.ts'
import {
  COORDINATOR_NAME,
  hasDoneTag,
  hasStallTag,
  MAIN_CHANNEL,
  memberMatchesMention,
  normalizeChannelName,
  parseMentions,
  parseScreenshotLines,
  toSubagentName,
  validateWorkerName,
} from './mentions.ts'
import {
  parseSwarmPlan,
  readPlanFileIfPresent,
  resolvePlanFilePath,
  swarmDomain,
  writePlanFile,
  type StoredSwarmChannel,
  type StoredSwarmMember,
  type SwarmPlanInput,
  type SwarmRecord,
} from './storage.ts'
import type {
  Config,
  SwarmAddRequest,
  SwarmAddResult,
  SwarmBoardMessage,
  SwarmChannel,
  SwarmChannelRequest,
  SwarmMember,
  SwarmMemberState,
  SwarmModelOption,
  SwarmModelRef,
  SwarmPlan,
  SwarmPostRequest,
  SwarmReadBoardRequest,
  SwarmReadBoardResult,
  SwarmScreenshot,
  SwarmScreenshotId,
  SwarmScreenshotPayload,
  SwarmSnapshot,
  SwarmStatusRow,
  SwarmStatusTable,
  SwarmSwitchModelRequest,
  SwarmWaitPark,
  SwarmWaitRequest,
  SwarmWaitResult,
} from './types.ts'
import { SwarmId } from './types.ts'
import { SwarmWatchdog, type StallDiagnosis, type WatchdogSwarmView } from './watchdog.ts'
import { cleanupWorkerWorkspace, prepareWorkerWorkspace } from './workspaces.ts'

export { SwarmError } from './error.ts'
export type { SwarmErrorCode } from './error.ts'
export type * from './types.ts'
export type { SwarmPlanInput } from './storage.ts'

/** Durable attribution for board wakeups delivered into an Agent inbox. */
export interface SwarmBoardMessageSource {
  readonly kind: 'swarm-board'
  readonly form: 'relay'
  readonly seq: number
  readonly channel: string
  readonly author: string
}

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'swarm-board': SwarmBoardMessageSource
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Shared-message-board Swarm orchestration service. */
    swarm: SwarmService
  }

  interface Events {
    /**
     * Emitted whenever a Swarm activates, updates its roster/channels/plan, or receives a board post.
     * @param rootSessionId - coordinator root Session id.
     * @mode emit
     */
    'swarm/changed'(rootSessionId: SessionId): void
  }
}

const DEFAULT_MAX_WORKERS = 16
const DEFAULT_MAX_DEPTH = 4
const DEFAULT_WAIT_TIMEOUT_MS = 300_000
const MAX_WAIT_TIMEOUT_MS = 1_800_000
const DEFAULT_STALL_CHECK_INTERVAL_MS = 180_000
const MAX_SCREENSHOT_BYTES = 20 * 1024 * 1024

interface PendingWaiter {
  readonly rootSessionId: SessionId
  readonly memberName: string
  readonly park: SwarmWaitPark
  readonly resolve: (result: SwarmWaitResult) => void
  readonly timer: ReturnType<typeof setTimeout>
  readonly cleanupAbort: () => void
}

interface FollowerSlot {
  notify: () => void
}

interface ModelSelectionLike {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: ReasoningEffortId | undefined
}

function normalizeModelRef(selection: ModelSelectionLike | null | undefined): SwarmModelRef | undefined {
  if (selection === null || selection === undefined) return undefined
  return {
    provider: selection.provider,
    model: selection.model,
    ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
  }
}

function isPathInside(candidate: string, allowedRoot: string): boolean {
  const resolvedCandidate = resolvePath(candidate)
  const resolvedRoot = resolvePath(allowedRoot)
  const rel = relative(resolvedRoot, resolvedCandidate)
  return rel === '' || (!rel.startsWith('..') && !resolvePath(rel).startsWith(resolvedCandidate + '/'))
}

function openBoardMarker(rootSessionId: SessionId): string {
  return `[Open Swarm Board](dsh-swarm://${encodeURIComponent(rootSessionId)})`
}

function formatBoardWakeup(message: SwarmBoardMessage): string {
  const channelPrefix = message.channel === MAIN_CHANNEL ? '' : ` [#${message.channel}]`
  return `[swarm board #${String(message.seq)}${channelPrefix} from ${message.author}]\n${message.text}`
}

/** Shared-message-board Swarm runtime service and Typert Remote controller. */
export class SwarmService extends TypertRemoteService {
  static inject = ['agents', 'sessions', 'storageDomain', 'subagents', 'workingDirectory', 'llm']

  static Config = z.object({
    maxWorkers: z.number().step(1).min(1).max(64).default(DEFAULT_MAX_WORKERS),
    maxDepth: z.number().step(1).min(1).max(8).default(DEFAULT_MAX_DEPTH),
    defaultWaitTimeoutMs: z.number().step(1).min(5_000).max(MAX_WAIT_TIMEOUT_MS).default(DEFAULT_WAIT_TIMEOUT_MS),
    stallCheckIntervalMs: z.number().step(1).min(10_000).max(3_600_000).default(DEFAULT_STALL_CHECK_INTERVAL_MS),
    autoMonitorDefault: z.boolean().default(true),
  })

  private readonly maxWorkers: number
  private readonly maxDepth: number
  private readonly defaultWaitTimeoutMs: number
  private readonly stallCheckIntervalMs: number
  private readonly autoMonitorDefault: boolean
  private domain: Domain<typeof swarmDomain> | undefined
  private readonly records = new Map<SessionId, SwarmRecord>()
  private readonly sessionToRoot = new Map<SessionId, SessionId>()
  private readonly liveActivations = new Map<SessionId, SubagentActivation>()
  private readonly pausedAgents = new Set<SessionId>()
  private readonly waiters = new Map<string, Set<PendingWaiter>>()
  private readonly followers = new Map<SessionId, Set<FollowerSlot>>()
  private readonly planWatchers = new Map<SessionId, FSWatcher>()
  private readonly writeQueues = new Map<SessionId, Promise<void>>()
  private watchdog: SwarmWatchdog | undefined

  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'swarm')
    this.maxWorkers = config.maxWorkers ?? DEFAULT_MAX_WORKERS
    this.maxDepth = config.maxDepth ?? DEFAULT_MAX_DEPTH
    this.defaultWaitTimeoutMs = config.defaultWaitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS
    this.stallCheckIntervalMs = config.stallCheckIntervalMs ?? DEFAULT_STALL_CHECK_INTERVAL_MS
    this.autoMonitorDefault = config.autoMonitorDefault ?? true
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.ctx
    const domain = await ctx.storageDomain.open(swarmDomain)
    this.domain = domain
    const table = domain.table('swarms')
    for (const [, record] of table.entries()) {
      this.records.set(record.rootSessionId, record)
      for (const member of record.members) {
        this.sessionToRoot.set(member.sessionId, record.rootSessionId)
      }
    }

    this.watchdog = new SwarmWatchdog(
      this.stallCheckIntervalMs,
      rootSessionId => this.buildWatchdogView(rootSessionId),
      async (rootSessionId, diagnosis) => {
        await this.postSystemStall(rootSessionId, diagnosis)
      },
    )

    ctx.on('agent/status', ({ agent }) => {
      const rootId = this.resolveRootIdBySession(agent.id)
      if (rootId === undefined) return
      const record = this.records.get(rootId)
      if (record === undefined) return
      const member = record.members.find(entry => entry.sessionId === agent.id)
      if (member !== undefined) {
        const currentModel = normalizeModelRef(agent.model.current())
        const modelChanged = currentModel !== undefined && (
          member.model === undefined
          || member.model.provider !== currentModel.provider
          || member.model.model !== currentModel.model
          || member.model.reasoningEffort !== currentModel.reasoningEffort
        )
        if (modelChanged) {
          this.updateRecordInMemory(rootId, current => ({
            ...current,
            members: current.members.map(item =>
              item.sessionId === agent.id ? { ...item, model: currentModel } : item,
            ),
            updatedAt: Date.now(),
          }))
        }
      }
      this.notify(rootId)
      if (agent.status === 'idle') this.watchdog?.poke(rootId)
    })

    ctx.on('agent/paused', ({ agent }) => {
      this.pausedAgents.add(agent.id)
      const rootId = this.resolveRootIdBySession(agent.id)
      if (rootId !== undefined) this.notify(rootId)
    })

    ctx.on('agent/resumed', ({ agent }) => {
      this.pausedAgents.delete(agent.id)
      const rootId = this.resolveRootIdBySession(agent.id)
      if (rootId !== undefined) this.notify(rootId)
    })

    ctx.on('agent/error', ({ agent, error }) => {
      const rootId = this.resolveRootIdBySession(agent.id)
      if (rootId === undefined) return
      const message = error instanceof Error ? error.message : String(error)
      void this.mutateRecord(rootId, current => ({
        ...current,
        members: current.members.map(member =>
          member.sessionId === agent.id ? { ...member, lastError: message } : member,
        ),
        updatedAt: Date.now(),
      }))
    })

    ctx.on('agent/disposed', ({ agent }) => {
      this.pausedAgents.delete(agent.id)
      this.liveActivations.delete(agent.id)
      const rootId = this.resolveRootIdBySession(agent.id)
      if (rootId !== undefined) {
        this.cancelWaitersForSession(rootId, agent.id)
        this.notify(rootId)
      }
    })

    ctx.on('subagent/end', ({ id }) => {
      this.liveActivations.delete(id)
      const rootId = this.resolveRootIdBySession(id)
      if (rootId !== undefined) {
        this.notify(rootId)
        this.watchdog?.poke(rootId)
      }
    })

    ctx.effect(() => async () => {
      this.watchdog?.dispose()
      this.watchdog = undefined
      for (const watcher of this.planWatchers.values()) watcher.close()
      this.planWatchers.clear()
      for (const group of this.waiters.values()) {
        for (const waiter of group) {
          clearTimeout(waiter.timer)
          waiter.cleanupAbort()
          waiter.resolve({ timedOut: true, headSeq: 0, messages: [] })
        }
      }
      this.waiters.clear()
      for (const slots of this.followers.values()) {
        for (const slot of slots) slot.notify()
      }
      this.followers.clear()
      await domain.close()
      if (this.domain === domain) this.domain = undefined
    }, 'swarm: lifecycle')
  }

  /**
   * Check whether a Session or Agent belongs to an active Swarm (as coordinator or worker).
   * @param target - live Agent or SessionId.
   * @returns true when the target's tree has an active Swarm.
   */
  isActive(target: Agent | SessionId): boolean {
    const rootId = typeof target === 'string' ? this.resolveRootIdBySession(target) : this.resolveRootIdForAgent(target)
    if (rootId === undefined) return false
    return this.records.get(rootId)?.active === true
  }

  /**
   * Check whether a Session has any workers spawned yet (determines when board tools activate).
   * @param target - live Agent or SessionId.
   * @returns true when at least one worker exists or the caller is a swarm worker.
   */
  hasBoardAccess(target: Agent): boolean {
    const rootId = this.resolveRootIdForAgent(target)
    if (rootId === undefined) return false
    const record = this.records.get(rootId)
    if (record === undefined || !record.active) return false
    if (target.id !== rootId) return true
    return record.members.some(member => member.role !== 'coordinator') || record.headSeq > 0
  }

  /**
   * Look up the Swarm roster entry for a live Agent, if it belongs to a Swarm.
   * @param agent - live Agent to inspect.
   * @returns member record and root SessionId, or undefined if not in a Swarm.
   */
  getMemberForAgent(agent: Agent): {
    readonly rootSessionId: SessionId
    readonly member: SwarmMember
    readonly planPath: string
    readonly title: string
  } | undefined {
    const rootId = this.resolveRootIdForAgent(agent)
    if (rootId === undefined) return undefined
    const record = this.records.get(rootId)
    if (record === undefined || !record.active) return undefined
    const snapshot = this.toSnapshot(record)
    const member = snapshot.members.find(entry => entry.sessionId === agent.id)
    if (member === undefined) return undefined
    return {
      rootSessionId: rootId,
      member,
      planPath: snapshot.planPath,
      title: snapshot.title,
    }
  }

  /**
   * Return the canonical on-disk `plan.json` path for a coordinator root Session.
   * @param rootSessionId - coordinator root Session id.
   * @returns absolute path to `plan.json`.
   */
  planFilePath(rootSessionId: SessionId): string {
    return resolvePlanFilePath(rootSessionId)
  }

  /**
   * Activate Swarm mode on a root coordinator Agent (idempotent if already active).
   * @param agent - exact live root Agent.
   * @param options - optional initial title or autoMonitor override.
   * @returns live Swarm snapshot.
   */
  async activate(agent: Agent, options?: { readonly title?: string; readonly autoMonitor?: boolean }): Promise<SwarmSnapshot> {
    const root = this.ctx.subagents.rootOf(agent)
    if (root !== agent) {
      throw new SwarmError('Swarm mode can only be started from a root coordinator session', 'SWARM_UNAUTHORIZED')
    }
    const existing = this.records.get(root.id)
    const now = Date.now()
    const cwd = this.ctx.workingDirectory.get(root.session) || process.cwd()
    const model = normalizeModelRef(root.model.current())

    if (existing !== undefined) {
      const updated = await this.mutateRecord(root.id, current => ({
        ...current,
        active: true,
        title: options?.title?.trim() ? options.title.trim() : current.title,
        autoMonitor: options?.autoMonitor ?? current.autoMonitor,
        members: current.members.map((member) => {
          if (member.role !== 'coordinator') return member
          if (model === undefined) return { ...member, workspacePath: cwd }
          return { ...member, workspacePath: cwd, model }
        }),
        updatedAt: now,
      }))
      this.ensurePlanWatcher(root.id)
      this.watchdog?.poke(root.id)
      return this.toSnapshot(updated)
    }

    const planPath = resolvePlanFilePath(root.id)
    const diskPlan = readPlanFileIfPresent(planPath)
    const initial: SwarmRecord = {
      id: SwarmId(root.id),
      rootSessionId: root.id,
      title: options?.title?.trim() || 'Untitled swarm',
      active: true,
      autoMonitor: options?.autoMonitor ?? this.autoMonitorDefault,
      headSeq: 0,
      channels: [
        {
          name: MAIN_CHANNEL,
          topic: 'Swarm-wide decisions, handoffs, and final results',
          createdBy: COORDINATOR_NAME,
          createdAt: now,
          archived: false,
        },
      ],
      members: [
        {
          name: COORDINATOR_NAME,
          role: 'coordinator',
          sessionId: root.id,
          killed: false,
          workspace: 'inherit',
          workspacePath: cwd,
          channels: [],
          ...(model === undefined ? {} : { model }),
          readSeq: 0,
          createdAt: now,
        },
      ],
      messages: [],
      ...(diskPlan === undefined ? {} : { plan: diskPlan }),
      createdAt: now,
      updatedAt: now,
    }
    await this.saveRecord(initial)
    this.sessionToRoot.set(root.id, root.id)
    this.ensurePlanWatcher(root.id)
    this.notify(root.id)
    return this.toSnapshot(initial)
  }

  /**
   * Set the Swarm's display title (coordinator-only).
   * @param caller - calling coordinator Agent.
   * @param title - concise swarm title.
   * @returns updated Swarm snapshot.
   */
  async setTitle(caller: Agent, title: string): Promise<SwarmSnapshot> {
    const { rootId, member } = this.requireCallerMember(caller)
    if (member.role !== 'coordinator') {
      throw new SwarmError('Only the coordinator can set the swarm title', 'SWARM_UNAUTHORIZED')
    }
    const clean = title.trim()
    if (clean === '') throw new SwarmError('Swarm title must be non-empty', 'SWARM_INVALID_ARGS')
    const updated = await this.mutateRecord(rootId, current => ({
      ...current,
      title: clean.slice(0, 160),
      updatedAt: Date.now(),
    }))
    return this.toSnapshot(updated)
  }

  /**
   * Return the full live Swarm snapshot for a member.
   * @param caller - calling coordinator or worker Agent.
   * @returns live Swarm snapshot with openBoard marker.
   */
  status(caller: Agent): SwarmSnapshot & { readonly openBoard: string } {
    const { rootId } = this.requireCallerMember(caller)
    this.syncPlanFromDisk(rootId)
    const record = this.requireRecord(rootId)
    return {
      ...this.toSnapshot(record),
      openBoard: openBoardMarker(rootId),
    }
  }

  /**
   * Return the compact monitor-oriented status table (`read_board{status: true}`).
   * @param caller - calling Swarm member.
   * @returns live status rows plus killed member count.
   */
  statusTable(caller: Agent): SwarmStatusTable {
    const { rootId } = this.requireCallerMember(caller)
    const snapshot = this.toSnapshot(this.requireRecord(rootId))
    let killedCount = 0
    const rows: SwarmStatusRow[] = []
    for (const member of snapshot.members) {
      if (member.state === 'killed') {
        killedCount += 1
        continue
      }
      rows.push({
        name: member.name,
        state: member.state,
        ...(member.parkedOn === undefined ? {} : { parkedOn: member.parkedOn }),
        readSeq: member.readSeq,
        ...(member.lastPostSeq === undefined ? {} : { lastPostSeq: member.lastPostSeq }),
        ...(member.lastPostAt === undefined ? {} : { lastPostAt: member.lastPostAt }),
        channels: [MAIN_CHANNEL, ...member.channels],
      })
    }
    return { headSeq: snapshot.headSeq, killedCount, members: rows }
  }

  /**
   * List available models configured on `ctx.llm` for `swarm{action: "models"}` and the UI switcher.
   * @param caller - calling Agent (used to mark the current active model).
   * @param all - when false, returns up to 24 models; when true, returns every discovered model.
   * @returns model options sorted by provider and model name.
   */
  async listModels(caller: Agent, all: boolean = false): Promise<SwarmModelOption[]> {
    const current = caller.model.current()
    const providers = this.ctx.llm.listProviders()
    const options: SwarmModelOption[] = []
    for (const provider of providers) {
      let models
      try {
        models = await this.ctx.llm.listModels(provider.id)
      } catch (_providerListError) {
        // Skip providers whose catalog query fails transiently.
        continue
      }
      for (const info of models) {
        const isCurrent = current !== undefined && current.provider === provider.id && current.model === info.id
        options.push({
          provider: provider.id,
          providerName: provider.name,
          model: info.id,
          displayName: info.name,
          selector: `${provider.id}/${info.id}`,
          reasoningEfforts: [],
          current: isCurrent,
        })
      }
    }
    return all ? options : options.slice(0, 24)
  }

  /**
   * Add one worker, `n` homogeneous copies, or a sharded `tasks` pool to the Swarm.
   * Posts public `@<name> <brief>` assignments to the board and starts each worker immediately.
   * @param caller - coordinator or worker adding helpers.
   * @param request - worker name, brief, optional model/workspace/fork/n/tasks/channels.
   * @param signal - optional cancellation before worker start.
   * @returns added member views, brief board seqs, and openBoard marker.
   */
  async addWorkers(caller: Agent, request: SwarmAddRequest, signal?: AbortSignal): Promise<SwarmAddResult> {
    const { rootId, member: adder } = this.requireCallerMember(caller)
    const baseName = validateWorkerName(request.name)
    const briefText = request.brief.trim()
    if (briefText === '') {
      throw new SwarmError('Worker brief must be non-empty', 'SWARM_INVALID_ARGS')
    }
    if (request.n !== undefined && request.tasks !== undefined) {
      throw new SwarmError('Specify either n or tasks, not both', 'SWARM_INVALID_ARGS')
    }
    if (request.n !== undefined && (!Number.isSafeInteger(request.n) || request.n < 1 || request.n > 16)) {
      throw new SwarmError('n must be an integer between 1 and 16', 'SWARM_INVALID_ARGS')
    }
    if (request.tasks !== undefined && (request.tasks.length === 0 || request.tasks.length > 16)) {
      throw new SwarmError('tasks must contain between 1 and 16 items', 'SWARM_INVALID_ARGS')
    }

    const record = this.requireRecord(rootId)
    const liveWorkerCount = record.members.filter(m => m.role !== 'coordinator' && !m.killed).length

    const specs: Array<{ readonly name: string; readonly group?: string; readonly brief: string }> = []
    if (request.tasks !== undefined) {
      for (let i = 0; i < request.tasks.length; i += 1) {
        const sliceName = validateWorkerName(`${baseName}-${String(i + 1)}`)
        const sliceTask = request.tasks[i]?.trim() ?? ''
        specs.push({
          name: sliceName,
          group: baseName,
          brief: sliceTask === '' ? briefText : `${briefText}\n\nYour slice:\n${sliceTask}`,
        })
      }
    } else if (request.n !== undefined && request.n > 1) {
      for (let i = 1; i <= request.n; i += 1) {
        const copyName = validateWorkerName(`${baseName}-${String(i)}`)
        specs.push({ name: copyName, group: baseName, brief: briefText })
      }
    } else {
      specs.push({ name: baseName, brief: briefText })
    }

    if (liveWorkerCount + specs.length > this.maxWorkers) {
      throw new SwarmError(
        `Adding ${String(specs.length)} worker(s) exceeds the max live worker limit (${String(this.maxWorkers)})`,
        'SWARM_INVALID_ARGS',
      )
    }

    const existingNames = new Set(record.members.map(m => m.name))
    for (const spec of specs) {
      if (existingNames.has(spec.name)) {
        throw new SwarmError(
          `Worker name ${JSON.stringify(spec.name)} is already used in this swarm (killed names cannot be reused)`,
          'SWARM_DUPLICATE_NAME',
        )
      }
    }

    // Resolve channels: explicit channels override adder's channels; helpers inherit adder's channels when omitted.
    const subscribedChannels: string[] = []
    const defaultChannels = adder.role === 'coordinator' ? [] : adder.channels
    const requestedChannels = request.channels ?? defaultChannels
    for (const rawChannel of requestedChannels) {
      const slug = normalizeChannelName(rawChannel)
      if (slug === MAIN_CHANNEL) continue
      const channelInfo = record.channels.find(ch => ch.name === slug)
      if (channelInfo === undefined) {
        throw new SwarmError(`Channel #${slug} does not exist; create it first`, 'SWARM_CHANNEL_NOT_FOUND')
      }
      if (channelInfo.archived) {
        throw new SwarmError(`Channel #${slug} is archived`, 'SWARM_CHANNEL_ARCHIVED')
      }
      if (!subscribedChannels.includes(slug)) subscribedChannels.push(slug)
    }
    const primaryChannel = subscribedChannels[0] ?? MAIN_CHANNEL

    // Resolve target model selection (defaults to caller's current model).
    const selectedModel = await this.resolveModelSelector(caller, request.model, request.reasoningEffort, signal)

    // Resolve fork parent if `fork` was specified.
    let forkSourceAgent: Agent | undefined
    if (request.fork !== undefined) {
      const forkName = request.fork.trim()
      const forkMember = record.members.find(m => m.name === forkName)
      if (forkMember === undefined) {
        throw new SwarmError(`Fork source ${JSON.stringify(forkName)} was not found in the swarm`, 'SWARM_FORK_FAILED')
      }
      const liveSource = this.ctx.agents.get(forkMember.sessionId)
      if (liveSource === undefined) {
        throw new SwarmError(
          `Fork source ${JSON.stringify(forkName)} is not currently loaded; wake it first or fork a live member`,
          'SWARM_FORK_FAILED',
        )
      }
      forkSourceAgent = liveSource
    }

    const workspaceMode = request.workspace ?? 'inherit'
    const baseCwd = this.ctx.workingDirectory.get(caller.session) || adder.workspacePath || process.cwd()
    const addedMembers: SwarmMember[] = []
    const briefSeqs: number[] = []
    const effectiveSignal = signal ?? new AbortController().signal

    for (const spec of specs) {
      const preparedWorkspace = await prepareWorkerWorkspace({
        mode: workspaceMode,
        baseCwd,
        rootSessionId: rootId,
        workerName: spec.name,
        signal: effectiveSignal,
      })

      const isMonitor = spec.name === 'monitor' || /^monitor-\d+$/u.test(spec.name)
      const now = Date.now()
      const briefPostText = `@${spec.name} ${spec.brief}`

      // Append the public brief post to the board FIRST so its #seq exists before the worker starts.
      const briefMessage = await this.appendMessageInternal(rootId, {
        author: adder.name,
        authorRole: adder.role,
        channel: primaryChannel,
        text: briefPostText,
      })
      briefSeqs.push(briefMessage.seq)

      const initialPrompt = [
        `You have been added to the swarm as \`${spec.name}\` by \`${adder.name}\`.`,
        `Primary channel: #${primaryChannel}. Workspace (${workspaceMode}): ${preparedWorkspace.path}${preparedWorkspace.branch ? ` (branch: ${preparedWorkspace.branch})` : ''}.`,
        `Your public assignment was posted to the board as #${String(briefMessage.seq)}:`,
        '',
        spec.brief,
        '',
        'Begin immediately. Use `post_message`, `read_board`, `swarm_wait`, and `swarm` to collaborate on the shared board.',
      ].join('\n')

      let activation: SubagentActivation
      try {
        if (forkSourceAgent !== undefined) {
          activation = await this.ctx.subagents.startActivation({
            provider: 'fork',
            parent: forkSourceAgent,
            label: `swarm:${spec.name}`,
            name: toSubagentName(spec.name),
            prompt: [{ type: 'text', text: initialPrompt }],
            cwd: preparedWorkspace.path,
            maxDepth: this.maxDepth,
            delivery: 'caller',
            signal: effectiveSignal,
          })
          if (selectedModel !== undefined) {
            await this.ctx.subagents.selectModel(
              activation.childId,
              selectedModel,
              { kind: 'user' },
              effectiveSignal,
            ).catch(() => {
              // Forked child inherits parent model if an explicit post-fork switch cannot apply yet.
            })
          }
        } else {
          activation = await this.ctx.subagents.startActivation({
            provider: 'spawn',
            parent: caller,
            label: `swarm:${spec.name}`,
            name: toSubagentName(spec.name),
            prompt: [{ type: 'text', text: initialPrompt }],
            cwd: preparedWorkspace.path,
            ...(selectedModel === undefined ? {} : { agentOptions: selectedModel }),
            maxDepth: this.maxDepth,
            delivery: 'caller',
            signal: effectiveSignal,
          })
        }
      } catch (error: unknown) {
        await cleanupWorkerWorkspace({
          mode: workspaceMode,
          workspacePath: preparedWorkspace.path,
          ...(preparedWorkspace.repoRoot === undefined ? {} : { repoRoot: preparedWorkspace.repoRoot }),
        }).catch(() => {
          // Best-effort rollback of freshly provisioned workspace on spawn failure.
        })
        throw error
      }

      this.liveActivations.set(activation.childId, activation)
      this.sessionToRoot.set(activation.childId, rootId)

      const storedMember: StoredSwarmMember = {
        name: spec.name,
        ...(spec.group === undefined ? {} : { group: spec.group }),
        role: isMonitor ? 'monitor' : 'worker',
        sessionId: activation.childId,
        parentSessionId: (forkSourceAgent ?? caller).id,
        addedBy: adder.name,
        killed: false,
        workspace: workspaceMode,
        workspacePath: preparedWorkspace.path,
        ...(preparedWorkspace.branch === undefined ? {} : { workspaceBranch: preparedWorkspace.branch }),
        ...(preparedWorkspace.repoRoot === undefined ? {} : { workspaceRepoRoot: preparedWorkspace.repoRoot }),
        channels: [...subscribedChannels],
        ...(selectedModel === undefined ? {} : { model: normalizeModelRef(selectedModel) }),
        brief: spec.brief,
        readSeq: briefMessage.seq,
        createdAt: now,
      }

      const updated = await this.mutateRecord(rootId, current => ({
        ...current,
        members: [...current.members, storedMember],
        updatedAt: Date.now(),
      }))

      // Attach error observation on the activation result so unhandled rejection never crashes host.
      void activation.result.then((result) => {
        if (result.stopReason === 'error' && result.diagnostic !== undefined) {
          void this.mutateRecord(rootId, current => ({
            ...current,
            members: current.members.map(m =>
              m.sessionId === activation.childId ? { ...m, lastError: result.diagnostic } : m,
            ),
            updatedAt: Date.now(),
          }))
        }
      }).catch(() => {
        // Teardown errors are surfaced via agent/error and status.
      })

      const snapshot = this.toSnapshot(updated)
      const view = snapshot.members.find(m => m.name === spec.name)
      if (view !== undefined) addedMembers.push(view)
    }

    this.watchdog?.poke(rootId)
    return {
      added: addedMembers,
      briefSeqs,
      openBoard: openBoardMarker(rootId),
    }
  }

  /**
   * Switch the model of self, a `waiting`/`stopped` worker, a numbered group, or `all` managed live workers.
   * @param caller - calling Swarm member.
   * @param request - target member/group/all, target model selector, optional effort and reason.
   * @param signal - optional cancellation signal.
   * @returns names of switched members and resolved model ref.
   */
  async switchModel(
    caller: Agent,
    request: SwarmSwitchModelRequest,
    signal?: AbortSignal,
  ): Promise<{ readonly switched: readonly string[]; readonly model: SwarmModelRef }> {
    const { rootId, member: actor } = this.requireCallerMember(caller)
    const record = this.requireRecord(rootId)
    const targetSelection = await this.resolveModelSelector(caller, request.model, request.reasoningEffort, signal)
    const targetRef = normalizeModelRef(targetSelection)
    if (targetSelection === undefined || targetRef === undefined) {
      throw new SwarmError('Could not determine a target model; pass model explicitly', 'SWARM_INVALID_MODEL')
    }
    const targetName = request.name?.trim() || actor.name
    const targets = this.resolveManagedTargets(record, actor, targetName, 'model')
    const switched: string[] = []
    const effectiveSignal = signal ?? new AbortController().signal

    for (const target of targets) {
      const state = this.computeMemberState(target)
      if (state === 'killed') {
        throw new SwarmError(`Worker ${target.name} was killed and cannot switch models`, 'SWARM_MEMBER_KILLED')
      }
      if (state === 'working' && target.sessionId !== caller.id) {
        throw new SwarmError(
          `Worker ${target.name} is currently working; wait for it to finish before switching its model`,
          'SWARM_MEMBER_BUSY',
        )
      }
      const liveAgent = this.ctx.agents.get(target.sessionId)
      if (liveAgent !== undefined) {
        liveAgent.model.select(targetSelection)
      } else {
        await this.ctx.subagents.selectModel(target.sessionId, targetSelection, { kind: 'user' }, effectiveSignal)
      }
      switched.push(target.name)
    }

    await this.mutateRecord(rootId, current => ({
      ...current,
      members: current.members.map(m =>
        switched.includes(m.name) ? { ...m, model: targetRef, lastError: undefined } : m,
      ),
      updatedAt: Date.now(),
    }))

    // Notify switched workers (other than caller self) so they pick up unfinished work on the new model.
    for (const target of targets) {
      if (target.sessionId === caller.id) continue
      const reasonLine = request.reason ? ` Reason: ${request.reason}.` : ''
      const notice = `[swarm model switched to ${targetRef.provider}/${targetRef.model}]${reasonLine} Continue any unfinished work on the board.`
      await this.wakeMember(rootId, caller, target, notice, effectiveSignal).catch(() => {
        // Switching succeeded even if immediate wakeup cannot deliver yet.
      })
    }

    return { switched, model: targetRef }
  }

  /**
   * Permanently terminate a worker (or numbered group) and remove its isolated workspace.
   * @param caller - coordinator (may kill any worker) or worker (may kill only its own helpers).
   * @param name - target worker name or numbered group base name.
   * @param signal - optional cancellation signal.
   * @returns names of killed workers.
   */
  async killWorkers(caller: Agent, name: string, signal?: AbortSignal): Promise<readonly string[]> {
    const { rootId, member: actor } = this.requireCallerMember(caller)
    return await this.killWorkersInternal(rootId, actor, name, signal)
  }

  /**
   * Create, list, subscribe, unsubscribe, or archive Swarm channels.
   * @param caller - calling Swarm member.
   * @param request - channel operation parameters.
   * @returns updated channel list and optional summary note.
   */
  async channelOp(
    caller: Agent,
    request: SwarmChannelRequest,
  ): Promise<{ readonly channels: readonly SwarmChannel[]; readonly summary: string }> {
    const { rootId, member: actor } = this.requireCallerMember(caller)
    const record = this.requireRecord(rootId)

    if (request.op === 'list') {
      const snapshot = this.toSnapshot(record)
      return { channels: snapshot.channels, summary: `${String(snapshot.channels.length)} channel(s)` }
    }

    if (request.channel === undefined || request.channel.trim() === '') {
      throw new SwarmError(`channel is required for op=${request.op}`, 'SWARM_INVALID_CHANNEL')
    }
    const slug = normalizeChannelName(request.channel)

    if (request.op === 'create') {
      if (slug === MAIN_CHANNEL || record.channels.some(ch => ch.name === slug)) {
        throw new SwarmError(`Channel #${slug} already exists`, 'SWARM_CHANNEL_EXISTS')
      }
      const entry: StoredSwarmChannel = {
        name: slug,
        topic: (request.topic ?? '').trim(),
        createdBy: actor.name,
        createdAt: Date.now(),
        archived: false,
      }
      const updated = await this.mutateRecord(rootId, current => ({
        ...current,
        channels: [...current.channels, entry],
        updatedAt: Date.now(),
      }))
      return { channels: this.toSnapshot(updated).channels, summary: `Created #${slug}` }
    }

    if (slug === MAIN_CHANNEL) {
      throw new SwarmError('Channel #main cannot be archived or modified', 'SWARM_INVALID_CHANNEL')
    }
    const existing = record.channels.find(ch => ch.name === slug)
    if (existing === undefined) {
      throw new SwarmError(`Channel #${slug} does not exist`, 'SWARM_CHANNEL_NOT_FOUND')
    }

    if (request.op === 'archive') {
      if (actor.role !== 'coordinator' && existing.createdBy !== actor.name) {
        throw new SwarmError(`Only coordinator or channel creator can archive #${slug}`, 'SWARM_UNAUTHORIZED')
      }
      const updated = await this.mutateRecord(rootId, current => ({
        ...current,
        channels: current.channels.map(ch => (ch.name === slug ? { ...ch, archived: true } : ch)),
        updatedAt: Date.now(),
      }))
      return { channels: this.toSnapshot(updated).channels, summary: `Archived #${slug}` }
    }

    const targetName = request.name?.trim() || actor.name
    const targets = this.resolveManagedTargets(record, actor, targetName, 'channel')
    if (request.op === 'subscribe' && existing.archived) {
      throw new SwarmError(`Cannot subscribe to archived channel #${slug}`, 'SWARM_CHANNEL_ARCHIVED')
    }
    const targetNames = new Set(targets.map(t => t.name))
    const updated = await this.mutateRecord(rootId, current => ({
      ...current,
      members: current.members.map((m) => {
        if (!targetNames.has(m.name)) return m
        let nextChannels: string[]
        if (request.op === 'subscribe') {
          nextChannels = m.channels.includes(slug) ? m.channels : [...m.channels, slug]
        } else {
          nextChannels = m.channels.filter(ch => ch !== slug)
        }
        return { ...m, channels: nextChannels }
      }),
      updatedAt: Date.now(),
    }))
    const verb = request.op === 'subscribe' ? 'Subscribed' : 'Unsubscribed'
    return {
      channels: this.toSnapshot(updated).channels,
      summary: `${verb} ${[...targetNames].join(', ')} ${request.op === 'subscribe' ? 'to' : 'from'} #${slug}`,
    }
  }

  /**
   * Post a message to the shared board, parse mentions/tags/screenshots, and wake matching members.
   * @param caller - posting Swarm member.
   * @param request - message text and optional target channel.
   * @param signal - optional cancellation signal.
   * @returns persisted immutable board message.
   */
  async postMessage(caller: Agent, request: SwarmPostRequest, signal?: AbortSignal): Promise<SwarmBoardMessage> {
    const { rootId, member: author } = this.requireCallerMember(caller)
    const channel = request.channel !== undefined && request.channel.trim() !== ''
      ? normalizeChannelName(request.channel)
      : (author.channels[0] ?? MAIN_CHANNEL)

    const message = await this.appendMessageInternal(rootId, {
      author: author.name,
      authorRole: author.role,
      channel,
      text: request.text,
    })

    // Author has implicitly read up to its own post.
    await this.mutateRecord(rootId, current => ({
      ...current,
      members: current.members.map(m =>
        m.name === author.name
          ? { ...m, readSeq: Math.max(m.readSeq, message.seq), lastPostSeq: message.seq, lastPostAt: message.timestamp }
          : m,
      ),
      updatedAt: Date.now(),
    }))

    await this.dispatchWakeups(rootId, caller, message, signal)
    this.watchdog?.poke(rootId)
    return message
  }

  /**
   * Read messages from the shared board after `since`, respecting channel visibility and updating `readSeq`.
   * @param caller - reading Swarm member.
   * @param request - cursor, limit, and optional channel selector (`*` for all).
   * @returns matching messages, headSeq, and pagination flag.
   */
  async readBoard(caller: Agent, request: SwarmReadBoardRequest = {}): Promise<SwarmReadBoardResult> {
    const { rootId, member } = this.requireCallerMember(caller)
    const record = this.requireRecord(rootId)
    const since = request.since ?? 0
    if (!Number.isSafeInteger(since) || since < 0) {
      throw new SwarmError('since must be a non-negative safe integer', 'SWARM_INVALID_ARGS')
    }
    const limit = Math.min(Math.max(request.limit ?? 50, 1), 200)
    const rawChannel = request.channel?.trim()
    let effectiveChannel = 'view'
    if (rawChannel === '*') effectiveChannel = '*'
    else if (rawChannel !== undefined && rawChannel !== '') effectiveChannel = normalizeChannelName(rawChannel)

    if (effectiveChannel !== 'view' && effectiveChannel !== '*') {
      const exists = record.channels.some(ch => ch.name === effectiveChannel)
      if (!exists) {
        throw new SwarmError(`Channel #${effectiveChannel} does not exist`, 'SWARM_CHANNEL_NOT_FOUND')
      }
    }

    const matching = record.messages.filter((msg) => {
      if (msg.seq <= since) return false
      if (effectiveChannel === '*') return true
      if (effectiveChannel !== 'view') return msg.channel === effectiveChannel
      return this.messageVisibleToMember(record, member, msg)
    })

    const page = matching.slice(0, limit)
    const hasMore = matching.length > limit
    const lastPageMsg = page[page.length - 1]
    const highestRead = lastPageMsg === undefined ? Math.max(member.readSeq, Math.min(since, record.headSeq)) : lastPageMsg.seq
    if (highestRead > member.readSeq) {
      await this.mutateRecord(rootId, current => ({
        ...current,
        members: current.members.map(m =>
          m.name === member.name ? { ...m, readSeq: Math.max(m.readSeq, highestRead) } : m,
        ),
        updatedAt: Date.now(),
      }))
    }

    return {
      headSeq: record.headSeq,
      channel: effectiveChannel,
      messages: page,
      hasMore,
    }
  }

  /**
   * Park the calling agent until a matching post arrives strictly after `since`, or timeout/abort settles.
   * @param caller - waiting Swarm member.
   * @param request - sequence cursor, mention filter, and optional timeout.
   * @param signal - tool abort signal.
   * @returns waking posts or timeout indicator.
   */
  async waitForBoard(caller: Agent, request: SwarmWaitRequest, signal: AbortSignal): Promise<SwarmWaitResult> {
    const { rootId, member } = this.requireCallerMember(caller)
    const record = this.requireRecord(rootId)
    const since = request.since ?? member.readSeq
    if (!Number.isSafeInteger(since) || since < 0) {
      throw new SwarmError('since must be a non-negative safe integer', 'SWARM_INVALID_ARGS')
    }
    const mentionsOnly = request.mentionsOnly ?? true
    const timeoutMs = Math.min(Math.max(request.timeoutMs ?? this.defaultWaitTimeoutMs, 1_000), MAX_WAIT_TIMEOUT_MS)

    // Check immediately if any matching message already exists strictly after `since`.
    const immediate = record.messages.filter(msg =>
      msg.seq > since && this.messageWakesWaiter(record, member, msg, mentionsOnly),
    )
    const lastImmediate = immediate[immediate.length - 1]
    if (lastImmediate !== undefined) {
      const highest = lastImmediate.seq
      await this.mutateRecord(rootId, current => ({
        ...current,
        members: current.members.map(m =>
          m.name === member.name ? { ...m, readSeq: Math.max(m.readSeq, highest) } : m,
        ),
        updatedAt: Date.now(),
      }))
      return { timedOut: false, headSeq: record.headSeq, messages: immediate }
    }

    if (signal.aborted) {
      return { timedOut: true, headSeq: record.headSeq, messages: [] }
    }

    const park: SwarmWaitPark = {
      mode: mentionsOnly ? 'mentions' : 'anything',
      since,
      parkedAt: Date.now(),
    }

    return await new Promise<SwarmWaitResult>((resolve) => {
      const key = `${rootId}:${member.name}`
      let settled = false
      const finish = (result: SwarmWaitResult): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        cleanupAbort()
        const set = this.waiters.get(key)
        set?.delete(waiter)
        if (set !== undefined && set.size === 0) this.waiters.delete(key)
        this.notify(rootId)
        resolve(result)
      }

      const onAbort = (): void => {
        finish({ timedOut: true, headSeq: this.records.get(rootId)?.headSeq ?? 0, messages: [] })
      }
      signal.addEventListener('abort', onAbort, { once: true })
      const cleanupAbort = (): void => { signal.removeEventListener('abort', onAbort) }

      const timer = setTimeout(() => {
        finish({ timedOut: true, headSeq: this.records.get(rootId)?.headSeq ?? 0, messages: [] })
      }, timeoutMs)
      timer.unref()

      const waiter: PendingWaiter = {
        rootSessionId: rootId,
        memberName: member.name,
        park,
        resolve: finish,
        timer,
        cleanupAbort,
      }
      let set = this.waiters.get(key)
      if (set === undefined) {
        set = new Set()
        this.waiters.set(key, set)
      }
      set.add(waiter)
      this.notify(rootId)
      this.watchdog?.poke(rootId)
    })
  }

  /**
   * Validate and write the Overview `plan.json` (both on disk and in durable Swarm state).
   * @param caller - coordinator Agent updating the plan.
   * @param rawPlan - goal, per-worker task labels, and workstream threads.
   * @returns persisted {@link SwarmPlan}.
   */
  async updatePlan(caller: Agent, rawPlan: SwarmPlanInput): Promise<SwarmPlan> {
    const { rootId, member } = this.requireCallerMember(caller)
    if (member.role !== 'coordinator') {
      throw new SwarmError('Only the coordinator can update the swarm overview plan', 'SWARM_UNAUTHORIZED')
    }
    const plan = parseSwarmPlan(rawPlan, Date.now())
    const planPath = resolvePlanFilePath(rootId)
    await writePlanFile(planPath, plan)
    await this.mutateRecord(rootId, current => ({
      ...current,
      plan,
      updatedAt: Date.now(),
    }))
    this.ensurePlanWatcher(rootId)
    return plan
  }

  // ---------------------------------------------------------------------------
  // Typert @Remote endpoints for Client UI (`ctx.remote.swarm.*`)
  // ---------------------------------------------------------------------------

  /**
   * Read the current Swarm snapshot for a Session (returns null when the session has no Swarm).
   * @param session - Session to inspect (root or worker).
   * @returns Swarm snapshot or null.
   */
  @Remote
  getSnapshot(session: Session): Promise<SwarmSnapshot | null> {
    const rootId = this.resolveRootIdBySession(session.id)
    if (rootId === undefined) return Promise.resolve(null)
    this.syncPlanFromDisk(rootId)
    const record = this.records.get(rootId)
    return Promise.resolve(record === undefined ? null : this.toSnapshot(record))
  }

  /**
   * Stream live Swarm snapshots for a Session: emits immediately, then on every board, roster, channel, or plan update.
   * @param session - Session to follow.
   * @param signal - ends the stream when aborted.
   * @returns async stream of Swarm snapshots (or null while no Swarm is active).
   */
  @Remote({ mode: 'stream' })
  async *follow(session: Session, signal: AbortSignal): AsyncIterable<SwarmSnapshot | null> {
    const sessionId = session.id
    const currentSnapshot = (): SwarmSnapshot | null => {
      const rootId = this.resolveRootIdBySession(sessionId)
      if (rootId === undefined) return null
      this.syncPlanFromDisk(rootId)
      const record = this.records.get(rootId)
      return record === undefined ? null : this.toSnapshot(record)
    }

    yield currentSnapshot()
    if (signal.aborted) return

    const gate: { pending: boolean; wake: (() => void) | undefined } = { pending: false, wake: undefined }
    const slot: FollowerSlot = {
      notify: () => {
        gate.pending = true
        const fn = gate.wake
        gate.wake = undefined
        fn?.()
      },
    }
    let slots = this.followers.get(sessionId)
    if (slots === undefined) {
      slots = new Set()
      this.followers.set(sessionId, slots)
    }
    slots.add(slot)

    const onAbort = (): void => {
      const fn = gate.wake
      gate.wake = undefined
      fn?.()
    }
    signal.addEventListener('abort', onAbort, { once: true })

    const isAborted = (): boolean => signal.aborted

    try {
      while (!isAborted()) {
        if (!gate.pending) {
          await new Promise<void>((resolve) => {
            gate.wake = resolve
          })
        }
        if (isAborted()) break
        gate.pending = false
        yield currentSnapshot()
      }
    } finally {
      signal.removeEventListener('abort', onAbort)
      slots.delete(slot)
      if (slots.size === 0) this.followers.delete(sessionId)
    }
  }

  /**
   * Activate Swarm mode from the Web/Desktop UI.
   * @param agent - live root Session Agent.
   * @param title - optional initial title.
   * @returns active Swarm snapshot.
   */
  @Remote
  async activateSession(agent: Agent, title?: string): Promise<SwarmSnapshot> {
    return await this.activate(agent, title === undefined ? undefined : { title })
  }

  /**
   * Update Swarm title from the Web/Desktop UI.
   * @param agent - live root Session Agent.
   * @param title - replacement title.
   * @returns updated Swarm snapshot.
   */
  @Remote
  async setTitleRemote(agent: Agent, title: string): Promise<SwarmSnapshot> {
    return await this.setTitle(agent, title)
  }

  /**
   * Post a user message directly to the Swarm board from the UI composer and wake mentioned agents.
   * @param agent - live Swarm coordinator Agent.
   * @param text - message text.
   * @param channel - optional target channel (defaults to `main`).
   * @param signal - optional request cancellation.
   * @returns created board message.
   */
  @Remote
  async postUserMessage(agent: Agent, text: string, channel?: string, signal?: AbortSignal): Promise<SwarmBoardMessage> {
    const rootId = this.resolveRootIdForAgent(agent)
    if (rootId === undefined || this.records.get(rootId) === undefined) {
      throw new RemoteError('swarm/not-active', 'Swarm is not active on this session', {})
    }
    const targetChannel = channel !== undefined && channel.trim() !== ''
      ? normalizeChannelName(channel)
      : MAIN_CHANNEL
    const message = await this.appendMessageInternal(rootId, {
      author: 'user',
      authorRole: 'user',
      channel: targetChannel,
      text,
    })
    await this.dispatchWakeups(rootId, undefined, message, signal)
    this.watchdog?.poke(rootId)
    return message
  }

  /**
   * List available models for the UI Roster model switcher.
   * @param agent - live Session Agent.
   * @param all - whether to return every provider model.
   * @returns available model entries.
   */
  @Remote
  async listModelsRemote(agent: Agent, all?: boolean): Promise<SwarmModelOption[]> {
    return await this.listModels(agent, all ?? true)
  }

  /**
   * Switch a member's model from the Swarm UI Roster.
   * @param agent - live root coordinator Agent.
   * @param name - target member name (or `"coordinator"`).
   * @param model - target model selector (`provider/model`).
   * @param reasoningEffort - optional reasoning effort override.
   * @param signal - request cancellation.
   * @returns updated Swarm snapshot.
   */
  @Remote
  async switchModelRemote(
    agent: Agent,
    name: string,
    model: string,
    reasoningEffort?: ReasoningEffortId,
    signal?: AbortSignal,
  ): Promise<SwarmSnapshot> {
    const root = this.ctx.subagents.rootOf(agent)
    await this.switchModel(
      root,
      {
        name,
        model,
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
        reason: 'Switched from Swarm UI',
      },
      signal,
    )
    return this.toSnapshot(this.requireRecord(root.id))
  }

  /**
   * Permanently kill a worker from the Swarm UI Roster.
   * @param agent - live root coordinator Agent.
   * @param name - target worker name.
   * @param signal - request cancellation.
   * @returns updated Swarm snapshot.
   */
  @Remote
  async killWorkerRemote(agent: Agent, name: string, signal?: AbortSignal): Promise<SwarmSnapshot> {
    const root = this.ctx.subagents.rootOf(agent)
    const { rootId, member } = this.requireCallerMember(root)
    await this.killWorkersInternal(rootId, member, name, signal, true)
    return this.toSnapshot(this.requireRecord(rootId))
  }

  /**
   * Create a new board channel from the Swarm UI.
   * @param agent - live root coordinator Agent.
   * @param channel - new channel slug.
   * @param topic - optional channel topic.
   * @returns updated Swarm snapshot.
   */
  @Remote
  async createChannelRemote(agent: Agent, channel: string, topic?: string): Promise<SwarmSnapshot> {
    const root = this.ctx.subagents.rootOf(agent)
    await this.channelOp(root, { op: 'create', channel, ...(topic === undefined ? {} : { topic }) })
    return this.toSnapshot(this.requireRecord(root.id))
  }

  /**
   * Archive a board channel from the Swarm UI.
   * @param agent - live root coordinator Agent.
   * @param channel - channel slug to archive.
   * @returns updated Swarm snapshot.
   */
  @Remote
  async archiveChannelRemote(agent: Agent, channel: string): Promise<SwarmSnapshot> {
    const root = this.ctx.subagents.rootOf(agent)
    await this.channelOp(root, { op: 'archive', channel })
    return this.toSnapshot(this.requireRecord(root.id))
  }

  /**
   * Toggle the built-in Swarm stall watchdog from the Swarm UI.
   * @param agent - live root coordinator Agent.
   * @param enabled - desired watchdog state.
   * @returns updated Swarm snapshot.
   */
  @Remote
  async toggleAutoMonitor(agent: Agent, enabled: boolean): Promise<SwarmSnapshot> {
    const root = this.ctx.subagents.rootOf(agent)
    const { rootId } = this.requireCallerMember(root)
    const updated = await this.mutateRecord(rootId, current => ({
      ...current,
      autoMonitor: enabled,
      updatedAt: Date.now(),
    }))
    if (enabled) this.watchdog?.poke(rootId)
    else this.watchdog?.stop(rootId)
    return this.toSnapshot(updated)
  }

  /**
   * Read raw image bytes for a recorded Swarm timeline screenshot.
   * @param session - Session owning the Swarm.
   * @param screenshotId - recorded screenshot id.
   * @returns MIME type and binary bytes transferred over Typert.
   */
  @Remote
  async getScreenshot(session: Session, screenshotId: string): Promise<SwarmScreenshotPayload> {
    const rootId = this.resolveRootIdBySession(session.id)
    if (rootId === undefined) {
      throw new RemoteError('swarm/not-active', 'Swarm is not active on this session', {})
    }
    const record = this.records.get(rootId)
    if (record === undefined) {
      throw new RemoteError('swarm/not-active', 'Swarm record not found', {})
    }
    let found: SwarmScreenshot | undefined
    for (const msg of record.messages) {
      const match = msg.screenshots.find(shot => shot.id === screenshotId)
      if (match !== undefined) {
        found = match
        break
      }
    }
    if (found === undefined || !existsSync(found.path)) {
      throw new RemoteError('swarm/screenshot-not-found', `Screenshot ${screenshotId} is unavailable`, {})
    }
    const stats = statSync(found.path)
    if (!stats.isFile() || stats.size > MAX_SCREENSHOT_BYTES) {
      throw new RemoteError('swarm/screenshot-not-found', `Screenshot ${screenshotId} cannot be served`, {})
    }
    const bytes = new Uint8Array(await readFile(found.path))
    return { mimeType: found.mimeType, bytes }
  }

  // ---------------------------------------------------------------------------
  // Internal helpers
  // ---------------------------------------------------------------------------

  private resolveRootIdBySession(sessionId: SessionId): SessionId | undefined {
    const mapped = this.sessionToRoot.get(sessionId)
    if (mapped !== undefined && this.records.has(mapped)) return mapped
    if (this.records.has(sessionId)) return sessionId
    return undefined
  }

  private resolveRootIdForAgent(agent: Agent): SessionId | undefined {
    const direct = this.resolveRootIdBySession(agent.id)
    if (direct !== undefined) return direct
    try {
      const root = this.ctx.subagents.rootOf(agent)
      if (this.records.has(root.id)) return root.id
    } catch (_noRoot) {
      // Independently resumed child outside a live root has no active swarm.
    }
    return undefined
  }

  private requireCallerMember(caller: Agent): { readonly rootId: SessionId; readonly member: StoredSwarmMember } {
    const rootId = this.resolveRootIdForAgent(caller)
    if (rootId === undefined) {
      throw new SwarmError('Swarm is not active on this session; start one with /swarm first', 'SWARM_NOT_ACTIVE')
    }
    const record = this.records.get(rootId)
    if (record === undefined || !record.active) {
      throw new SwarmError('Swarm is not active on this session', 'SWARM_NOT_ACTIVE')
    }
    const member = record.members.find(entry => entry.sessionId === caller.id)
    if (member === undefined) {
      throw new SwarmError('Calling agent is not a registered member of this swarm', 'SWARM_UNAUTHORIZED')
    }
    if (member.killed) {
      throw new SwarmError(`Swarm member ${member.name} has been killed`, 'SWARM_MEMBER_KILLED')
    }
    return { rootId, member }
  }

  private resolveManagedTargets(
    record: SwarmRecord,
    actor: StoredSwarmMember,
    targetName: string,
    op: 'model' | 'kill' | 'channel',
  ): StoredSwarmMember[] {
    if (targetName === 'all') {
      if (op !== 'model') {
        throw new SwarmError(`Cannot target "all" for ${op}`, 'SWARM_INVALID_ARGS')
      }
      const candidates = record.members.filter((m) => {
        if (m.killed || m.role === 'coordinator') return false
        return actor.role === 'coordinator' || m.addedBy === actor.name
      })
      if (candidates.length === 0) {
        throw new SwarmError('No live workers available to switch', 'SWARM_MEMBER_NOT_FOUND')
      }
      return candidates
    }

    const exact = record.members.find(m => m.name === targetName)
    const targets = exact !== undefined
      ? [exact]
      : record.members.filter(m => m.group === targetName && !m.killed)
    if (targets.length === 0) {
      throw new SwarmError(`Swarm member or group ${JSON.stringify(targetName)} was not found`, 'SWARM_MEMBER_NOT_FOUND')
    }

    for (const target of targets) {
      if (op === 'kill' && target.role === 'coordinator') {
        throw new SwarmError('The coordinator cannot be killed', 'SWARM_UNAUTHORIZED')
      }
      if (actor.role === 'coordinator') continue
      const isSelf = target.name === actor.name
      const isOwnHelper = target.addedBy === actor.name
      if (op === 'kill' && !isOwnHelper) {
        throw new SwarmError(`Worker ${actor.name} may only kill helpers it added`, 'SWARM_UNAUTHORIZED')
      }
      if ((op === 'model' || op === 'channel') && !isSelf && !isOwnHelper) {
        throw new SwarmError(`Worker ${actor.name} may only manage itself or helpers it added`, 'SWARM_UNAUTHORIZED')
      }
    }
    return targets
  }

  private async resolveModelSelector(
    caller: Agent,
    selector: string | undefined,
    effort: ReasoningEffortId | undefined,
    signal?: AbortSignal,
  ): Promise<ModelSelection | undefined> {
    const current = caller.model.current()
    if (selector === undefined || selector.trim() === '') {
      if (current === undefined) return undefined
      const resolvedEffort = effort ?? current.reasoningEffort
      return {
        provider: current.provider,
        model: current.model,
        ...(resolvedEffort === undefined ? {} : { reasoningEffort: resolvedEffort }),
      }
    }
    const raw = selector.trim()
    const options = await this.listModels(caller, true)
    const byExactSelector = options.find(opt => opt.selector === raw)
    if (byExactSelector !== undefined) {
      return {
        provider: byExactSelector.provider,
        model: byExactSelector.model,
        ...(effort === undefined ? {} : { reasoningEffort: effort }),
      }
    }
    const byModelId = options.find(opt => opt.model === raw || opt.displayName.toLowerCase() === raw.toLowerCase())
    if (byModelId !== undefined) {
      return {
        provider: byModelId.provider,
        model: byModelId.model,
        ...(effort === undefined ? {} : { reasoningEffort: effort }),
      }
    }
    const slash = raw.indexOf('/')
    if (slash > 0 && slash < raw.length - 1) {
      const provider = raw.slice(0, slash)
      const model = raw.slice(slash + 1)
      try {
        await this.ctx.llm.resolveCallConfig({ provider, model, ...(effort === undefined ? {} : { reasoningEffort: effort }) }, signal)
        return { provider, model, ...(effort === undefined ? {} : { reasoningEffort: effort }) }
      } catch (error: unknown) {
        throw new SwarmError(`Unknown or unavailable model ${JSON.stringify(raw)}`, 'SWARM_INVALID_MODEL', { cause: error })
      }
    }
    throw new SwarmError(
      `Model ${JSON.stringify(raw)} not found; run swarm{action: "models"} to see available selectors`,
      'SWARM_INVALID_MODEL',
    )
  }

  private requireRecord(rootId: SessionId): SwarmRecord {
    const record = this.records.get(rootId)
    if (record === undefined) {
      throw new SwarmError('Swarm is not active on this session', 'SWARM_NOT_ACTIVE')
    }
    return record
  }

  private async killWorkersInternal(
    rootId: SessionId,
    actor: StoredSwarmMember,
    name: string,
    signal?: AbortSignal,
    fromUser = false,
  ): Promise<readonly string[]> {
    const record = this.requireRecord(rootId)
    const targets = this.resolveManagedTargets(record, actor, name.trim(), 'kill')
    const killedNames: string[] = []
    const now = Date.now()

    for (const target of targets) {
      if (target.killed) continue
      this.cancelWaitersForSession(rootId, target.sessionId)
      const liveActivation = this.liveActivations.get(target.sessionId)
      if (liveActivation !== undefined) {
        this.liveActivations.delete(target.sessionId)
        await liveActivation.dispose().catch(() => {
          // Best-effort teardown of live activation.
        })
      } else {
        const liveAgent = this.ctx.agents.get(target.sessionId)
        if (liveAgent !== undefined) {
          const actorAgent = this.ctx.agents.get(actor.sessionId)
          const authority = fromUser || actorAgent === undefined
            ? ({ kind: 'user' } as const)
            : ({ kind: 'ancestor', agent: actorAgent } as const)
          try {
            this.ctx.subagents.interrupt(target.sessionId, authority)
          } catch (_interruptError) {
            // Child may already have settled before interrupt ran.
          }
        }
      }
      if (target.workspace !== 'inherit') {
        await cleanupWorkerWorkspace({
          mode: target.workspace,
          workspacePath: target.workspacePath,
          ...(target.workspaceRepoRoot === undefined ? {} : { repoRoot: target.workspaceRepoRoot }),
        }).catch(() => {
          // Cleanup errors must not leave a killed worker unmarked.
        })
      }
      killedNames.push(target.name)
    }

    if (killedNames.length > 0) {
      const killedSet = new Set(killedNames)
      await this.mutateRecord(rootId, current => ({
        ...current,
        members: current.members.map(m =>
          killedSet.has(m.name) ? { ...m, killed: true, killedAt: now } : m,
        ),
        updatedAt: Date.now(),
      }))
    }
    signal?.throwIfAborted()
    return killedNames
  }

  private async appendMessageInternal(
    rootId: SessionId,
    input: {
      readonly author: string
      readonly authorRole: SwarmBoardMessage['authorRole']
      readonly channel: string
      readonly text: string
    },
  ): Promise<SwarmBoardMessage> {
    const body = input.text.trim()
    if (body === '') throw new SwarmError('Board message text must be non-empty', 'SWARM_INVALID_ARGS')

    const record = this.requireRecord(rootId)
    const channelInfo = record.channels.find(ch => ch.name === input.channel)
    if (channelInfo === undefined) {
      throw new SwarmError(`Channel #${input.channel} does not exist`, 'SWARM_CHANNEL_NOT_FOUND')
    }
    if (channelInfo.archived) {
      throw new SwarmError(`Channel #${input.channel} is archived and cannot accept new posts`, 'SWARM_CHANNEL_ARCHIVED')
    }

    const mentions = parseMentions(body)
    if (mentions.channels.includes(MAIN_CHANNEL)) {
      throw new SwarmError('@#main is refused; use @all to address the whole swarm', 'SWARM_INVALID_CHANNEL')
    }

    let createdMessage: SwarmBoardMessage | undefined
    await this.mutateRecord(rootId, (current) => {
      const seq = current.headSeq + 1
      const timestamp = Date.now()
      const allowedRoots = [
        resolveDshHome(),
        ...current.members.map(m => m.workspacePath).filter(p => p !== ''),
      ]
      const parsedShots = parseScreenshotLines(body)
      const screenshots: SwarmScreenshot[] = []
      for (const shot of parsedShots) {
        const insideAllowed = allowedRoots.some(root => isPathInside(shot.path, root))
        if (!insideAllowed || !existsSync(shot.path)) continue
        try {
          const stats = statSync(shot.path)
          if (!stats.isFile() || stats.size > MAX_SCREENSHOT_BYTES) continue
        } catch (_statError) {
          continue
        }
        const id = brandString<SwarmScreenshotId>(
          createHash('sha256').update(`${rootId}:${String(seq)}:${shot.path}`).digest('hex').slice(0, 16),
        )
        screenshots.push({
          id,
          seq,
          author: input.author,
          channel: input.channel,
          path: shot.path,
          caption: shot.caption,
          mimeType: shot.mimeType,
          timestamp,
        })
      }

      const message: SwarmRecord['messages'][number] = {
        seq,
        channel: input.channel,
        author: input.author,
        authorRole: input.authorRole,
        text: body,
        timestamp,
        mentions: {
          members: [...mentions.members],
          channels: [...mentions.channels],
          all: mentions.all,
        },
        isDone: hasDoneTag(body),
        isStall: hasStallTag(body),
        screenshots,
      }
      createdMessage = message
      return {
        ...current,
        headSeq: seq,
        messages: [...current.messages, message],
        updatedAt: timestamp,
      }
    })
    if (createdMessage === undefined) {
      throw new SwarmError('Failed to persist board message', 'SWARM_NOT_ACTIVE')
    }
    return createdMessage
  }

  private messageVisibleToMember(record: SwarmRecord, member: StoredSwarmMember, message: SwarmBoardMessage): boolean {
    if (member.role === 'coordinator' || member.role === 'monitor') return true
    if (message.channel === MAIN_CHANNEL || member.channels.includes(message.channel)) return true
    if (message.mentions.all) return true
    if (message.mentions.members.some(target => memberMatchesMention(member.name, member.group, target))) return true
    if (message.mentions.channels.some(ch => member.channels.includes(ch) && !this.isChannelArchived(record, ch))) return true
    return false
  }

  private isChannelArchived(record: SwarmRecord, channel: string): boolean {
    return record.channels.find(ch => ch.name === channel)?.archived === true
  }

  private messageExplicitlyMentions(record: SwarmRecord, member: StoredSwarmMember, message: SwarmBoardMessage): boolean {
    if (message.author === member.name) return false
    if (message.mentions.all) return member.role !== 'monitor'
    if (message.mentions.members.some(target => memberMatchesMention(member.name, member.group, target))) return true
    if (message.mentions.channels.length > 0) {
      for (const mentionedChannel of message.mentions.channels) {
        const info = record.channels.find(ch => ch.name === mentionedChannel)
        if (info === undefined || info.archived) continue
        if (member.role === 'coordinator' || member.role === 'monitor' || member.channels.includes(mentionedChannel)) {
          return true
        }
      }
    }
    return false
  }

  private messageWakesWaiter(
    record: SwarmRecord,
    member: StoredSwarmMember,
    message: SwarmBoardMessage,
    mentionsOnly: boolean,
  ): boolean {
    if (message.author === member.name) return false
    if (this.messageExplicitlyMentions(record, member, message)) return true
    if (mentionsOnly) return false
    return this.messageVisibleToMember(record, member, message)
  }

  private async dispatchWakeups(
    rootId: SessionId,
    senderAgent: Agent | undefined,
    message: SwarmBoardMessage,
    signal?: AbortSignal,
  ): Promise<void> {
    const record = this.records.get(rootId)
    if (record === undefined) return
    const effectiveSignal = signal ?? new AbortController().signal

    for (const member of record.members) {
      if (member.killed || member.name === message.author) continue

      // 1. Check active `swarm_wait` waiters for this member first.
      const key = `${rootId}:${member.name}`
      const parked = this.waiters.get(key)
      let wokeParked = false
      if (parked !== undefined && parked.size > 0) {
        for (const waiter of [...parked]) {
          if (message.seq <= waiter.park.since) continue
          const mentionsOnly = waiter.park.mode === 'mentions'
          if (!this.messageWakesWaiter(record, member, message, mentionsOnly)) continue
          wokeParked = true
          waiter.resolve({ timedOut: false, headSeq: record.headSeq, messages: [message] })
        }
      }
      if (wokeParked) {
        await this.mutateRecord(rootId, current => ({
          ...current,
          members: current.members.map(m =>
            m.name === member.name ? { ...m, readSeq: Math.max(m.readSeq, message.seq) } : m,
          ),
          updatedAt: Date.now(),
        }))
        continue
      }

      // 2. If not parked in `swarm_wait`, wake idle/stopped/running members that were explicitly mentioned.
      if (!this.messageExplicitlyMentions(record, member, message)) continue
      const wakeupText = formatBoardWakeup(message)
      await this.wakeMember(rootId, senderAgent, member, wakeupText, effectiveSignal, message).catch(() => {
        // Delivery failure leaves message durable on board for read_board/watchdog recovery.
      })
    }
  }

  private async wakeMember(
    rootId: SessionId,
    senderAgent: Agent | undefined,
    target: StoredSwarmMember,
    text: string,
    signal: AbortSignal,
    boardMessage?: SwarmBoardMessage,
  ): Promise<void> {
    const targetLive = this.ctx.agents.get(target.sessionId)
    if (target.role === 'coordinator') {
      if (targetLive === undefined) return
      if (senderAgent !== undefined && senderAgent.id !== targetLive.id) {
        await this.ctx.subagents.sendMessage(senderAgent, targetLive.id, [{ type: 'text', text }], { signal })
        return
      }
      this.ctx.agents.withoutInitiator(() => {
        const source: SwarmBoardMessageSource = {
          kind: 'swarm-board',
          form: 'relay',
          seq: boardMessage?.seq ?? 0,
          channel: boardMessage?.channel ?? MAIN_CHANNEL,
          author: boardMessage?.author ?? 'user',
        }
        targetLive.followup(createUserMessage({ content: [{ type: 'text', text }], source }))
      })
      return
    }

    // Worker target: prefer `subagents.sendMessage` so stopped workers cold-resume automatically!
    const sender = senderAgent ?? this.ctx.agents.get(rootId)
    if (sender !== undefined && sender.id !== target.sessionId) {
      await this.ctx.subagents.sendMessage(sender, target.sessionId, [{ type: 'text', text }], { signal })
      return
    }
    if (targetLive !== undefined) {
      this.ctx.agents.withoutInitiator(() => {
        const source: SwarmBoardMessageSource = {
          kind: 'swarm-board',
          form: 'relay',
          seq: boardMessage?.seq ?? 0,
          channel: boardMessage?.channel ?? MAIN_CHANNEL,
          author: boardMessage?.author ?? 'user',
        }
        targetLive.followup(createUserMessage({ content: [{ type: 'text', text }], source }))
      })
    }
  }

  private async postSystemStall(rootId: SessionId, diagnosis: StallDiagnosis): Promise<void> {
    const record = this.records.get(rootId)
    if (record === undefined || !record.active) return
    const message = await this.appendMessageInternal(rootId, {
      author: 'monitor',
      authorRole: 'monitor',
      channel: MAIN_CHANNEL,
      text: diagnosis.text,
    })
    await this.dispatchWakeups(rootId, undefined, message)
  }

  private buildWatchdogView(rootId: SessionId): WatchdogSwarmView | undefined {
    const record = this.records.get(rootId)
    if (record === undefined) return undefined
    const snapshot = this.toSnapshot(record)
    const hasPausedMember = snapshot.members.some(
      member => member.state !== 'killed' && this.pausedAgents.has(member.sessionId),
    )
    return {
      rootSessionId: rootId,
      active: snapshot.active,
      autoMonitor: snapshot.autoMonitor,
      headSeq: snapshot.headSeq,
      members: snapshot.members,
      messages: snapshot.messages,
      hasPausedMember,
    }
  }

  private computeMemberState(member: StoredSwarmMember): SwarmMemberState {
    if (member.killed) return 'killed'
    const live = this.ctx.agents.get(member.sessionId)
    if (live === undefined) return 'stopped'
    // A member parked inside `swarm_wait` is conceptually asleep (`waiting`) even though its turn holds the tool call.
    const waiterKey = `${this.sessionToRoot.get(member.sessionId) ?? member.sessionId}:${member.name}`
    const parkedSet = this.waiters.get(waiterKey)
    if (parkedSet !== undefined && parkedSet.size > 0) return 'waiting'
    return live.status === 'running' ? 'working' : 'waiting'
  }

  private activeParkOf(rootId: SessionId, memberName: string): SwarmWaitPark | undefined {
    const set = this.waiters.get(`${rootId}:${memberName}`)
    if (set === undefined || set.size === 0) return undefined
    for (const waiter of set) return waiter.park
    return undefined
  }

  private cancelWaitersForSession(rootId: SessionId, sessionId: SessionId): void {
    const record = this.records.get(rootId)
    const member = record?.members.find(m => m.sessionId === sessionId)
    if (member === undefined) return
    const key = `${rootId}:${member.name}`
    const set = this.waiters.get(key)
    if (set === undefined) return
    for (const waiter of [...set]) {
      waiter.resolve({ timedOut: true, headSeq: record?.headSeq ?? 0, messages: [] })
    }
  }

  private toSnapshot(record: SwarmRecord): SwarmSnapshot {
    const liveMembers = record.members.filter(m => !m.killed)
    const channels: SwarmChannel[] = record.channels.map(ch => ({
      ...ch,
      subscriberCount: ch.name === MAIN_CHANNEL
        ? liveMembers.length
        : liveMembers.filter(m => m.role === 'coordinator' || m.role === 'monitor' || m.channels.includes(ch.name)).length,
    }))
    const members: SwarmMember[] = record.members.map((m) => {
      const state = this.computeMemberState(m)
      const parkedOn = state === 'killed' ? undefined : this.activeParkOf(record.rootSessionId, m.name)
      const model = normalizeModelRef(m.model)
      return {
        name: m.name,
        ...(m.group === undefined ? {} : { group: m.group }),
        role: m.role,
        sessionId: m.sessionId,
        ...(m.parentSessionId === undefined ? {} : { parentSessionId: m.parentSessionId }),
        ...(m.addedBy === undefined ? {} : { addedBy: m.addedBy }),
        state,
        workspace: m.workspace,
        workspacePath: m.workspacePath,
        ...(m.workspaceBranch === undefined ? {} : { workspaceBranch: m.workspaceBranch }),
        channels: [...m.channels],
        ...(model === undefined ? {} : { model }),
        ...(m.brief === undefined ? {} : { brief: m.brief }),
        readSeq: m.readSeq,
        ...(m.lastPostSeq === undefined ? {} : { lastPostSeq: m.lastPostSeq }),
        ...(m.lastPostAt === undefined ? {} : { lastPostAt: m.lastPostAt }),
        ...(parkedOn === undefined ? {} : { parkedOn }),
        ...(m.lastError === undefined ? {} : { lastError: m.lastError }),
        createdAt: m.createdAt,
        ...(m.killedAt === undefined ? {} : { killedAt: m.killedAt }),
      }
    })
    const screenshots: SwarmScreenshot[] = []
    for (const msg of record.messages) {
      for (const shot of msg.screenshots) screenshots.push(shot)
    }
    return {
      id: record.id,
      rootSessionId: record.rootSessionId,
      title: record.title,
      active: record.active,
      autoMonitor: record.autoMonitor,
      planPath: resolvePlanFilePath(record.rootSessionId),
      ...(record.plan === undefined ? {} : { plan: record.plan }),
      headSeq: record.headSeq,
      channels,
      members,
      messages: record.messages,
      screenshots,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    }
  }

  private syncPlanFromDisk(rootId: SessionId): void {
    const record = this.records.get(rootId)
    if (record === undefined) return
    const planPath = resolvePlanFilePath(rootId)
    const diskPlan = readPlanFileIfPresent(planPath)
    if (diskPlan === undefined) return
    const prevJson = record.plan === undefined ? '' : JSON.stringify({ goal: record.plan.goal, tasks: record.plan.tasks, threads: record.plan.threads })
    const nextJson = JSON.stringify({ goal: diskPlan.goal, tasks: diskPlan.tasks, threads: diskPlan.threads })
    if (prevJson === nextJson) return
    void this.mutateRecord(rootId, current => ({
      ...current,
      plan: diskPlan,
      updatedAt: Date.now(),
    }))
  }

  private ensurePlanWatcher(rootId: SessionId): void {
    if (this.planWatchers.has(rootId)) return
    const planPath = resolvePlanFilePath(rootId)
    const dir = dirname(planPath)
    if (!existsSync(dir)) return
    try {
      const watcher = watch(dir, (_event, filename) => {
        if (filename === null || filename === 'plan.json') this.syncPlanFromDisk(rootId)
      })
      watcher.unref()
      this.planWatchers.set(rootId, watcher)
    } catch (_watchFailed) {
      // Fall back to on-read disk sync if OS file watching is unavailable.
    }
  }

  private updateRecordInMemory(rootId: SessionId, updater: (current: SwarmRecord) => SwarmRecord): SwarmRecord | undefined {
    const current = this.records.get(rootId)
    if (current === undefined) return undefined
    const next = updater(current)
    this.records.set(rootId, next)
    return next
  }

  private async saveRecord(record: SwarmRecord): Promise<void> {
    this.records.set(record.rootSessionId, record)
    const table = this.domain?.table('swarms')
    if (table !== undefined) {
      await table.put(record.rootSessionId, record)
    }
  }

  private async mutateRecord(rootId: SessionId, updater: (current: SwarmRecord) => SwarmRecord): Promise<SwarmRecord> {
    const previous = this.writeQueues.get(rootId) ?? Promise.resolve()
    let result!: SwarmRecord
    const next = previous.then(async () => {
      const current = this.records.get(rootId)
      if (current === undefined) {
        throw new SwarmError('Swarm record disappeared during mutation', 'SWARM_NOT_ACTIVE')
      }
      result = updater(current)
      await this.saveRecord(result)
      this.notify(rootId)
    })
    this.writeQueues.set(rootId, next.catch(() => {
      // Keep the serialized write queue alive after an error.
    }))
    await next
    return result
  }

  private notify(rootId: SessionId): void {
    this.ctx.emit('swarm/changed', rootId)
    const record = this.records.get(rootId)
    const notifiedSessions = new Set<SessionId>([rootId])
    if (record !== undefined) {
      for (const member of record.members) notifiedSessions.add(member.sessionId)
    }
    for (const sessionId of notifiedSessions) {
      const slots = this.followers.get(sessionId)
      if (slots === undefined) continue
      for (const slot of slots) slot.notify()
    }
  }
}

export default SwarmService
