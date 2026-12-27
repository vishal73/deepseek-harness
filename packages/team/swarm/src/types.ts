/**
 * Pure Swarm domain vocabulary shared across Host, tools, and Client UI.
 * Keeps no Cordis `Context` augmentation so browser builds stay isolated from Host types.
 * @module @deepseek-ai/dsh-swarm/types
 */

import type { Branded } from '@deepseek-ai/dsh-brand'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    'swarm/not-active': Record<string, never>
    'swarm/screenshot-not-found': Record<string, never>
  }
}

/** Branded identifier of a Swarm instance (mirrors its coordinator root SessionId). */
export type SwarmId = Branded<'SwarmId'>

/**
 * Brand a string as a {@link SwarmId}.
 * @param id - raw swarm identifier.
 * @returns branded swarm identifier.
 */
export function SwarmId(id: string): SwarmId {
  return id as SwarmId
}

/** Branded identifier of one recorded screenshot in a Swarm timeline. */
export type SwarmScreenshotId = Branded<'SwarmScreenshotId'>

/**
 * Brand a string as a {@link SwarmScreenshotId}.
 * @param id - raw screenshot identifier.
 * @returns branded screenshot identifier.
 */
export function SwarmScreenshotId(id: string): SwarmScreenshotId {
  return id as SwarmScreenshotId
}

/** Workspace isolation mode chosen when adding a worker. */
export type SwarmWorkspaceMode = 'inherit' | 'share' | 'branch'

/** Live lifecycle state reported for a swarm member. */
export type SwarmMemberState = 'waiting' | 'working' | 'stopped' | 'killed'

/** Role classification of a member in the swarm roster. */
export type SwarmMemberRole = 'coordinator' | 'worker' | 'monitor'

/** Board waiting policy when a member is parked in `swarm_wait`. */
export interface SwarmWaitPark {
  /** Whether only explicit mentions/broadcasts wake the member or any visible post does. */
  readonly mode: 'mentions' | 'anything'
  /** Sequence cursor passed to `swarm_wait`. */
  readonly since: number
  /** Wall-clock millisecond timestamp when parking started. */
  readonly parkedAt: number
}

/** Model selection summary displayed for a swarm member. */
export interface SwarmModelRef {
  /** Provider id registered on `ctx.llm`. */
  readonly provider: string
  /** Provider-scoped model id. */
  readonly model: string
  /** Optional reasoning effort level. */
  readonly reasoningEffort?: ReasoningEffortId
}

/** One channel on the shared message board (`main` always exists). */
export interface SwarmChannel {
  /** Lowercase channel slug without leading `#`. */
  readonly name: string
  /** Human-readable purpose of this work area. */
  readonly topic: string
  /** Roster name of the member that created the channel. */
  readonly createdBy: string
  /** Creation timestamp in epoch milliseconds. */
  readonly createdAt: number
  /** Archived channels reject new posts while preserving readable history. */
  readonly archived: boolean
  /** Count of non-killed members currently subscribed to this channel. */
  readonly subscriberCount: number
}

/** One screenshot flagged on a board post via `Screenshot: <path> | <caption>`. */
export interface SwarmScreenshot {
  /** Stable screenshot identifier used for RPC byte retrieval. */
  readonly id: SwarmScreenshotId
  /** Board sequence number of the post that flagged this screenshot. */
  readonly seq: number
  /** Roster name of the posting member. */
  readonly author: string
  /** Channel where the post appeared. */
  readonly channel: string
  /** Resolved absolute path on the host filesystem. */
  readonly path: string
  /** Short description of what changed in this step. */
  readonly caption: string
  /** Detected image MIME type. */
  readonly mimeType: string
  /** Timestamp of the board post in epoch milliseconds. */
  readonly timestamp: number
}

/** Parsed mention targets extracted from a board message. */
export interface SwarmMessageMentions {
  /** Explicit `@name` targets (worker names, group prefixes, or `coordinator`). */
  readonly members: readonly string[]
  /** Explicit `@#channel` targets (without leading `@#`). */
  readonly channels: readonly string[]
  /** Whether `@all` appeared in the message. */
  readonly all: boolean
}

