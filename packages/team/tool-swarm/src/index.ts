/**
 * Registers Swarm model tools (`swarm`, `post_message`, `read_board`, `swarm_wait`),
 * the `/swarm` Host slash command, dynamic coordinator/worker prompts, and internal skills.
 * @module @deepseek-ai/dsh-tool-swarm
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CommandDefinitionId } from '@deepseek-ai/dsh-commands'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm/types'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-subagent'
import type { SwarmPlanInput } from '@deepseek-ai/dsh-swarm'
import { SwarmError } from '@deepseek-ai/dsh-swarm'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import type { InferValue, ValueSchemaSpec } from '@deepseek-ai/dsh-tools'
import {
  COORDINATOR_SWARM_PROMPT,
  formatCoordinatorContext,
  formatWorkerContext,
  SWARM_MONITOR_SKILL_BODY,
  SWARM_PANE_SKILL_BODY,
} from './prompts.ts'

/** Cordis plugin name. */
export const name = 'tool-swarm'

/** Required core Host services for Swarm tool registration and prompt injection. */
export const inject = ['swarm', 'tools', 'systemPrompt', 'agents']

/** Plugin configuration (empty; deployment tunables live on `@deepseek-ai/dsh-swarm`). */
export type Config = Record<never, never>

/** Loader schema for `@deepseek-ai/dsh-tool-swarm`. */
export const Config: z<Config> = z.object({})

/** Stable command definition identity for `/swarm`. */
const SWARM_COMMAND_ID = brandString<CommandDefinitionId>('@deepseek-ai/dsh-tool-swarm:swarm')

const SWARM_ONLY_TOOLS: readonly string[] = ['swarm']
const FULL_SWARM_TOOLS: readonly string[] = ['swarm', 'post_message', 'read_board', 'swarm_wait']

const FLEXIBLE_JSON_OUTPUT = {
  type: 'object',
  additionalProperties: true,
  properties: {},
} as const

function jsonOutput<const S extends ValueSchemaSpec>(schema: S): {
  schema: S
  render: (args: unknown, value: InferValue<S>) => [{ type: 'text'; text: string }]
} {
  return {
    schema,
    render: (_args: unknown, value: InferValue<S>) => [{ type: 'text', text: JSON.stringify(value) }],
  }
}

function callingAgent(agent: Agent | undefined, toolName: string): Agent {
  if (agent === undefined) throw new ToolContextUnavailableError(`${toolName} requires a calling Agent`)
  return agent
}

function parsePlanArg(raw: unknown): SwarmPlanInput {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new ToolArgsError(['plan must be an object with goal, tasks, and threads'])
  }
  const obj = raw as Record<string, unknown>
  const goalObj = obj.goal
  if (typeof goalObj !== 'object' || goalObj === null || Array.isArray(goalObj)) {
    throw new ToolArgsError(['plan.goal must be an object with title and line'])
  }
  const g = goalObj as Record<string, unknown>
  if (typeof g.title !== 'string' || typeof g.line !== 'string') {
    throw new ToolArgsError(['plan.goal.title and plan.goal.line must be strings'])
  }
  const tasksObj = obj.tasks
  if (typeof tasksObj !== 'object' || tasksObj === null || Array.isArray(tasksObj)) {
    throw new ToolArgsError(['plan.tasks must be a map of worker name to task label'])
  }
  const tasks: Record<string, string> = {}
  for (const [key, value] of Object.entries(tasksObj as Record<string, unknown>)) {
    if (typeof value !== 'string') throw new ToolArgsError([`plan.tasks.${key} must be a string`])
    tasks[key] = value
  }
  if (!Array.isArray(obj.threads)) {
    throw new ToolArgsError(['plan.threads must be an array of workstream groups'])
  }
  const threads: Array<{ id: string; title: string; goal: string; tasks: string[] }> = []
  for (const entry of obj.threads) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new ToolArgsError(['each entry in plan.threads must be an object'])
    }
    const t = entry as Record<string, unknown>
    if (typeof t.id !== 'string' || typeof t.title !== 'string' || typeof t.goal !== 'string' || !Array.isArray(t.tasks)) {
      throw new ToolArgsError(['each thread requires string id, title, goal, and string[] tasks'])
    }
    if (!t.tasks.every((item): item is string => typeof item === 'string')) {
      throw new ToolArgsError(['thread.tasks must contain only worker name strings'])
    }
    threads.push({ id: t.id, title: t.title, goal: t.goal, tasks: t.tasks })
  }
  return {
    goal: { title: g.title, line: g.line },
    tasks,
    threads,
  }
}

