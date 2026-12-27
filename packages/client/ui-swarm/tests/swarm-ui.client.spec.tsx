// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SwarmSnapshot } from '@deepseek-ai/dsh-swarm/types'
import { SwarmId } from '@deepseek-ai/dsh-swarm/types'
import { en } from '../src/client/locales.ts'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS } from '../src/client/face.ts'
import { OverviewTab } from '../src/client/OverviewTab.tsx'
import { BoardTab } from '../src/client/BoardTab.tsx'
import { RosterTab } from '../src/client/RosterTab.tsx'
import { createSwarmSource } from '../src/client/source.ts'

afterEach(() => {
  cleanup()
})

const translate: TranslateNS<typeof NS> = (key, params) => {
  const dict: Readonly<Record<string, string>> = en
  let template: string = dict[key] ?? key
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) {
      template = template.replaceAll(`{${k}}`, String(v))
    }
  }
  return template
}

function makeSnapshot(): SwarmSnapshot {
  const rootId = brandString<SessionId>('sess-root')
  return {
    id: SwarmId('sess-root'),
    rootSessionId: rootId,
    title: 'Parser rewrite',
    active: true,
    autoMonitor: true,
    planPath: '/tmp/plan.json',
    plan: {
      goal: { title: 'Rewrite parser cleanly', line: 'Implement new lexer and verify tests.' },
      tasks: { parser: 'Fix failing parser cases', verifier: 'Run test suite' },
      threads: [{ id: 't-1', title: 'Parser core', goal: 'All parser tests green', tasks: ['parser', 'verifier'] }],
      updatedAt: 1000,
    },
    headSeq: 2,
    channels: [
      { name: 'main', topic: 'General', createdBy: 'coordinator', createdAt: 1000, archived: false, subscriberCount: 3 },
      { name: 'parser', topic: 'Parser area', createdBy: 'coordinator', createdAt: 1001, archived: false, subscriberCount: 2 },
    ],
    members: [
      {
        name: 'coordinator',
        role: 'coordinator',
        sessionId: rootId,
        state: 'waiting',
        workspace: 'inherit',
        workspacePath: '/repo',
        channels: [],
        readSeq: 2,
        lastPostSeq: 1,
        createdAt: 1000,
      },
      {
        name: 'parser',
        role: 'worker',
        sessionId: brandString<SessionId>('sess-parser'),
        parentSessionId: rootId,
        addedBy: 'coordinator',
        state: 'working',
        workspace: 'share',
        workspacePath: '/repo/.agents/worktrees/swarm-1-parser',
        workspaceBranch: 'swarm/1/parser',
        channels: ['parser'],
        model: { provider: 'deepseek-official', model: 'deepseek-chat' },
        readSeq: 1,
        createdAt: 1001,
      },
      {
        name: 'verifier',
        role: 'worker',
        sessionId: brandString<SessionId>('sess-verifier'),
        parentSessionId: rootId,
        addedBy: 'coordinator',
        state: 'waiting',
        workspace: 'inherit',
        workspacePath: '/repo',
        channels: [],
        readSeq: 2,
        lastPostSeq: 2,
        createdAt: 1002,
      },
    ],
    messages: [
      {
        seq: 1,
        channel: 'parser',
        author: 'coordinator',
        authorRole: 'coordinator',
        text: '@parser Fix failing cases in parser_test.rs',
        timestamp: 2000,
        mentions: { members: ['parser'], channels: [], all: false },
        isDone: false,
        isStall: false,
        screenshots: [],
      },
      {
        seq: 2,
        channel: 'main',
        author: 'verifier',
        authorRole: 'worker',
        text: '@coordinator [done] All 12 tests passed',
        timestamp: 3000,
        mentions: { members: ['coordinator'], channels: [], all: false },
        isDone: true,
        isStall: false,
        screenshots: [],
      },
    ],
    screenshots: [],
    createdAt: 1000,
    updatedAt: 3000,
  }
}

describe('ui-swarm components and stream source', () => {
  it('streams snapshots lazily via createSwarmSource and cleans up on unsubscribe', async () => {
    const snap = makeSnapshot()
    const disposed = vi.fn()
    const source = createSwarmSource({
      open: () => ({
        dispose: disposed,
        async *[Symbol.asyncIterator]() {
          yield snap
        },
      }),
      subscribeReset: () => () => {},
    })

    const changes = vi.fn()
    const unsub = source.observable.subscribe(changes)
    await Promise.resolve()
    await Promise.resolve()
    expect(source.observable.getSnapshot().snapshot?.title).toBe('Parser rewrite')
    expect(changes).toHaveBeenCalled()
    unsub()
    expect(disposed).toHaveBeenCalled()
  })

  it('renders Overview goal, workstreams, and milestones', () => {
    const snap = makeSnapshot()
    const inspect = vi.fn()
    const navigate = vi.fn()
    render(
      <OverviewTab
        snapshot={snap}
        loadScreenshot={vi.fn()}
        onOpenScreenshot={vi.fn()}
        onNavigate={navigate}
        onInspectWorker={inspect}
        t={translate}
      />,
    )
    expect(screen.getByText('Rewrite parser cleanly')).toBeTruthy()
    expect(screen.getByText('Parser core')).toBeTruthy()
    fireEvent.click(screen.getByText('parser'))
    expect(inspect).toHaveBeenCalledWith(brandString<SessionId>('sess-parser'), snap.rootSessionId)
  })

  it('filters board messages by channel and posts user messages', async () => {
    const snap = makeSnapshot()
    const onPost = vi.fn(async () => {})
    render(
      <BoardTab
        snapshot={snap}
        selectedChannel="parser"
        onSelectChannel={vi.fn()}
        onPostMessage={onPost}
        onCreateChannel={vi.fn(async () => {})}
        onArchiveChannel={vi.fn(async () => {})}
        loadScreenshot={vi.fn()}
        onOpenScreenshot={vi.fn()}
        t={translate}
      />,
    )
    expect(screen.getByText(/Fix failing cases/u)).toBeTruthy()
    expect(screen.queryByText(/All 12 tests passed/u)).toBeNull()

    const input = screen.getByPlaceholderText(/Post to #parser/u)
    fireEvent.change(input, { target: { value: '@parser check edge case' } })
    fireEvent.click(screen.getByText('Post'))
    expect(onPost).toHaveBeenCalledWith('@parser check edge case', 'parser')
  })

  it('confirms worker kill and opens worker chat inspection from Roster', () => {
    const snap = makeSnapshot()
    const onKill = vi.fn(async () => {})
    const onInspect = vi.fn()
    render(
      <RosterTab
        snapshot={snap}
        onListModels={vi.fn(async () => [])}
        onSwitchModel={vi.fn(async () => {})}
        onKillWorker={onKill}
        onInspectWorker={onInspect}
        t={translate}
      />,
    )
    fireEvent.click(screen.getAllByText('Inspect chat')[0]!)
    expect(onInspect).toHaveBeenCalled()

    fireEvent.click(screen.getAllByText('Kill')[0]!)
    fireEvent.click(screen.getByText('Confirm kill'))
    expect(onKill).toHaveBeenCalledWith('parser')
  })
})
