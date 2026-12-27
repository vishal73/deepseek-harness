import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import {
  hasDoneTag,
  hasStallTag,
  memberMatchesMention,
  normalizeChannelName,
  parseMentions,
  parseScreenshotLines,
  toSubagentName,
  validateWorkerName,
} from '../src/mentions.ts'
import { parseSwarmPlan } from '../src/storage.ts'
import type { SwarmBoardMessage, SwarmMember } from '../src/types.ts'
import { diagnoseSwarmStall, type WatchdogSwarmView } from '../src/watchdog.ts'

describe('swarm mentions, names, and screenshot parsing', () => {
  it('validates worker names and rejects reserved names', () => {
    expect(validateWorkerName('parser')).toBe('parser')
    expect(validateWorkerName('worker_1-a')).toBe('worker_1-a')
    expect(() => validateWorkerName('all')).toThrow(/reserved/u)
    expect(() => validateWorkerName('coordinator')).toThrow(/reserved/u)
    expect(() => validateWorkerName('coordinator-2')).toThrow(/reserved/u)
    expect(() => validateWorkerName('BadName')).toThrow(/Invalid worker name/u)
    expect(toSubagentName('my_worker')).toBe('sw-my-worker')
  })

  it('normalizes channels and extracts mentions outside code spans', () => {
    expect(normalizeChannelName('#parser')).toBe('parser')
    expect(normalizeChannelName('ui_tests')).toBe('ui_tests')
    expect(() => normalizeChannelName('#Bad Channel')).toThrow(/Invalid channel name/u)

    const parsed = parseMentions(
      '@parser @#ui please align with `@ignored` and ```\n@also-ignored\n``` then notify @all and @coordinator',
    )
    expect(parsed.members).toEqual(['parser', 'coordinator'])
    expect(parsed.channels).toEqual(['ui'])
    expect(parsed.all).toBe(true)
    expect(memberMatchesMention('worker-1', 'worker', 'worker')).toBe(true)
    expect(memberMatchesMention('worker-1', 'worker', 'worker-1')).toBe(true)
    expect(memberMatchesMention('worker-1', 'worker', 'worker-2')).toBe(false)
  })

  it('detects [done], [stall], and Screenshot lines', () => {
    expect(hasDoneTag('@coordinator [done] tests pass')).toBe(true)
    expect(hasStallTag('@verifier [stall] #4 is waiting')).toBe(true)
    const shots = parseScreenshotLines([
      'Updated the layout.',
      'Screenshot: /tmp/step1.png | Dark mode overview card',
      'Screenshot: relative/ignored.png | Relative paths ignored',
      'Screenshot: /tmp/step2.webp | After sidebar fix',
    ].join('\n'))
    expect(shots).toHaveLength(2)
    expect(shots[0]).toEqual({ path: '/tmp/step1.png', caption: 'Dark mode overview card', mimeType: 'image/png' })
    expect(shots[1]).toEqual({ path: '/tmp/step2.webp', caption: 'After sidebar fix', mimeType: 'image/webp' })
  })

  it('validates Overview plan.json structure', () => {
    const plan = parseSwarmPlan({
      goal: { title: 'Ship Swarm UI', line: 'Build runtime, tools, and sidebar pane.' },
      tasks: { parser: 'Build mention parser', ui: 'Build Overview tab' },
      threads: [{ id: 't-core', title: 'Core swarm', goal: 'Deliver runtime and UI', tasks: ['parser', 'ui'] }],
    }, 1234)
    expect(plan.updatedAt).toBe(1234)
    expect(plan.threads[0]?.tasks).toEqual(['parser', 'ui'])
    expect(() => parseSwarmPlan({ goal: { title: '', line: 'x' }, tasks: {}, threads: [] }, 1)).toThrow(/Invalid swarm plan/u)
  })
})

describe('swarm stall watchdog diagnosis', () => {
  const rootId = brandString<SessionId>('root-session')

  function makeMember(overrides: Partial<SwarmMember> & { name: string }): SwarmMember {
    return {
      role: overrides.name === 'coordinator' ? 'coordinator' : 'worker',
      sessionId: brandString<SessionId>(`s-${overrides.name}`),
      state: 'waiting',
      workspace: 'inherit',
      workspacePath: '/repo',
      channels: [],
      readSeq: 0,
      createdAt: 1_000,
      ...overrides,
    }
  }

  function makeMessage(seq: number, author: string, text: string, channel = 'main'): SwarmBoardMessage {
    return {
      seq,
      channel,
      author,
      authorRole: author === 'coordinator' ? 'coordinator' : 'worker',
      text,
      timestamp: 10_000 + seq * 1_000,
      mentions: parseMentions(text),
      isDone: hasDoneTag(text),
      isStall: hasStallTag(text),
      screenshots: [],
    }
  }

  it('does not flag a stall while any member is working or paused on approval', () => {
    const view: WatchdogSwarmView = {
      rootSessionId: rootId,
      active: true,
      autoMonitor: true,
      headSeq: 1,
      members: [makeMember({ name: 'coordinator', readSeq: 1 }), makeMember({ name: 'parser', state: 'working' })],
      messages: [makeMessage(1, 'coordinator', '@parser implement parser')],
      hasPausedMember: false,
    }
    expect(diagnoseSwarmStall(view, new Map())).toBeUndefined()
    expect(diagnoseSwarmStall({
      ...view,
      members: [makeMember({ name: 'coordinator', readSeq: 1 }), makeMember({ name: 'parser', state: 'waiting' })],
      hasPausedMember: true,
    }, new Map())).toBeUndefined()
  })

  it('re-pings an unanswered worker first and escalates to coordinator on repeat', () => {
    const view: WatchdogSwarmView = {
      rootSessionId: rootId,
      active: true,
      autoMonitor: true,
      headSeq: 1,
      members: [
        makeMember({ name: 'coordinator', readSeq: 1, lastPostSeq: 1 }),
        makeMember({ name: 'parser', readSeq: 1 }),
      ],
      messages: [makeMessage(1, 'coordinator', '@parser implement parser')],
      hasPausedMember: false,
    }
    const first = diagnoseSwarmStall(view, new Map())
    expect(first?.target).toBe('parser')
    expect(first?.text).toContain('#1')

    const escalated = diagnoseSwarmStall(view, new Map([['parser', 1]]))
    expect(escalated?.target).toBe('coordinator')
    expect(escalated?.text).toContain('parser')
  })

  it('goes quiet after coordinator posts [done]', () => {
    const view: WatchdogSwarmView = {
      rootSessionId: rootId,
      active: true,
      autoMonitor: true,
      headSeq: 2,
      members: [
        makeMember({ name: 'coordinator', readSeq: 2, lastPostSeq: 2 }),
        makeMember({ name: 'parser', readSeq: 2, lastPostSeq: 1 }),
      ],
      messages: [
        makeMessage(1, 'parser', '@coordinator [done] finished'),
        makeMessage(2, 'coordinator', '[done] all work complete'),
      ],
      hasPausedMember: false,
    }
    expect(diagnoseSwarmStall(view, new Map())).toBeUndefined()
  })
})
