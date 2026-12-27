/**
 * Lightweight Swarm UI entry points: right-sidebar tab title, composer dock strip,
 * session header toggle, `/swarm` command row, and `swarm`/`post_message`/`read_board`/`swarm_wait` tool views.
 */

import { useCallback, useState } from 'react'
import {
  Button,
  DisclosureRow,
  IconLayersOutlineRegular,
  StateDot,
  TextShimmer,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import type { NS, SwarmEntryInjected, SwarmNavParams, SwarmOpenInjected, SwarmPaneInjected } from './face.ts'
import css from './SwarmChrome.module.css'

const SWARM_ICON = <IconLayersOutlineRegular size={14} />

/** Live tab chip title in the Right Sidebar showing Swarm status dot and title. */
export type SwarmTitleProps =
  PropsRuntime<'sidebar.right.pane.tab.title'> & PropsLocale<typeof NS> & InjectFace<Pick<SwarmPaneInjected, 'hooks'>>

/**
 * Render the live Swarm right-sidebar tab title.
 * @param props - live Swarm observable and translator.
 * @returns compact tab title with live activity dot.
 */
export function SwarmTitle({ useSwarm, t }: SwarmTitleProps) {
  const { snapshot } = useSwarm(value => value)
  if (snapshot === null || !snapshot.active) {
    return (
      <span className={css.tabTitle}>
        {SWARM_ICON}
        <span className={css.tabTitleText}>{t('tab.title')}</span>
      </span>
    )
  }
  const working = snapshot.members.filter(m => m.state === 'working').length
  return (
    <span className={css.tabTitle}>
      <StateDot state={working > 0 ? 'ongoing' : 'idle'} />
      <span className={css.tabTitleText}>{t('tab.titleNamed', { title: snapshot.title })}</span>
    </span>
  )
}

/** Props for the active-Swarm strip rendered above the conversation composer. */
export type SwarmDockBarProps =
  PropsRuntime<'conversation.input.dock'> & PropsLocale<typeof NS> & InjectFace<SwarmEntryInjected>

/**
 * Render a compact 1-line Swarm status bar above the composer whenever Swarm mode is active.
 * @param props - live Swarm observable, opener callback, and translator.
 * @returns dock strip or null when inactive.
 */
export function SwarmDockBar({ useSwarm, openSwarm, t }: SwarmDockBarProps) {
  const { snapshot } = useSwarm(value => value)
  const handleOpen = useCallback((): void => {
    openSwarm({ tab: 'overview' })
  }, [openSwarm])
  if (snapshot === null || !snapshot.active) return null
  const working = snapshot.members.filter(m => m.state === 'working').length
  const waiting = snapshot.members.filter(m => m.state === 'waiting').length
  return (
    <div className={css.dockBar} data-swarm-dock>
      <div className={css.dockLeft}>
        <StateDot state={working > 0 ? 'ongoing' : 'idle'} />
        <span className={css.dockText}>
          {t('dock.summary', {
            title: snapshot.title,
            working,
            waiting,
            seq: snapshot.headSeq,
          })}
        </span>
      </div>
      <Button variant="ghost" onClick={handleOpen}>
        {t('dock.open')}
      </Button>
    </div>
  )
}

/** Props for the Swarm utility button in the Session header. */
export type SwarmHeaderButtonProps =
  PropsRuntime<'conversation.session.header.utilities'> & PropsLocale<typeof NS> & InjectFace<SwarmEntryInjected>

/**
 * Render the Session header Swarm button showing active worker badge when a Swarm is active.
 * @param props - session state, live Swarm observable, opener callback, and translator.
 * @returns header button or null while session is closed.
 */
export function SwarmHeaderButton({ useSession, useSwarm, openSwarm, t }: SwarmHeaderButtonProps) {
  const openState = useSession(s => s.openState)
  const { snapshot } = useSwarm(value => value)
  const handleOpen = useCallback((): void => {
    openSwarm({ tab: 'overview' })
  }, [openSwarm])
  if (openState !== 'open') return null
  if (snapshot === null || !snapshot.active) return null
  const working = snapshot.members.filter(m => m.state === 'working').length
  const waiting = snapshot.members.filter(m => m.state === 'waiting').length
  const label = t('header.openActive', { working, waiting })
  return (
    <button
      type="button"
      className={css.headerBtn}
      aria-label={label}
      title={label}
      onClick={handleOpen}
    >
      <StateDot state={working > 0 ? 'ongoing' : 'idle'} />
      {SWARM_ICON}
      <span className={css.headerCount}>{working > 0 ? working : snapshot.members.length}</span>
    </button>
  )
}

/** Props for the `/swarm` slash command transcript row. */
export type SwarmCommandRowProps =
  PropsRuntime<'conversation.chat.commandview'> & PropsLocale<typeof NS> & InjectFace<SwarmOpenInjected>

/**
 * Render the `/swarm` command receipt with a direct button to open the Swarm pane.
 * @param props - command node, opener callback, and translator.
 * @returns command receipt row.
 */
export function SwarmCommandRow({ node, openSwarm, t }: SwarmCommandRowProps) {
  const [expanded, setExpanded] = useState(false)
  const running = node.outcome === null
  const failed = node.outcome?.kind === 'error'
  const body = node.outcome?.text
  let summary = t('command.done')
  if (running) summary = t('command.running')
  else if (failed) summary = body?.trim().split(/\r?\n/u)[0] || t('command.failed')
  else if (body !== undefined && body !== '') summary = body.trim().split(/\r?\n/u)[0] || t('command.done')

  const expandable = body !== undefined && body !== '' && (failed || body.includes('\n'))
  const toggleExpanded = useCallback(() => { setExpanded(value => !value) }, [])
  const handleOpen = useCallback((): void => {
    openSwarm({ tab: 'overview' })
  }, [openSwarm])

  return (
    <div className={css.commandRow} data-swarm-command>
      <div className={css.commandMain}>
        <DisclosureRow
          icon={SWARM_ICON}
          title={t('command.title')}
          titleClassName={css.commandTitle}
          running={running}
          open={expanded && expandable}
          expandable={expandable}
          expandOnRowClick
          keepContentWhenOpen
          onToggle={toggleExpanded}
          collapsedContent={(
            <>
              <span className={css.commandSep} aria-hidden />
              <span className={failed ? css.commandSummaryError : css.commandSummary}>
                <TextShimmer>{summary}</TextShimmer>
              </span>
            </>
          )}
        >
          <pre className={css.commandBody}>{body}</pre>
        </DisclosureRow>
      </div>
      {!failed && (
        <Button variant="ghost" onClick={handleOpen}>
          {t('command.openBoard')}
        </Button>
      )}
    </div>
  )
}

/** Props for custom `tool.call.toolview` cards for `swarm`, `post_message`, `read_board`, and `swarm_wait`. */
export type SwarmToolViewProps =
  PropsRuntime<'tool.call.toolview'> & PropsLocale<typeof NS> & InjectFace<SwarmOpenInjected>

function readStringArg(block: SwarmToolViewProps['block'], key: string): string | undefined {
  const value = block.args.text(key)?.trim()
  return value !== undefined && value !== '' ? value : undefined
}

function readBoolArg(block: SwarmToolViewProps['block'], key: string): boolean {
  return block.args.value(key) === true
}

function detailTextOf(props: SwarmToolViewProps): string | undefined {
  if (props.phase === 'result') {
    const parts: string[] = []
    for (const item of props.block.content) {
      if (item.type === 'text') parts.push(item.text)
    }
    if (parts.length > 0) return parts.join('\n')
    return props.block.call?.argsRaw
  }
  if (props.phase === 'start') return props.block.argsRaw
  return undefined
}

/**
 * Render a concise inline disclosure row for Swarm tool calls with a one-click jump to the Swarm pane.
 * @param props - tool call block, opener callback, and translator.
 * @returns tool row UI.
 */
export function SwarmToolView(props: SwarmToolViewProps) {
  const { phase, block, toolName, openSwarm, t } = props
  const [open, setOpen] = useState(false)
  const running = phase === 'preparing' || phase === 'start'
  const failed = phase === 'result' && block.isError

  let title = t('tool.swarmDefault')
  let navParams: SwarmNavParams = { tab: 'overview' }
  if (toolName === 'swarm') {
    const action = readStringArg(block, 'action')
    title = action === undefined ? t('tool.swarmDefault') : t('tool.swarm', { action })
    if (action === 'add' || action === 'kill' || action === 'model' || action === 'status') {
      navParams = { tab: 'roster' }
    } else if (action === 'channel') {
      const channel = readStringArg(block, 'channel')
      navParams = channel === undefined ? { tab: 'board' } : { tab: 'board', channel }
    }
  } else if (toolName === 'post_message') {
    const channel = readStringArg(block, 'channel') ?? 'main'
    title = t('tool.postMessage', { channel })
    navParams = { tab: 'board', channel }
  } else if (toolName === 'read_board') {
    const isStatus = readBoolArg(block, 'status')
    title = isStatus ? t('tool.readBoardStatus') : t('tool.readBoard')
    navParams = isStatus ? { tab: 'roster' } : { tab: 'board' }
  } else if (toolName === 'swarm_wait') {
    title = t('tool.wait')
    navParams = { tab: 'board' }
  }

  const toggleOpen = useCallback((): void => {
    setOpen(value => !value)
  }, [])

  const navTab = navParams.tab
  const navChannel = navParams.channel
  const handleOpenBoard = useCallback((): void => {
    openSwarm({
      ...(navTab === undefined ? {} : { tab: navTab }),
      ...(navChannel === undefined ? {} : { channel: navChannel }),
    })
  }, [navChannel, navTab, openSwarm])

  const detail = detailTextOf(props)
  let statusText = ''
  if (running) statusText = toolName === 'swarm_wait' ? t('tool.waiting') : t('tool.running')
  else if (failed) statusText = t('tool.failed')

  let collapsedNode: React.ReactNode
  if (statusText !== '') {
    collapsedNode = (
      <span className={failed ? css.commandSummaryError : css.commandSummary}>{statusText}</span>
    )
  }

  return (
    <div className={css.toolRow} data-swarm-tool={toolName}>
      <div className={css.toolDisclosure}>
        <DisclosureRow
          icon={SWARM_ICON}
          title={title}
          running={running}
          open={open}
          expandable={detail !== undefined}
          expandOnRowClick
          onToggle={toggleOpen}
          collapsedContent={collapsedNode}
        >
          {detail !== undefined && <pre className={css.toolJson}>{detail}</pre>}
        </DisclosureRow>
      </div>
      <Button variant="ghost" onClick={handleOpenBoard}>
        {t('tool.openBoard')}
      </Button>
    </div>
  )
}
