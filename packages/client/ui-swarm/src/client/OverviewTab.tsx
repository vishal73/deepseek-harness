/** Swarm Overview sub-tab: goal card, outcome threads, screenshot timeline, and recent milestones. */

import { useCallback } from 'react'
import { Button, StateDot, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { StateDotState } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  SwarmBoardMessage,
  SwarmMember,
  SwarmMemberState,
  SwarmScreenshot,
  SwarmScreenshotPayload,
  SwarmSnapshot,
} from '@deepseek-ai/dsh-swarm/types'
import type { NS, SwarmNavParams } from './face.ts'
import { ScreenshotThumb } from './ScreenshotThumb.tsx'
import css from './SwarmPane.module.css'

/** Map Swarm member state to the shared `StateDot` semantic state. */
export function memberDotState(state: SwarmMemberState): StateDotState {
  switch (state) {
    case 'working': return 'ongoing'
    case 'waiting': return 'idle'
    case 'stopped': return 'warning'
    case 'killed': return 'error'
  }
}

interface HighlightRowProps {
  readonly message: SwarmBoardMessage
  readonly onNavigate: (params: SwarmNavParams) => void
  readonly t: TranslateNS<typeof NS>
}

function HighlightRow({ message, onNavigate, t }: HighlightRowProps) {
  const handleView = useCallback((): void => {
    onNavigate({ tab: 'board', channel: message.channel, seq: message.seq })
  }, [message.channel, message.seq, onNavigate])

  return (
    <div className={css.highlightRow}>
      {message.isDone && <Tag tone="success">{t('status.done')}</Tag>}
      {message.isStall && <Tag tone="warning">{t('status.stall')}</Tag>}
      <span className={css.workerChipName}>{message.author}</span>
      <span className={css.highlightText}>{message.text.replace(/\s+/gu, ' ')}</span>
      <Button variant="ghost" onClick={handleView}>
        {t('overview.viewOnBoard', { seq: message.seq })}
      </Button>
    </div>
  )
}

/** Props for {@link OverviewTab}. */
export interface OverviewTabProps {
  /** Live Swarm snapshot. */
  readonly snapshot: SwarmSnapshot
  /** Binary loader for timeline screenshots. */
  readonly loadScreenshot: (screenshotId: string) => Promise<SwarmScreenshotPayload>
  /** Open one screenshot inside the shared lightbox. */
  readonly onOpenScreenshot: (shot: SwarmScreenshot, url: string) => void
  /** Jump to another sub-tab with optional highlight target. */
  readonly onNavigate: (params: SwarmNavParams) => void
  /** Open a worker's live conversation in a split pane. */
  readonly onInspectWorker: (workerSessionId: SessionId, parentSessionId?: SessionId) => void
  /** Localized translator. */
  readonly t: TranslateNS<typeof NS>
}

interface ThreadDisplay {
  readonly id: string
  readonly title: string
  readonly goal: string
  readonly workers: readonly SwarmMember[]
  readonly doneCount: number
}

function workerHasDonePost(messages: readonly SwarmBoardMessage[], workerName: string): boolean {
  return messages.some(msg => msg.author === workerName && msg.isDone)
}

/**
 * Render the Swarm Overview: goal header, outcome threads with worker chips,
 * screenshot timeline, and recent `[done]`/`[stall]`/handoff highlights.
 * @param props - snapshot, callbacks, and translator.
 * @returns Overview sub-tab content.
 */
