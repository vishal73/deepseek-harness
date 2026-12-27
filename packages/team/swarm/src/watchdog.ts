/**
 * In-process Swarm stall watchdog implementing the `swarm_monitor` heuristics.
 * Uses unref'd timers inside `withoutInitiator`, respects paused approval waits,
 * deduplicates alerts, caps repeats at 3, and goes dormant when work finishes or goes quiet.
 */

import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { COORDINATOR_NAME, MAIN_CHANNEL, memberMatchesMention } from './mentions.ts'
import type { SwarmBoardMessage, SwarmMember } from './types.ts'

/** Live view of one Swarm needed by the stall watchdog on each tick. */
export interface WatchdogSwarmView {
  /** Coordinator root Session id. */
  readonly rootSessionId: SessionId
  /** Whether the swarm is active and has auto-monitor enabled. */
  readonly active: boolean
  /** Whether the built-in watchdog is enabled for this swarm. */
  readonly autoMonitor: boolean
  /** Current board head sequence number. */
  readonly headSeq: number
  /** Current roster members. */
  readonly members: readonly SwarmMember[]
  /** Recent board messages in ascending `#seq` order. */
  readonly messages: readonly SwarmBoardMessage[]
  /** Whether any live member is currently paused waiting on user approval or question. */
  readonly hasPausedMember: boolean
}

/** Diagnosis produced when a stall is detected. */
export interface StallDiagnosis {
  /** Target roster member to wake (`coordinator` or unanswered worker name). */
  readonly target: string
  /** Concise `[stall]` message referencing exact `#seq` numbers. */
  readonly text: string
  /** Stable signature used to deduplicate repeated alerts for the same stall. */
  readonly signature: string
}

interface SwarmWatchState {
  timer?: ReturnType<typeof setTimeout> | undefined
  dormant: boolean
  lastAlertSignature?: string | undefined
  lastAlertCount: number
  ticksSinceAlert: number
  unchangedTicks: number
  lastObservedHeadSeq: number
  pingedWorkers: Map<string, number>
}

const MAX_STALL_ALERTS_PER_SIGNATURE = 3
const REPEAT_ALERT_AFTER_TICKS = 3
const DORMANT_AFTER_UNCHANGED_TICKS = 5

