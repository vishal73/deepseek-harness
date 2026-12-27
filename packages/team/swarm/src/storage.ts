/** Durable Swarm persistence via `ctx.storageDomain` and `<DSH_HOME>/swarms/<sessionId>/plan.json` sync. */

import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { brandString } from '@deepseek-ai/dsh-brand'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { SwarmError } from './error.ts'
import type { SwarmPlan, SwarmScreenshotId } from './types.ts'
import { SwarmId } from './types.ts'

const sessionIdSchema = z.string().min(1).transform(brandString<SessionId>)
const swarmIdSchema = z.string().min(1).transform(SwarmId)
const screenshotIdSchema = z.string().min(1).transform(brandString<SwarmScreenshotId>)
const reasoningEffortSchema = z.string().min(1).transform(brandString<ReasoningEffortId>)

const modelRefSchema = z.object({
  provider: z.string().min(1),
  model: z.string().min(1),
  reasoningEffort: reasoningEffortSchema.optional(),
}).strict()

const storedChannelSchema = z.object({
  name: z.string().min(1),
  topic: z.string(),
  createdBy: z.string().min(1),
  createdAt: z.number().int().nonnegative(),
  archived: z.boolean(),
}).strict()

const screenshotSchema = z.object({
  id: screenshotIdSchema,
  seq: z.number().int().positive(),
  author: z.string().min(1),
  channel: z.string().min(1),
  path: z.string().min(1),
  caption: z.string(),
  mimeType: z.string().min(1),
  timestamp: z.number().int().nonnegative(),
}).strict()

const mentionsSchema = z.object({
  members: z.array(z.string().min(1)),
  channels: z.array(z.string().min(1)),
  all: z.boolean(),
}).strict()

const boardMessageSchema = z.object({
  seq: z.number().int().positive(),
  channel: z.string().min(1),
  author: z.string().min(1),
  authorRole: z.enum(['coordinator', 'worker', 'monitor', 'user']),
  text: z.string(),
  timestamp: z.number().int().nonnegative(),
  mentions: mentionsSchema,
  isDone: z.boolean(),
  isStall: z.boolean(),
  screenshots: z.array(screenshotSchema),
}).strict()

/** Schema validating `plan.json` written by the coordinator or `swarm{action: "plan"}`. */
export const swarmPlanInputSchema = z.object({
  goal: z.object({
    title: z.string().trim().min(1).max(160),
    line: z.string().trim().min(1).max(240),
  }).strict(),
  tasks: z.record(z.string().min(1), z.string().trim().min(1).max(240)),
  threads: z.array(z.object({
    id: z.string().trim().min(1).max(64),
    title: z.string().trim().min(1).max(120),
    goal: z.string().trim().min(1).max(240),
    tasks: z.array(z.string().min(1)),
  }).strict()).min(1).max(12),
}).strict()

const storedPlanSchema = swarmPlanInputSchema.extend({
  updatedAt: z.number().int().nonnegative(),
}).strict()

const storedMemberSchema = z.object({
  name: z.string().min(1),
  group: z.string().min(1).optional(),
  role: z.enum(['coordinator', 'worker', 'monitor']),
  sessionId: sessionIdSchema,
  parentSessionId: sessionIdSchema.optional(),
  addedBy: z.string().min(1).optional(),
  killed: z.boolean(),
  workspace: z.enum(['inherit', 'share', 'branch']),
  workspacePath: z.string(),
  workspaceBranch: z.string().min(1).optional(),
  workspaceRepoRoot: z.string().min(1).optional(),
  channels: z.array(z.string().min(1)),
  model: modelRefSchema.optional(),
  brief: z.string().optional(),
  readSeq: z.number().int().nonnegative(),
  lastPostSeq: z.number().int().positive().optional(),
  lastPostAt: z.number().int().nonnegative().optional(),
  lastError: z.string().optional(),
  createdAt: z.number().int().nonnegative(),
  killedAt: z.number().int().nonnegative().optional(),
}).strict()

