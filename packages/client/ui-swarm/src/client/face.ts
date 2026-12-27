/** Shared Client UI contracts and navigation parameters for `@deepseek-ai/dsh-client-ui-swarm`. */

import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  SwarmBoardMessage,
  SwarmModelOption,
  SwarmScreenshotPayload,
  SwarmSnapshot,
} from '@deepseek-ai/dsh-swarm/types'
import type { SwarmKey } from './locales.ts'

/** Dictionary namespace owned by `@deepseek-ai/dsh-client-ui-swarm`. */
export const NS = 'swarm'

/** Sub-tab identifier inside the Swarm right-sidebar pane. */
export type SwarmSubTab = 'overview' | 'board' | 'roster'

/** Deep-link navigation parameters accepted by `openTab('swarm', { params })`. */
export interface SwarmNavParams {
  /** Target sub-tab to focus. */
  readonly tab?: SwarmSubTab
  /** Optional channel filter when opening the Board sub-tab. */
  readonly channel?: string
  /** Optional board sequence number to highlight. */
  readonly seq?: number
  /** Optional worker roster name to highlight. */
  readonly worker?: string
}

declare module '@deepseek-ai/dsh-client-ui-sidebar-right/client' {
  interface SidebarRightTabParamsMap {
    swarm: SwarmNavParams
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    swarm: SwarmKey
  }
}

/** Reactive stream snapshot published by {@link createSwarmSource}. */
export interface SwarmSourceSnapshot {
  /** Whether the initial stream frame has arrived. */
  readonly ready: boolean
  /** Latest Swarm snapshot, or null when Swarm mode is not active on this Session. */
  readonly snapshot: SwarmSnapshot | null
}

/** Actions and observables injected into the main Swarm right-sidebar pane. */
export interface SwarmPaneInjected {
  /** Live Swarm snapshot stream bound as `useSwarm`. */
  readonly hooks: { readonly swarm: HostObservable<SwarmSourceSnapshot> }
  /** Activate Swarm mode on the current Session. */
  readonly activate: (title?: string) => Promise<void>
  /** Update the Swarm title. */
  readonly setTitle: (title: string) => Promise<void>
  /** Post a user message to the board. */
  readonly postMessage: (text: string, channel?: string) => Promise<SwarmBoardMessage>
  /** Load available models for the Roster switcher. */
  readonly listModels: () => Promise<readonly SwarmModelOption[]>
  /** Switch a member's model. */
  readonly switchModel: (name: string, model: string, reasoningEffort?: ReasoningEffortId) => Promise<void>
  /** Permanently kill a worker. */
  readonly killWorker: (name: string) => Promise<void>
  /** Create a new board channel. */
  readonly createChannel: (channel: string, topic?: string) => Promise<void>
  /** Archive a board channel. */
  readonly archiveChannel: (channel: string) => Promise<void>
  /** Toggle built-in stall monitoring. */
  readonly toggleAutoMonitor: (enabled: boolean) => Promise<void>
  /** Fetch raw image bytes for a recorded screenshot. */
  readonly loadScreenshot: (screenshotId: string) => Promise<SwarmScreenshotPayload>
  /** Open a worker's live Conversation in a right-sidebar split pane. */
  readonly inspectWorker: (workerSessionId: SessionId, parentSessionId?: SessionId) => void
  /** Toggle fullscreen (expanded up to 4 panes) presentation on the right sidebar. */
  readonly toggleFullscreen: () => void
}

/** Lightweight injected face for chat strips, header buttons, command rows, and tool cards. */
export interface SwarmEntryInjected {
  /** Live Swarm snapshot stream bound as `useSwarm`. */
  readonly hooks: { readonly swarm: HostObservable<SwarmSourceSnapshot> }
  /** Open the Swarm right-sidebar pane on this Session. */
  readonly openSwarm: (params?: SwarmNavParams) => void
}

/** Minimal injected action for tool cards and command rows that only need to jump to the pane. */
export interface SwarmOpenInjected {
  /** Open the Swarm right-sidebar pane on this Session. */
  readonly openSwarm: (params?: SwarmNavParams) => void
}