/** One immutable post on the shared Swarm message board. */
export interface SwarmBoardMessage {
  /** Monotonic 1-based sequence number (`#1`, `#2`, ...). */
  readonly seq: number
  /** Target channel name (`main` by default). */
  readonly channel: string
  /** Roster name of the author (`coordinator`, worker name, or `user`). */
  readonly author: string
  /** Author role for presentation styling. */
  readonly authorRole: SwarmMemberRole | 'user'
  /** Raw markdown message body. */
  readonly text: string
  /** Wall-clock timestamp in epoch milliseconds. */
  readonly timestamp: number
  /** Parsed mention targets used for wakeup routing and highlighting. */
  readonly mentions: SwarmMessageMentions
  /** Whether the message is tagged `[done]`. */
  readonly isDone: boolean
  /** Whether the message is tagged `[stall]`. */
  readonly isStall: boolean
  /** Screenshots extracted from `Screenshot: ...` lines in this post. */
  readonly screenshots: readonly SwarmScreenshot[]
}

/** One workstream group in the Swarm Overview plan (`plan.json`). */
export interface SwarmPlanThread {
  /** Stable group identifier. */
  readonly id: string
  /** Short outcome-oriented group title. */
  readonly title: string
  /** One-line description of what this group delivers. */
  readonly goal: string
  /** Roster names of workers belonging to this workstream. */
  readonly tasks: readonly string[]
}

/** Goal header in the Swarm Overview plan (`plan.json`). */
export interface SwarmPlanGoal {
  /** Concise 4-8 word goal title. */
  readonly title: string
  /** One-line summary of the overall approach. */
  readonly line: string
}

/** Structured Overview plan (`plan.json`) matching `swarm_pane/SKILL.md`. */
export interface SwarmPlan {
  /** Swarm goal summary. */
  readonly goal: SwarmPlanGoal
  /** Per-worker concise task descriptions keyed by roster name. */
  readonly tasks: Readonly<Record<string, string>>
  /** 1-6 outcome-oriented workstream groups. */
  readonly threads: readonly SwarmPlanThread[]
  /** Last update timestamp in epoch milliseconds. */
  readonly updatedAt: number
}

/** One member in the swarm roster (coordinator or worker). */
export interface SwarmMember {
  /** Unique roster name (`coordinator` or lowercase worker name). */
  readonly name: string
  /** Optional base group name when spawned via `n` or `tasks` (`<group>-<k>`). */
  readonly group?: string
  /** Role of this member. */
  readonly role: SwarmMemberRole
  /** Bound DSH Session id. */
  readonly sessionId: SessionId
  /** Direct parent Session id when this member is a subagent child. */
  readonly parentSessionId?: SessionId
  /** Roster name of the member that spawned this worker (`coordinator` or another worker). */
  readonly addedBy?: string
  /** Live execution state. */
  readonly state: SwarmMemberState
  /** Workspace isolation mode used to create this worker. */
  readonly workspace: SwarmWorkspaceMode
  /** Working directory path assigned to this member. */
  readonly workspacePath: string
  /** Git branch name when `workspace` is `share` or `branch`. */
  readonly workspaceBranch?: string
  /** Subscribed non-`main` channels (`main` is implicit for every member). */
  readonly channels: readonly string[]
  /** Current or last selected model reference. */
  readonly model?: SwarmModelRef
  /** Initial assignment brief passed to `add`. */
  readonly brief?: string
  /** Highest board sequence number this member has read. */
  readonly readSeq: number
  /** Sequence number of this member's latest post, if any. */
  readonly lastPostSeq?: number
  /** Timestamp of this member's latest post, if any. */
  readonly lastPostAt?: number
  /** Active `swarm_wait` parking state when currently waiting on the board. */
  readonly parkedOn?: SwarmWaitPark
  /** Latest error message if the worker's last turn failed. */
  readonly lastError?: string
  /** Creation timestamp in epoch milliseconds. */
  readonly createdAt: number
  /** Permanent termination timestamp when `state === 'killed'`. */
  readonly killedAt?: number
}

