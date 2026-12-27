/**
 * Browser plugin entry for `@deepseek-ai/dsh-client-ui-swarm`.
 * Registers the right-sidebar Swarm tab (Overview / Board / Roster), live stream sources,
 * composer dock strip, session header toggle, Session Panel activity, `/swarm` command row,
 * and Swarm tool call views.
 * @module @deepseek-ai/dsh-client-ui-swarm/client
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-commands/client'
import type {} from '@deepseek-ai/dsh-client-connection/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { SessionPanelActivityItem } from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import { IconLayersOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SwarmSnapshot } from '@deepseek-ai/dsh-swarm/types'
import { NS, type SwarmEntryInjected, type SwarmNavParams, type SwarmOpenInjected, type SwarmPaneInjected } from './face.ts'
import { de, en, es, fr, ja, pt, ru, zh } from './locales.ts'
import { createSwarmSource, type SwarmSource } from './source.ts'
import { SwarmCommandRow, SwarmDockBar, SwarmHeaderButton, SwarmTitle, SwarmToolView } from './SwarmChrome.tsx'
import { SwarmPane } from './SwarmPane.tsx'

/** Stable implementation id matching the package name (used as key for right-sidebar tab slots). */
const SWARM_TAB_ID = '@deepseek-ai/dsh-client-ui-swarm'

/** Canonical subagent chat resource URI matching `ui-subagent` without importing across feature plugins. */
function workerChatAddress(workerSessionId: SessionId, parentSessionId?: SessionId): string {
  const base = `dsh-resource://subagentchat/session/${encodeURIComponent(workerSessionId)}`
  if (parentSessionId === undefined) return base
  const query = new URLSearchParams({ parent: parentSessionId, mode: 'continuable' })
  return `${base}?${query}`
}

/** Required browser services for Swarm slots, localization, and Right Sidebar integration. */
export const inject = ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs']