export function OverviewTab({
  snapshot, loadScreenshot, onOpenScreenshot, onNavigate, onInspectWorker, t,
}: OverviewTabProps) {
  const workers = snapshot.members.filter(m => m.role !== 'coordinator')
  const workingCount = snapshot.members.filter(m => m.state === 'working').length
  const waitingCount = snapshot.members.filter(m => m.state === 'waiting').length
  const memberByName = new Map(snapshot.members.map(m => [m.name, m]))

  const assigned = new Set<string>()
  const threads: ThreadDisplay[] = []
  if (snapshot.plan !== undefined) {
    for (const thread of snapshot.plan.threads) {
      const threadWorkers: SwarmMember[] = []
      for (const workerName of thread.tasks) {
        const match = memberByName.get(workerName)
        if (match !== undefined) {
          threadWorkers.push(match)
          assigned.add(workerName)
        }
      }
      const doneCount = threadWorkers.filter(w => workerHasDonePost(snapshot.messages, w.name)).length
      threads.push({
        id: thread.id,
        title: thread.title,
        goal: thread.goal,
        workers: threadWorkers,
        doneCount,
      })
    }
  }
  const unassigned = workers.filter(w => !assigned.has(w.name))
  if (unassigned.length > 0) {
    threads.push({
      id: '__unassigned',
      title: t('overview.unassignedThread'),
      goal: t('overview.unassignedGoal'),
      workers: unassigned,
      doneCount: unassigned.filter(w => workerHasDonePost(snapshot.messages, w.name)).length,
    })
  }

  const highlights = [...snapshot.messages]
    .reverse()
    .filter(msg => msg.isDone || msg.isStall || msg.mentions.members.includes('coordinator'))
    .slice(0, 6)

  const goalTitle = snapshot.plan?.goal.title ?? snapshot.title
  const goalLine = snapshot.plan?.goal.line ?? t('overview.goalDefaultLine')

  return (
    <div className={css.body}>
      <section className={css.goalCard}>
        <h3 className={css.goalTitle}>{goalTitle}</h3>
        <p className={css.goalLine}>{goalLine}</p>
        {snapshot.plan === undefined && <p className={css.planHint}>{t('overview.planHint')}</p>}
        <div className={css.kpiRow}>
          <Tag tone={workingCount > 0 ? 'info' : 'neutral'}>{t('kpi.working', { count: workingCount })}</Tag>
          <Tag tone="neutral">{t('kpi.waiting', { count: waitingCount })}</Tag>
          <Tag tone="outline">{t('kpi.posts', { count: snapshot.messages.length })}</Tag>
          <Tag tone="outline">{t('kpi.channels', { count: snapshot.channels.length })}</Tag>
          {snapshot.screenshots.length > 0 && (
            <Tag tone="outline">{t('kpi.screenshots', { count: snapshot.screenshots.length })}</Tag>
          )}
        </div>
      </section>

      <section className={css.section}>
        <div className={css.sectionHeader}>
          <h4 className={css.sectionTitle}>{t('overview.threadsHeading')}</h4>
        </div>
        {threads.length === 0 ? (
          <p className={css.mutedNote}>{t('overview.noWorkers')}</p>
        ) : (
          <div className={css.threadsGrid}>
            {threads.map(thread => (
              <div key={thread.id} className={css.threadCard}>
                <div className={css.threadTop}>
                  <h5 className={css.threadTitle}>{thread.title}</h5>
                  {thread.workers.length > 0 && (
                    <Tag tone={thread.doneCount === thread.workers.length ? 'success' : 'neutral'}>
                      {t('overview.threadProgress', { done: thread.doneCount, total: thread.workers.length })}
                    </Tag>
                  )}
                </div>
                <p className={css.threadGoal}>{thread.goal}</p>
                <div className={css.workerChipList}>
                  {thread.workers.map((worker) => {
                    const taskLabel = snapshot.plan?.tasks[worker.name] ?? worker.brief ?? worker.workspacePath
                    return (
                      <button
                        key={worker.name}
                        type="button"
                        className={css.workerChip}
                        onClick={() => { onInspectWorker(worker.sessionId, worker.parentSessionId) }}
                      >
                        <StateDot state={memberDotState(worker.state)} />
                        <span className={css.workerChipName}>{worker.name}</span>
                        <span className={css.workerChipTask}>{taskLabel}</span>
                        {workerHasDonePost(snapshot.messages, worker.name) && (
                          <Tag tone="success">{t('status.done')}</Tag>
                        )}
                      </button>
                    )
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className={css.section}>
        <div className={css.sectionHeader}>
          <h4 className={css.sectionTitle}>{t('overview.timelineHeading')}</h4>
        </div>
        {snapshot.screenshots.length === 0 ? (
          <p className={css.mutedNote}>{t('overview.timelineEmpty')}</p>
        ) : (
          <div className={css.timelineStrip}>
            {snapshot.screenshots.map(shot => (
              <ScreenshotThumb
                key={shot.id}
                shot={shot}
                loadScreenshot={loadScreenshot}
                onOpen={onOpenScreenshot}
                t={t}
              />
            ))}
          </div>
        )}
      </section>

      <section className={css.section}>
        <div className={css.sectionHeader}>
          <h4 className={css.sectionTitle}>{t('overview.highlightsHeading')}</h4>
        </div>
        {highlights.length === 0 ? (
          <p className={css.mutedNote}>{t('overview.highlightsEmpty')}</p>
        ) : (
          <div className={css.highlightList}>
            {highlights.map(msg => (
              <HighlightRow
                key={msg.seq}
                message={msg}
                onNavigate={onNavigate}
                t={t}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