/** Live snapshot streamed to the Swarm UI over Typert RPC. */
export interface SwarmSnapshot {
  /** Swarm identifier (root coordinator Session id). */
  readonly id: SwarmId
  /** Root coordinator Session id. */
  readonly rootSessionId: SessionId
  /** Human-readable swarm title. */
  readonly title: string
  /** Whether swarm mode is active on this session. */
  readonly active: boolean
  /** Whether the built-in stall watchdog is enabled. */
  readonly autoMonitor: boolean
  /** Absolute path to the synced `plan.json` file on disk. */
  readonly planPath: string
  /** Latest parsed `plan.json` Overview structure, when written. */
  readonly plan?: SwarmPlan
  /** Latest board sequence number (`0` when empty). */
  readonly headSeq: number
  /** All channels (`main` first, then created channels). */
  readonly channels: readonly SwarmChannel[]
  /** All roster members (coordinator first, then workers in creation order). */
  readonly members: readonly SwarmMember[]
  /** Complete message board history in ascending `#seq` order. */
  readonly messages: readonly SwarmBoardMessage[]
  /** Chronological screenshot timeline across all board posts. */
  readonly screenshots: readonly SwarmScreenshot[]
  /** Creation timestamp in epoch milliseconds. */
  readonly createdAt: number
  /** Last state mutation timestamp in epoch milliseconds. */
  readonly updatedAt: number
}

/** One selectable model entry returned by `swarm{action: "models"}` and the Roster switcher. */
export interface SwarmModelOption {
  /** Provider identifier. */
  readonly provider: string
  /** Provider display name. */
  readonly providerName: string
  /** Model identifier. */
  readonly model: string
  /** Model display name. */
  readonly displayName: string
  /** Composite `<provider>/<model>` selector accepted by `swarm`. */
  readonly selector: string
  /** Supported reasoning effort levels, if any. */
  readonly reasoningEfforts: readonly ReasoningEffortId[]
  /** Whether this model matches the caller's current active model. */
  readonly current: boolean
}

/** Monitor-oriented status row returned by `read_board{status: true}`. */
export interface SwarmStatusRow {
  /** Member roster name. */
  readonly name: string
  /** Live member state (killed members are excluded from rows and counted separately). */
  readonly state: Exclude<SwarmMemberState, 'killed'>
  /** Active wait mode and sequence cursor, if parked in `swarm_wait`. */
  readonly parkedOn?: SwarmWaitPark
  /** Last read board sequence number. */
  readonly readSeq: number
  /** Last posted board sequence number, if any. */
  readonly lastPostSeq?: number
  /** Last posted timestamp in epoch milliseconds, if any. */
  readonly lastPostAt?: number
  /** Subscribed channels (always includes `main`). */
  readonly channels: readonly string[]
}

/** Complete table returned by `read_board{status: true}`. */
export interface SwarmStatusTable {
  /** Current board head sequence number. */
  readonly headSeq: number
  /** Number of permanently killed workers omitted from `members`. */
  readonly killedCount: number
  /** Live members table. */
  readonly members: readonly SwarmStatusRow[]
}

/** Binary screenshot response returned by `remote.swarm.getScreenshot`. */
export interface SwarmScreenshotPayload {
  /** Image MIME type. */
  readonly mimeType: string
  /** Raw image file bytes transferred via Typert binary codec. */
  readonly bytes: Uint8Array
}

/** Request accepted by `SwarmService.addWorkers`. */
export interface SwarmAddRequest {
  /** Worker name or base prefix when `n > 1` or `tasks` is set. */
  readonly name: string
  /** Public assignment posted on the board and delivered as the worker's first message. */
  readonly brief: string
  /** Optional model selector (`provider/model` or `model`); omitted inherits caller's model. */
  readonly model?: string
  /** Optional reasoning effort override. */
  readonly reasoningEffort?: ReasoningEffortId
  /** Workspace isolation mode (`inherit` default). */
  readonly workspace?: SwarmWorkspaceMode
  /** Optional roster name (or `"coordinator"`) whose conversation history to fork from. */
  readonly fork?: string
  /** Number of homogeneous copies (`<name>-1..n`) to spawn. */
  readonly n?: number
  /** Per-worker slice targets (`<name>-1..k`), each combined with `brief`. */
  readonly tasks?: readonly string[]
  /** Non-`main` channels this worker joins (its first channel becomes its default post target). */
  readonly channels?: readonly string[]
}