/**
 * Mount the Swarm UI plugin into the DSH Web/Desktop shell.
 * @param ctx - Client Cordis root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-swarm: dictionaries')
  const t = ctx.locale.bind(NS)

  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: SWARM_TAB_ID,
    kind: 'swarm',
    multiple: false,
    keepMounted: true,
    priority: 'builtin',
    title: () => t('tab.title'),
    guide: [{
      id: 'swarm-board',
      order: 25,
      title: () => t('guide.title'),
      description: () => t('guide.description'),
      icon: IconLayersOutlineRegular,
    }],
  }), 'ui-swarm: sidebar tab type')

  const openSwarmIn = (sessionId: SessionId, params?: SwarmNavParams): void => {
    ctx.sidebarRight.openTabIn(sessionId, 'swarm', params === undefined ? undefined : { params })
  }

  // Auto-open the Swarm right-sidebar pane whenever `/swarm` succeeds in this browser.
  ctx.on('command/executed', (sessionId, commandName, result) => {
    if (commandName !== 'swarm' || result.kind !== 'success') return
    if (ctx.sidebarRight.mounted.getSnapshot() === sessionId) {
      openSwarmIn(sessionId, { tab: 'overview' })
    }
  })

  // `/swarm` command receipt row in transcript.
  ctx.slots.inject('conversation.chat.commandview', () => ctx.slots.register({
    name: 'conversation.chat.commandview',
    key: 'swarm',
    locale: NS,
    inject: (sessionId): SwarmOpenInjected => ({
      openSwarm: (params) => { openSwarmIn(sessionId, params) },
    }),
  }, SwarmCommandRow))

  // Custom inline tool cards for all 4 Swarm tools with one-click board jump.
  for (const toolName of ['swarm', 'post_message', 'read_board', 'swarm_wait']) {
    ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
      name: 'tool.call.toolview',
      key: toolName,
      locale: NS,
      inject: (sessionId): SwarmOpenInjected => ({
        openSwarm: (params) => { openSwarmIn(sessionId, params) },
      }),
    }, SwarmToolView))
  }

  // Remote-backed live sources, pane body, tab title, composer dock, header button, and session panel activity.
  ctx.inject(['remote', 'remote:swarm'], (remoteCtx) => {
    const sources = new Map<SessionId, SwarmSource>()

    const sourceFor = (sessionId: SessionId): SwarmSource => {
      let source = sources.get(sessionId)
      if (source === undefined) {
        source = createSwarmSource({
          open: signal => remoteCtx.remote.swarm.follow(sessionId, signal),
          subscribeReset: listener => remoteCtx.on('connection/reset', listener),
        })
        sources.set(sessionId, source)
      }
      return source
    }

    remoteCtx.effect(() => () => {
      for (const source of sources.values()) source.close()
      sources.clear()
    }, 'ui-swarm: close sources')

    type RemoteOutcome<T> =
      | { readonly ok: true; readonly value: T }
      | { readonly ok: false; readonly error: { readonly message: string } }

    const unwrap = async <T>(promise: Promise<RemoteOutcome<T>>): Promise<T> => {
      const response = await promise
      if (!response.ok) {
        throw /* plain-error: unwrap remote failure message for UI banner display */ new Error(response.error.message)
      }
      return response.value
    }

    const paneInject = (sessionId: SessionId): SwarmPaneInjected => ({
      hooks: { swarm: sourceFor(sessionId).observable },
      activate: async (title) => {
        await unwrap(remoteCtx.remote.swarm.activateSession(sessionId, title))
      },
      setTitle: async (title) => {
        await unwrap(remoteCtx.remote.swarm.setTitleRemote(sessionId, title))
      },
      postMessage: async (text, channel) => (
        await unwrap(remoteCtx.remote.swarm.postUserMessage(sessionId, text, channel))
      ),
      listModels: async () => (
        await unwrap(remoteCtx.remote.swarm.listModelsRemote(sessionId, true))
      ),
      switchModel: async (name, model, reasoningEffort) => {
        await unwrap(remoteCtx.remote.swarm.switchModelRemote(sessionId, name, model, reasoningEffort))
      },
      killWorker: async (name) => {
        await unwrap(remoteCtx.remote.swarm.killWorkerRemote(sessionId, name))
      },
      createChannel: async (channel, topic) => {
        await unwrap(remoteCtx.remote.swarm.createChannelRemote(sessionId, channel, topic))
      },
      archiveChannel: async (channel) => {
        await unwrap(remoteCtx.remote.swarm.archiveChannelRemote(sessionId, channel))
      },
      toggleAutoMonitor: async (enabled) => {
        await unwrap(remoteCtx.remote.swarm.toggleAutoMonitor(sessionId, enabled))
      },
      loadScreenshot: async screenshotId => (
        await unwrap(remoteCtx.remote.swarm.getScreenshot(sessionId, screenshotId))
      ),
      inspectWorker: (workerSessionId, parentSessionId) => {
        ctx.sidebarRight.openResource(workerChatAddress(workerSessionId, parentSessionId), {
          kind: 'subagentchat',
          preferNewPane: true,
        })
      },
      toggleFullscreen: () => {
        if (ctx.sidebarRight.isFullscreen()) ctx.sidebarRight.exitFullscreen()
        else ctx.sidebarRight.enterFullscreen()
      },
    })

    const entryInject = (sessionId: SessionId): SwarmEntryInjected => ({
      hooks: { swarm: sourceFor(sessionId).observable },
      openSwarm: (params) => { openSwarmIn(sessionId, params) },
    })

    remoteCtx.slots.inject('sidebar.right.pane.tab', () => remoteCtx.slots.register({
      name: 'sidebar.right.pane.tab',
      key: SWARM_TAB_ID,
      locale: NS,
      inject: paneInject,
    }, SwarmPane))

    remoteCtx.slots.inject('sidebar.right.pane.tab.title', () => remoteCtx.slots.register({
      name: 'sidebar.right.pane.tab.title',
      key: SWARM_TAB_ID,
      locale: NS,
      inject: sessionId => ({ hooks: { swarm: sourceFor(sessionId).observable } }),
    }, SwarmTitle))

    remoteCtx.slots.inject('conversation.input.dock', () => remoteCtx.slots.register({
      name: 'conversation.input.dock',
      id: 'swarm',
      order: 15,
      locale: NS,
      inject: entryInject,
    }, SwarmDockBar))

    remoteCtx.slots.inject('conversation.session.header.utilities', () => remoteCtx.slots.register({
      name: 'conversation.session.header.utilities',
      id: 'swarm',
      order: -7,
      locale: NS,
      inject: entryInject,
    }, SwarmHeaderButton))

    remoteCtx.inject(['sessionPanelActivities'], (panelCtx) => {
      panelCtx.effect(() => panelCtx.sessionPanelActivities.register({
        id: 'swarm',
        order: 240,
        showOnIsland: true,
        title: () => t('panel.title'),
        observe: (sessionId) => {
          const source = sourceFor(sessionId).observable
          let lastSnapshot: SwarmSnapshot | null | undefined = undefined
          let lastRevision = -1
          let cached: readonly SessionPanelActivityItem[] = []
          return {
            getSnapshot: () => {
              const snap = source.getSnapshot().snapshot
              const revision = ctx.locale.getSnapshot().revision
              if (snap !== lastSnapshot || revision !== lastRevision) {
                lastSnapshot = snap
                lastRevision = revision
                if (snap === null || !snap.active) {
                  cached = []
                } else {
                  const working = snap.members.filter(m => m.state === 'working').length
                  const waiting = snap.members.filter(m => m.state === 'waiting').length
                  cached = [{
                    id: 'swarm-active',
                    text: snap.title,
                    status: working > 0 ? 'running' : 'waiting',
                    time: snap.updatedAt,
                    action: { kind: 'goto', onClick: () => { openSwarmIn(sessionId) } },
                    details: {
                      statusText: t('panel.active', { working, waiting }),
                    },
                  }]
                }
              }
              return cached
            },
            subscribe: (listener) => {
              const offSource = source.subscribe(listener)
              const offLocale = ctx.locale.subscribe(listener)
              return () => {
                offSource()
                offLocale()
              }
            },
          }
        },
      }), 'ui-swarm: session panel activity')
    })
  })
}