function formatTime(ms: number): string {
  const date = new Date(ms)
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

/**
 * Evaluate whether a Swarm is stalled and return the single member who can unstick it.
 * @param view - current live view of the swarm.
 * @param pingedWorkers - map of worker names already re-pinged for an unanswered mention `#seq`.
 * @returns diagnosis if stalled, else undefined.
 */
export function diagnoseSwarmStall(
  view: WatchdogSwarmView,
  pingedWorkers: ReadonlyMap<string, number>,
): StallDiagnosis | undefined {
  if (!view.active || !view.autoMonitor) return undefined
  if (view.hasPausedMember) return undefined

  const liveWorkers = view.members.filter(member => member.role === 'worker' && member.state !== 'killed')
  const coordinator = view.members.find(member => member.role === 'coordinator')
  if (coordinator === undefined || liveWorkers.length === 0) return undefined

  // If anyone (coordinator or any live worker) is actively working, it is not a stall.
  if (coordinator.state === 'working' || liveWorkers.some(member => member.state === 'working')) {
    return undefined
  }

  // If the coordinator already posted `[done]` at or after the last non-stall post, work is finished.
  const latestSubstantive = [...view.messages].reverse().find(msg => !msg.isStall)
  if (latestSubstantive === undefined) return undefined
  if (latestSubstantive.author === COORDINATOR_NAME && latestSubstantive.isDone) return undefined

  const sinceText = formatTime(latestSubstantive.timestamp)

  // 1. Check for an unanswered @mention to a waiting/stopped worker.
  for (const worker of liveWorkers) {
    const latestMention = [...view.messages]
      .reverse()
      .find(msg =>
        !msg.isStall
        && msg.author !== worker.name
        && msg.mentions.members.some(target => memberMatchesMention(worker.name, worker.group, target)),
      )
    if (latestMention === undefined) continue
    const lastPostSeq = worker.lastPostSeq ?? 0
    if (latestMention.seq > lastPostSeq) {
      const previouslyPingedSeq = pingedWorkers.get(worker.name)
      if (previouslyPingedSeq === latestMention.seq) {
        return {
          target: COORDINATOR_NAME,
          text: `@${COORDINATOR_NAME} [stall] @${worker.name} has not answered #${String(latestMention.seq)} after a stall re-ping (idle since ${sinceText}); it may have hit a failure or quota limit — inspect or switch its model.`,
          signature: `unanswered-escalate:${worker.name}:${String(latestMention.seq)}`,
        }
      }
      return {
        target: worker.name,
        text: `@${worker.name} [stall] #${String(latestMention.seq)} is waiting on your reply (swarm idle since ${sinceText}).`,
        signature: `unanswered:${worker.name}:${String(latestMention.seq)}`,
      }
    }
  }

  // 2. Check for results or posts after coordinator's read cursor that went unaddressed or unread.
  const unreadForCoordinator = view.messages.filter(
    msg => !msg.isStall && msg.author !== COORDINATOR_NAME && msg.seq > coordinator.readSeq,
  )
  if (unreadForCoordinator.length > 0) {
    const seqs = unreadForCoordinator.slice(-4).map(msg => `#${String(msg.seq)} (${msg.author})`).join(', ')
    return {
      target: COORDINATOR_NAME,
      text: `@${COORDINATOR_NAME} [stall] unread board post(s) ${seqs} with every member idle since ${sinceText}.`,
      signature: `coord-unread:${String(unreadForCoordinator[unreadForCoordinator.length - 1]?.seq ?? 0)}`,
    }
  }

  // 3. Check for unaddressed worker result posted in an area channel or main after coordinator's last post.
  const coordLastPost = coordinator.lastPostSeq ?? 0
  const unaddressedResults = view.messages.filter(
    msg =>
      !msg.isStall
      && msg.author !== COORDINATOR_NAME
      && msg.seq > coordLastPost
      && !msg.mentions.members.includes(COORDINATOR_NAME)
      && !msg.mentions.all,
  )
  const last = unaddressedResults[unaddressedResults.length - 1]
  if (last !== undefined) {
    const channelNote = last.channel === MAIN_CHANNEL ? '' : ` in #${last.channel}`
    return {
      target: COORDINATOR_NAME,
      text: `@${COORDINATOR_NAME} [stall] #${String(last.seq)} (${last.author}${channelNote}) was posted without addressing a next owner; everyone has been waiting since ${sinceText}.`,
      signature: `unaddressed:${String(last.seq)}`,
    }
  }

  // 4. Generic idle stall: everyone is waiting while the latest substantive post wasn't coordinator [done].
  const summary = liveWorkers
    .map(worker => `${worker.name}(last:${worker.lastPostSeq === undefined ? 'none' : `#${String(worker.lastPostSeq)}`})`)
    .join(', ')
  return {
    target: COORDINATOR_NAME,
    text: `@${COORDINATOR_NAME} [stall] all members are waiting since ${sinceText} (head #${String(view.headSeq)}): ${summary}.`,
    signature: `idle:${String(view.headSeq)}`,
  }
}

/** Manages per-Swarm stall timers with automatic dormancy and wakeup on board activity. */
export class SwarmWatchdog {
  private readonly states = new Map<SessionId, SwarmWatchState>()
  private disposed = false

  constructor(
    private readonly intervalMs: number,
    private readonly inspect: (rootSessionId: SessionId) => WatchdogSwarmView | undefined,
    private readonly emitStall: (rootSessionId: SessionId, diagnosis: StallDiagnosis) => Promise<void>,
  ) {}

  /**
   * Ensure the watchdog is armed for an active Swarm (waking from dormancy if needed).
   * @param rootSessionId - coordinator root Session id.
   */
  poke(rootSessionId: SessionId): void {
    if (this.disposed) return
    const view = this.inspect(rootSessionId)
    if (view === undefined || !view.active || !view.autoMonitor) {
      this.stop(rootSessionId)
      return
    }
    let state = this.states.get(rootSessionId)
    if (state === undefined) {
      state = {
        dormant: false,
        lastAlertCount: 0,
        ticksSinceAlert: 0,
        unchangedTicks: 0,
        lastObservedHeadSeq: view.headSeq,
        pingedWorkers: new Map(),
      }
      this.states.set(rootSessionId, state)
    }
    state.dormant = false
    if (view.headSeq !== state.lastObservedHeadSeq) {
      state.lastObservedHeadSeq = view.headSeq
      state.unchangedTicks = 0
      state.ticksSinceAlert = 0
    }
    this.scheduleNext(rootSessionId, state)
  }

  /**
   * Stop and clear watchdog state for a Swarm.
   * @param rootSessionId - coordinator root Session id.
   */
  stop(rootSessionId: SessionId): void {
    const state = this.states.get(rootSessionId)
    if (state === undefined) return
    if (state.timer !== undefined) clearTimeout(state.timer)
    this.states.delete(rootSessionId)
  }

  /** Dispose every timer owned by this watchdog. */
  dispose(): void {
    this.disposed = true
    for (const state of this.states.values()) {
      if (state.timer !== undefined) clearTimeout(state.timer)
    }
    this.states.clear()
  }

  private scheduleNext(rootSessionId: SessionId, state: SwarmWatchState): void {
    if (this.disposed || state.dormant || state.timer !== undefined) return
    const timer = setTimeout(() => {
      state.timer = undefined
      void this.tick(rootSessionId, state)
    }, this.intervalMs)
    timer.unref()
    state.timer = timer
  }

  private async tick(rootSessionId: SessionId, state: SwarmWatchState): Promise<void> {
    if (this.disposed) return
    const view = this.inspect(rootSessionId)
    if (view === undefined || !view.active || !view.autoMonitor) {
      this.stop(rootSessionId)
      return
    }
    const liveWorkers = view.members.filter(member => member.role === 'worker' && member.state !== 'killed')
    const latestSubstantive = [...view.messages].reverse().find(msg => !msg.isStall)
    if (liveWorkers.length === 0 || (latestSubstantive?.author === COORDINATOR_NAME && latestSubstantive.isDone)) {
      state.dormant = true
      return
    }
    const anyoneWorking = view.members.some(member => member.state === 'working')
    if (anyoneWorking) {
      state.unchangedTicks = 0
      this.scheduleNext(rootSessionId, state)
      return
    }

    if (view.headSeq === state.lastObservedHeadSeq) state.unchangedTicks += 1
    else {
      state.lastObservedHeadSeq = view.headSeq
      state.unchangedTicks = 0
    }

    const diagnosis = diagnoseSwarmStall(view, state.pingedWorkers)
    if (diagnosis === undefined) {
      if (state.unchangedTicks >= DORMANT_AFTER_UNCHANGED_TICKS) {
        state.dormant = true
        return
      }
      this.scheduleNext(rootSessionId, state)
      return
    }

    if (state.lastAlertSignature === diagnosis.signature) {
      state.ticksSinceAlert += 1
      if (state.lastAlertCount >= MAX_STALL_ALERTS_PER_SIGNATURE) {
        if (state.unchangedTicks >= DORMANT_AFTER_UNCHANGED_TICKS) {
          state.dormant = true
          return
        }
        this.scheduleNext(rootSessionId, state)
        return
      }
      if (state.ticksSinceAlert < REPEAT_ALERT_AFTER_TICKS) {
        this.scheduleNext(rootSessionId, state)
        return
      }
      state.ticksSinceAlert = 0
      state.lastAlertCount += 1
    } else {
      state.lastAlertSignature = diagnosis.signature
      state.lastAlertCount = 1
      state.ticksSinceAlert = 0
    }

    if (diagnosis.target !== COORDINATOR_NAME) {
      const seqMatch = /^unanswered:[^:]+:(\d+)$/u.exec(diagnosis.signature)
      if (seqMatch?.[1]) state.pingedWorkers.set(diagnosis.target, Number(seqMatch[1]))
    }

    try {
      await this.emitStall(rootSessionId, diagnosis)
    } catch (_emitFailed) {
      // A transient wake error will be reconsidered on the next tick.
    }
    this.scheduleNext(rootSessionId, state)
  }
}