/** Durable persisted Swarm record keyed by coordinator root SessionId. */
export const swarmRecordSchema = z.object({
  id: swarmIdSchema,
  rootSessionId: sessionIdSchema,
  title: z.string(),
  active: z.boolean(),
  autoMonitor: z.boolean(),
  headSeq: z.number().int().nonnegative(),
  channels: z.array(storedChannelSchema),
  members: z.array(storedMemberSchema),
  messages: z.array(boardMessageSchema),
  plan: storedPlanSchema.optional(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
}).strict()

/** Durable persisted plan entry inside {@link SwarmRecord}. */
export type StoredSwarmPlan = z.infer<typeof storedPlanSchema>

/** Durable persisted record for one Swarm instance. */
export type SwarmRecord = z.infer<typeof swarmRecordSchema>

/** Durable persisted member entry inside {@link SwarmRecord}. */
export type StoredSwarmMember = z.infer<typeof storedMemberSchema>

/** Durable persisted channel entry inside {@link SwarmRecord}. */
export type StoredSwarmChannel = z.infer<typeof storedChannelSchema>

/** Input shape accepted when updating `plan.json`. */
export type SwarmPlanInput = z.infer<typeof swarmPlanInputSchema>

/** Storage domain definition for durable Swarm state. */
export const swarmDomain = defineDomain({
  name: 'swarm',
  version: 1,
  invalidRecords: 'backup-and-skip',
  tables: {
    swarms: domainTable<SessionId, SwarmRecord>(swarmRecordSchema),
  },
})

/**
 * Resolve the canonical on-disk `plan.json` path for a coordinator root Session.
 * @param rootSessionId - coordinator root Session id.
 * @returns absolute path under `$DSH_HOME/swarms/<safeSessionId>/plan.json`.
 */
export function resolvePlanFilePath(rootSessionId: SessionId): string {
  const safeId = rootSessionId.replace(/[^A-Za-z0-9._-]/gu, '_')
  return join(resolveDshHome(), 'swarms', safeId, 'plan.json')
}

/**
 * Parse and validate raw `plan.json` content into a {@link SwarmPlan}.
 * @param raw - raw parsed JSON object.
 * @param updatedAt - timestamp to record.
 * @returns validated plan object.
 * @throws {@link SwarmError} `SWARM_INVALID_PLAN` when schema validation fails.
 */
export function parseSwarmPlan(raw: unknown, updatedAt: number): StoredSwarmPlan {
  const parsed = swarmPlanInputSchema.safeParse(raw)
  if (!parsed.success) {
    const detail = parsed.error.issues.map(issue => `${issue.path.join('.') || 'plan'}: ${issue.message}`).join('; ')
    throw new SwarmError(`Invalid swarm plan: ${detail}`, 'SWARM_INVALID_PLAN')
  }
  return { ...parsed.data, updatedAt }
}

/**
 * Try reading `plan.json` from disk if present and valid; returns undefined if absent or invalid.
 * @param planPath - absolute `plan.json` file path.
 * @returns parsed plan or undefined.
 */
export function readPlanFileIfPresent(planPath: string): StoredSwarmPlan | undefined {
  if (!existsSync(planPath)) return undefined
  try {
    const text = readFileSync(planPath, 'utf8')
    const parsed: unknown = JSON.parse(text)
    return parseSwarmPlan(parsed, Date.now())
  } catch (_invalidPlan) {
    // Incomplete or malformed on-disk edits keep the previous valid plan until fixed.
    return undefined
  }
}

/**
 * Atomically write `plan.json` to disk so tools and editors see the latest Overview plan.
 * @param planPath - absolute `plan.json` path.
 * @param plan - validated plan to persist.
 */
export async function writePlanFile(planPath: string, plan: SwarmPlan): Promise<void> {
  mkdirSync(dirname(planPath), { recursive: true, mode: 0o700 })
  const payload: SwarmPlanInput = {
    goal: plan.goal,
    tasks: { ...plan.tasks },
    threads: plan.threads.map(thread => ({
      id: thread.id,
      title: thread.title,
      goal: thread.goal,
      tasks: [...thread.tasks],
    })),
  }
  await writeFileAtomic(planPath, `${JSON.stringify(payload, undefined, 2)}\n`, { mode: 0o600 })
}