/** Request accepted by `SwarmService.switchModel`. */
export interface SwarmSwitchModelRequest {
  /** Target worker name, group prefix, `"all"`, `"coordinator"`, or omitted for caller self. */
  readonly name?: string
  /** Target model selector (`provider/model` or `model`); omitted uses caller's current model. */
  readonly model?: string
  /** Optional reasoning effort override. */
  readonly reasoningEffort?: ReasoningEffortId
  /** Optional explanation posted/recorded when switching models. */
  readonly reason?: string
}

/** Request accepted by `SwarmService.channelOp`. */
export interface SwarmChannelRequest {
  /** Channel operation to execute. */
  readonly op: 'create' | 'list' | 'subscribe' | 'unsubscribe' | 'archive'
  /** Channel slug (required for all ops except `list`). */
  readonly channel?: string
  /** Channel topic for `create`. */
  readonly topic?: string
  /** Member name for `subscribe`/`unsubscribe`. */
  readonly name?: string
}

/** Request accepted by `SwarmService.postMessage`. */
export interface SwarmPostRequest {
  /** Message markdown body. */
  readonly text: string
  /** Target channel name; omitted uses caller's primary channel (`main` for coordinator). */
  readonly channel?: string
}

/** Request accepted by `SwarmService.readBoard`. */
export interface SwarmReadBoardRequest {
  /** Return posts strictly after this sequence number (default `0`). */
  readonly since?: number
  /** Maximum posts returned per page (default `50`, max `200`). */
  readonly limit?: number
  /** Specific channel name, `"*"` for all channels, or omitted for caller's subscribed view. */
  readonly channel?: string
}

/** Result returned by `SwarmService.readBoard`. */
export interface SwarmReadBoardResult {
  /** Current board head sequence number. */
  readonly headSeq: number
  /** Effective channel filter applied. */
  readonly channel: string
  /** Returned messages in ascending `#seq` order. */
  readonly messages: readonly SwarmBoardMessage[]
  /** Whether additional unread posts remain beyond `limit`. */
  readonly hasMore: boolean
}

/** Request accepted by `SwarmService.waitForBoard`. */
export interface SwarmWaitRequest {
  /** Wait for posts strictly after this sequence number. */
  readonly since?: number
  /** If true (default), wake only on explicit `@name`, group `@prefix`, `@all`, or `@#channel`. */
  readonly mentionsOnly?: boolean
  /** Maximum wait duration in milliseconds before returning cleanly. */
  readonly timeoutMs?: number
}

/** Result returned by `SwarmService.waitForBoard`. */
export interface SwarmWaitResult {
  /** Whether the wait returned due to timeout rather than a matching post. */
  readonly timedOut: boolean
  /** Board head sequence number at wake time. */
  readonly headSeq: number
  /** Matching posts that woke the caller (empty on timeout). */
  readonly messages: readonly SwarmBoardMessage[]
}

/** Result returned by `SwarmService.addWorkers`. */
export interface SwarmAddResult {
  /** Newly spawned worker records. */
  readonly added: readonly SwarmMember[]
  /** Board sequence numbers of the brief posts published for the added workers. */
  readonly briefSeqs: readonly number[]
  /** Marker string the coordinator can surface to point the user to the Swarm UI. */
  readonly openBoard: string
}

/** Configuration for the Swarm host runtime plugin. */
export interface Config {
  /** Maximum live (non-killed) workers per swarm; defaults to 16. */
  readonly maxWorkers?: number
  /** Maximum delegation depth allowed for swarm workers (supports worker helpers); defaults to 4. */
  readonly maxDepth?: number
  /** Default `swarm_wait` timeout in milliseconds; defaults to 300_000 (5 minutes). */
  readonly defaultWaitTimeoutMs?: number
  /** Stall watchdog tick interval in milliseconds; defaults to 180_000 (3 minutes). */
  readonly stallCheckIntervalMs?: number
  /** Whether newly activated swarms enable the built-in stall watchdog by default; defaults to true. */
  readonly autoMonitorDefault?: boolean
}