/**
 * Mount Swarm model tools, `/swarm` slash command, dynamic prompt sections, and internal skills.
 * @param ctx - Host Cordis context carrying `swarm`, `tools`, `systemPrompt`, and `agents`.
 */
export function apply(ctx: Context): void {
  const tools = new AgentToolRegistry()

  const syncAgent = (agent: Agent): void => {
    if (!ctx.swarm.isActive(agent)) {
      tools.set(agent, [])
      return
    }
    tools.set(agent, ctx.swarm.hasBoardAccess(agent) ? FULL_SWARM_TOOLS : SWARM_ONLY_TOOLS)
  }

  const syncAll = (): void => {
    for (const agent of ctx.agents.list()) syncAgent(agent)
  }

  ctx.on('agent/created', ({ agent }) => { syncAgent(agent) })
  ctx.on('subagent/start', ({ id }) => {
    const child = ctx.agents.get(id)
    if (child !== undefined) syncAgent(child)
  })
  ctx.on('swarm/changed', () => { syncAll() })
  ctx.on('agent/disposed', () => { syncAll() })

  // Dynamic Coordinator System Prompt Section
  ctx.systemPrompt.section({
    name: 'swarm:coordinator',
    retirement: 'Swarm mode is no longer active on this session.',
    order: ctx.systemPrompt.getSectionOrder('TEAM_POLICY') + 10,
    text: ({ agent }) => {
      if (agent === undefined) return ''
      const info = ctx.swarm.getMemberForAgent(agent)
      if (info === undefined || info.member.role !== 'coordinator') return ''
      return COORDINATOR_SWARM_PROMPT
    },
  })

  // Dynamic Runtime Context (coordinator plan path + worker <swarm_worker> identity)
  ctx.systemPrompt.context({
    name: 'swarm:identity',
    order: ctx.systemPrompt.getContextOrder('SUBAGENT_DELEGATION') + 5,
    required: true,
    text: ({ agent }) => {
      if (agent === undefined) return ''
      const info = ctx.swarm.getMemberForAgent(agent)
      if (info === undefined) return ''
      if (info.member.role === 'coordinator') {
        return formatCoordinatorContext(info.title, info.planPath)
      }
      return formatWorkerContext(info.member, info.title)
    },
  })

  // 1. `swarm` tool
  ctx.effect(() => tools.register(defineTool({
    name: 'swarm',
    host: 'independent',
    description: 'Manage the active swarm: title, status, models, add workers/helpers (with optional fork, workspace share/branch, channels, n/tasks pool), switch models, kill workers, manage channels, or update the Overview plan.',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['status', 'models', 'add', 'model', 'kill', 'title', 'channel', 'plan'],
        description: 'Operation to perform on the swarm.',
      },
      name: {
        type: 'string',
        description: 'Worker roster name (lowercase, 1-24 chars) for add, model, kill, or channel subscribe/unsubscribe; base name when n > 1 or tasks is set; or "all" for model.',
      },
      brief: {
        type: 'string',
        description: 'Public assignment for add: what the worker owns, what not to touch, and what done looks like.',
      },
      model: {
        type: 'string',
        description: 'Model selector (e.g. "provider/model") for add or model. Omit on add to inherit your current model.',
      },
      reasoning_effort: {
        type: 'string',
        description: 'Optional reasoning effort override for add or model.',
      },
      workspace: {
        type: 'string',
        enum: ['inherit', 'share', 'branch'],
        description: 'Workspace isolation for add: inherit (default), share (dedicated git worktree), or branch (isolated git clone).',
      },
      fork: {
        type: 'string',
        description: 'Optional roster name (or "coordinator") whose conversation history the new worker forks from.',
      },
      n: {
        type: 'integer',
        description: 'Spawn n homogeneous worker copies (<name>-1 through <name>-<n>) for add.',
      },
      tasks: {
        type: 'array',
        items: { type: 'string' },
        description: 'Per-worker task slices for add (<name>-1 through <name>-<k>), each combined with brief.',
      },
      channels: {
        type: 'array',
        items: { type: 'string' },
        description: 'Non-main channels the new worker joins on add (first channel becomes its default post target).',
      },
      title: {
        type: 'string',
        description: 'Short display title for the swarm (coordinator-only, action="title").',
      },
      all: {
        type: 'boolean',
        description: 'For action="models": list every discovered provider model.',
      },
      reason: {
        type: 'string',
        description: 'Explanation recorded when switching models (action="model").',
      },
      op: {
        type: 'string',
        enum: ['create', 'list', 'subscribe', 'unsubscribe', 'archive'],
        description: 'Channel operation for action="channel".',
      },
      channel: {
        type: 'string',
        description: 'Channel name (without #) for action="channel".',
      },
      topic: {
        type: 'string',
        description: 'Channel purpose for action="channel", op="create".',
      },
      plan: {
        type: 'object',
        additionalProperties: true,
        description: 'Overview plan object { goal: { title, line }, tasks: { worker: label }, threads: [{ id, title, goal, tasks }] } for action="plan".',
      },
    },
    output: jsonOutput(FLEXIBLE_JSON_OUTPUT),
    async execute(args, exec) {
      const caller = callingAgent(exec.agent, 'swarm')
      const effort = args.reasoning_effort === undefined
        ? undefined
        : brandString<ReasoningEffortId>(args.reasoning_effort)

      switch (args.action) {
        case 'title': {
          if (args.title === undefined || args.title.trim() === '') {
            throw new ToolArgsError(['title is required when action is "title"'])
          }
          const snapshot = await ctx.swarm.setTitle(caller, args.title)
          return { title: snapshot.title, headSeq: snapshot.headSeq }
        }
        case 'status': {
          const snapshot = ctx.swarm.status(caller)
          return {
            title: snapshot.title,
            headSeq: snapshot.headSeq,
            planPath: snapshot.planPath,
            open_board: snapshot.openBoard,
            channels: snapshot.channels.map(ch => ({
              name: ch.name,
              topic: ch.topic,
              archived: ch.archived,
              subscribers: ch.subscriberCount,
            })),
            members: snapshot.members.map(m => ({
              name: m.name,
              role: m.role,
              state: m.state,
              ...(m.model === undefined ? {} : { model: `${m.model.provider}/${m.model.model}` }),
              workspace: m.workspace,
              workspacePath: m.workspacePath,
              ...(m.workspaceBranch === undefined ? {} : { branch: m.workspaceBranch }),
              channels: ['main', ...m.channels],
              ...(m.addedBy === undefined ? {} : { addedBy: m.addedBy }),
              readSeq: m.readSeq,
              ...(m.lastPostSeq === undefined ? {} : { lastPostSeq: m.lastPostSeq }),
              ...(m.parkedOn === undefined ? {} : {
                parkedOn: { mode: m.parkedOn.mode, since: m.parkedOn.since, parkedAt: m.parkedOn.parkedAt },
              }),
              ...(m.lastError === undefined ? {} : { lastError: m.lastError }),
            })),
          }
        }
        case 'models': {
          const models = await ctx.swarm.listModels(caller, args.all === true)
          return {
            models: models.map(m => ({
              provider: m.provider,
              providerName: m.providerName,
              model: m.model,
              displayName: m.displayName,
              selector: m.selector,
              reasoningEfforts: [...m.reasoningEfforts],
              current: m.current,
            })),
          }
        }
        case 'add': {
          if (args.name === undefined || args.name.trim() === '') {
            throw new ToolArgsError(['name is required when action is "add"'])
          }
          if (args.brief === undefined || args.brief.trim() === '') {
            throw new ToolArgsError(['brief is required when action is "add"'])
          }
          const result = await ctx.swarm.addWorkers(caller, {
            name: args.name,
            brief: args.brief,
            ...(args.model === undefined ? {} : { model: args.model }),
            ...(effort === undefined ? {} : { reasoningEffort: effort }),
            ...(args.workspace === undefined ? {} : { workspace: args.workspace }),
            ...(args.fork === undefined ? {} : { fork: args.fork }),
            ...(args.n === undefined ? {} : { n: args.n }),
            ...(args.tasks === undefined ? {} : { tasks: args.tasks }),
            ...(args.channels === undefined ? {} : { channels: args.channels }),
          }, exec.signal)
          return {
            added: result.added.map(m => ({
              name: m.name,
              state: m.state,
              ...(m.model === undefined ? {} : { model: `${m.model.provider}/${m.model.model}` }),
              workspace: m.workspace,
              workspacePath: m.workspacePath,
              ...(m.workspaceBranch === undefined ? {} : { branch: m.workspaceBranch }),
              channels: ['main', ...m.channels],
            })),
            briefSeqs: [...result.briefSeqs],
            open_board: result.openBoard,
          }
        }
        case 'model': {
          const result = await ctx.swarm.switchModel(caller, {
            ...(args.name === undefined ? {} : { name: args.name }),
            ...(args.model === undefined ? {} : { model: args.model }),
            ...(effort === undefined ? {} : { reasoningEffort: effort }),
            ...(args.reason === undefined ? {} : { reason: args.reason }),
          }, exec.signal)
          return {
            switched: [...result.switched],
            model: `${result.model.provider}/${result.model.model}`,
            ...(result.model.reasoningEffort === undefined ? {} : { reasoningEffort: result.model.reasoningEffort }),
          }
        }
        case 'kill': {
          if (args.name === undefined || args.name.trim() === '') {
            throw new ToolArgsError(['name is required when action is "kill"'])
          }
          const killed = await ctx.swarm.killWorkers(caller, args.name, exec.signal)
          return { killed: [...killed] }
        }
        case 'channel': {
          if (args.op === undefined) {
            throw new ToolArgsError(['op is required when action is "channel"'])
          }
          const result = await ctx.swarm.channelOp(caller, {
            op: args.op,
            ...(args.channel === undefined ? {} : { channel: args.channel }),
            ...(args.topic === undefined ? {} : { topic: args.topic }),
            ...(args.name === undefined ? {} : { name: args.name }),
          })
          return {
            summary: result.summary,
            channels: result.channels.map(ch => ({
              name: ch.name,
              topic: ch.topic,
              createdBy: ch.createdBy,
              createdAt: ch.createdAt,
              archived: ch.archived,
              subscriberCount: ch.subscriberCount,
            })),
          }
        }
        case 'plan': {
          const parsed = parsePlanArg(args.plan)
          const saved = await ctx.swarm.updatePlan(caller, parsed)
          return {
            updatedAt: saved.updatedAt,
            goal: { title: saved.goal.title, line: saved.goal.line },
            threads: saved.threads.length,
          }
        }
        default:
          throw new SwarmError(`Unsupported swarm action: ${String(args.action)}`, 'SWARM_INVALID_ARGS')
      }
    },
  })), 'tool-swarm.swarm')

  // 2. `post_message` tool
  ctx.effect(() => tools.register(defineTool({
    name: 'post_message',
    host: 'independent',
    description: 'Post a message to the shared swarm board. Mention @name, @group, @#channel, or @all to wake recipients. Prefix final completion reports with [done]. Put "Screenshot: <absolute path> | <caption>" on its own line to record visual steps.',
    parameters: {
      text: {
        type: 'string',
        required: true,
        description: 'Markdown message body to post to the board.',
      },
      channel: {
        type: 'string',
        description: 'Optional target channel name without #; defaults to your primary channel (main for coordinator).',
      },
    },
    output: jsonOutput(FLEXIBLE_JSON_OUTPUT),
    async execute(args, exec) {
      const caller = callingAgent(exec.agent, 'post_message')
      const message = await ctx.swarm.postMessage(caller, {
        text: args.text,
        ...(args.channel === undefined ? {} : { channel: args.channel }),
      }, exec.signal)
      return {
        seq: message.seq,
        channel: message.channel,
        author: message.author,
        mentions: {
          members: [...message.mentions.members],
          channels: [...message.mentions.channels],
          all: message.mentions.all,
        },
        screenshots: message.screenshots.length,
      }
    },
  })), 'tool-swarm.post_message')

  // 3. `read_board` tool
  ctx.effect(() => tools.register(defineTool({
    name: 'read_board',
    host: 'independent',
    description: 'Read messages posted to the shared swarm board after `since`, or pass `status: true` to read live member states, wait cursors, and last post sequences.',
    parameters: {
      since: {
        type: 'integer',
        description: 'Return messages with seq strictly greater than `since` (default 0).',
      },
      limit: {
        type: 'integer',
        description: 'Maximum number of messages to return (1-200, default 50).',
      },
      channel: {
        type: 'string',
        description: 'Read one specific channel, "*" for all channels, or omit for your subscribed view.',
      },
      status: {
        type: 'boolean',
        description: 'When true, return the live member cursor/state table instead of messages.',
      },
    },
    output: jsonOutput(FLEXIBLE_JSON_OUTPUT),
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const caller = callingAgent(exec.agent, 'read_board')
      if (args.status === true) {
        const table = ctx.swarm.statusTable(caller)
        return {
          headSeq: table.headSeq,
          killedCount: table.killedCount,
          members: table.members.map(m => ({
            name: m.name,
            state: m.state,
            ...(m.parkedOn === undefined ? {} : {
              parkedOn: { mode: m.parkedOn.mode, since: m.parkedOn.since, parkedAt: m.parkedOn.parkedAt },
            }),
            readSeq: m.readSeq,
            ...(m.lastPostSeq === undefined ? {} : { lastPostSeq: m.lastPostSeq }),
            ...(m.lastPostAt === undefined ? {} : { lastPostAt: m.lastPostAt }),
            channels: [...m.channels],
          })),
        }
      }
      const result = await ctx.swarm.readBoard(caller, {
        ...(args.since === undefined ? {} : { since: args.since }),
        ...(args.limit === undefined ? {} : { limit: args.limit }),
        ...(args.channel === undefined ? {} : { channel: args.channel }),
      })
      return {
        headSeq: result.headSeq,
        channel: result.channel,
        hasMore: result.hasMore,
        messages: result.messages.map(m => ({
          seq: m.seq,
          channel: m.channel,
          author: m.author,
          timestamp: m.timestamp,
          text: m.text,
          isDone: m.isDone,
          isStall: m.isStall,
          screenshots: m.screenshots.map(s => ({ id: s.id, path: s.path, caption: s.caption })),
        })),
      }
    },
  })), 'tool-swarm.read_board')

  // 4. `swarm_wait` tool
  ctx.effect(() => tools.register(defineTool({
    name: 'swarm_wait',
    host: 'independent',
    description: 'Sleep cleanly on the shared board until a matching message arrives strictly after `since`. Pass the highest #seq you have already read so messages posted while busy wake you immediately.',
    parameters: {
      since: {
        type: 'integer',
        description: 'Wait for posts with seq > since (defaults to your current read cursor).',
      },
      mentions_only: {
        type: 'boolean',
        description: 'Default true: wake only for @your-name, @group, @all, or @#channel. Pass false to wake on any visible post in your channels.',
      },
      timeout_ms: {
        type: 'integer',
        description: 'Optional wait timeout in milliseconds (1000 through 1800000).',
      },
    },
    output: jsonOutput(FLEXIBLE_JSON_OUTPUT),
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const caller = callingAgent(exec.agent, 'swarm_wait')
      const result = await ctx.swarm.waitForBoard(caller, {
        ...(args.since === undefined ? {} : { since: args.since }),
        ...(args.mentions_only === undefined ? {} : { mentionsOnly: args.mentions_only }),
        ...(args.timeout_ms === undefined ? {} : { timeoutMs: args.timeout_ms }),
      }, exec.signal)
      return {
        timedOut: result.timedOut,
        headSeq: result.headSeq,
        messages: result.messages.map(m => ({
          seq: m.seq,
          channel: m.channel,
          author: m.author,
          timestamp: m.timestamp,
          text: m.text,
          isDone: m.isDone,
          isStall: m.isStall,
        })),
      }
    },
  })), 'tool-swarm.swarm_wait')

  ctx.tools.include(tools)

  // Register `/swarm` Host slash command when `commands` service is available.
  ctx.inject(['commands'], (commandCtx) => {
    commandCtx.effect(() => commandCtx.commands.register({
      definitionId: SWARM_COMMAND_ID,
      name: 'swarm',
      description: 'Run a multi-agent swarm over a shared message board or open the Swarm board',
      input: { hint: '[open|status|<task>]', attachments: false },
      async handler({ agent, rawInput }) {
        const trimmed = rawInput.trim()
        if (trimmed === 'status') {
          if (!ctx.swarm.isActive(agent)) {
            return { kind: 'success', text: 'Swarm is not active on this session. Run `/swarm <task>` to start one.' }
          }
          const snapshot = ctx.swarm.status(agent)
          const working = snapshot.members.filter(m => m.state === 'working').length
          const waiting = snapshot.members.filter(m => m.state === 'waiting').length
          const killed = snapshot.members.filter(m => m.state === 'killed').length
          return {
            kind: 'success',
            text: `Swarm "${snapshot.title}" — ${String(working)} working, ${String(waiting)} waiting, ${String(killed)} killed, #${String(snapshot.headSeq)} posts across ${String(snapshot.channels.length)} channel(s).`,
          }
        }

        const snapshot = await ctx.swarm.activate(agent)
        syncAll()

        if (trimmed === '' || trimmed === 'open') {
          return {
            kind: 'success',
            text: `Swarm mode active ("${snapshot.title}"). Open the Swarm pane to view Overview, Board, and Roster.`,
          }
        }

        const prompt = [
          'Swarm mode has been invoked by the user via `/swarm`.',
          'Act as the swarm coordinator: set a clear title, split the task into non-colliding pieces, spawn workers via `swarm{action: "add"}` (using `workspace: "share"` for concurrent authors), write the Overview plan via `swarm{action: "plan"}`, and coordinate via the shared board.',
          '',
          `User request:\n${trimmed}`,
        ].join('\n')
        agent.followup(createUserMessage({ content: [{ type: 'text', text: prompt }], source: { kind: 'user' } }))
        return {
          kind: 'success',
          text: `Swarm started for: ${trimmed}`,
        }
      },
    }), 'tool-swarm: /swarm command')
  })

  // Register internal skills `swarm-pane` and `swarm-monitor` when `skills` service is available.
  ctx.inject(['skills'], (skillCtx) => {
    skillCtx.effect(() => skillCtx.skills.register({
      name: 'swarm-pane',
      description: 'How the swarm coordinator updates plan.json and screenshot flags for the Swarm UI Overview.',
      source: 'bundled',
      content: SWARM_PANE_SKILL_BODY,
      invocation: { modelInvocable: true, userInvocable: false },
    }), 'tool-swarm: swarm-pane skill')
    skillCtx.effect(() => skillCtx.skills.register({
      name: 'swarm-monitor',
      description: 'Instructions for a dedicated swarm stall monitor worker.',
      source: 'bundled',
      content: SWARM_MONITOR_SKILL_BODY,
      invocation: { modelInvocable: true, userInvocable: false },
    }), 'tool-swarm: swarm-monitor skill')
  })

  syncAll()
}
