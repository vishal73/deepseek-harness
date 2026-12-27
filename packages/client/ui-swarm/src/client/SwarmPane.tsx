/** Main right-sidebar Swarm pane hosting Overview, Board, Roster, and shared Screenshot Lightbox. */

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type SyntheticEvent,
} from 'react'
import {
  Button,
  IconLayersOutlineRegular,
  ImageLightbox,
  Input,
  SegmentedTabs,
  StateDot,
  Switch,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SegmentedTab } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { SwarmScreenshot } from '@deepseek-ai/dsh-swarm/types'
import { BoardTab } from './BoardTab.tsx'
import type { NS, SwarmNavParams, SwarmPaneInjected, SwarmSubTab } from './face.ts'
import { OverviewTab } from './OverviewTab.tsx'
import { RosterTab } from './RosterTab.tsx'
import css from './SwarmPane.module.css'

/** Full slot props for the right-sidebar Swarm tab body. */
export type SwarmPaneProps =
  PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<typeof NS> & InjectFace<SwarmPaneInjected>

interface LightboxEntry {
  readonly shot: SwarmScreenshot
  readonly url: string
}

/**
 * Right-sidebar Swarm pane with Overview, Board, and Roster sub-tabs, live streaming state,
 * direct activation form, stall-monitor switch, and screenshot timeline lightbox.
 * @param props - right-sidebar tab runtime, Swarm stream/actions, and localized translator.
 * @returns Swarm pane UI.
 */
export function SwarmPane({
  useTabInfo,
  useSwarm,
  activate,
  postMessage,
  listModels,
  switchModel,
  killWorker,
  createChannel,
  archiveChannel,
  toggleAutoMonitor,
  loadScreenshot,
  inspectWorker,
  toggleFullscreen,
  t,
}: SwarmPaneProps) {
  const tabInfo = useTabInfo()
  const swarmState = useSwarm(value => value)
  const snapshot = swarmState.snapshot
  const [subTab, setSubTab] = useState<SwarmSubTab>('overview')
  const [selectedChannel, setSelectedChannel] = useState<string>('*')
  const [highlightedSeq, setHighlightedSeq] = useState<number | undefined>(undefined)
  const [highlightedWorker, setHighlightedWorker] = useState<string | undefined>(undefined)
  const [startTitle, setStartTitle] = useState('')
  const [starting, setStarting] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [lightbox, setLightbox] = useState<LightboxEntry | null>(null)
  const lastRevisionRef = useRef(-1)
  const idPrefix = useId()

  // Apply deep-link navigation params whenever the tab receives a new navigation revision.
  const navRevision = tabInfo.tab.navigation.revision
  const navParams = tabInfo.tab.navigation.params as SwarmNavParams | undefined
  useEffect(() => {
    if (navRevision === lastRevisionRef.current) return
    lastRevisionRef.current = navRevision
    if (navParams === undefined) return
    if (navParams.tab !== undefined) setSubTab(navParams.tab)
    if (navParams.channel !== undefined) setSelectedChannel(navParams.channel)
    if (navParams.seq !== undefined) setHighlightedSeq(navParams.seq)
    if (navParams.worker !== undefined) setHighlightedWorker(navParams.worker)
  }, [navRevision, navParams])

  const runAction = useCallback(async (operation: () => Promise<void>): Promise<void> => {
    setActionError(null)
    try {
      await operation()
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error)
      setActionError(t('error.actionFailed', { reason }))
    }
  }, [t])

  const handleStart = useCallback(async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault()
    if (starting) return
    setStarting(true)
    await runAction(async () => {
      await activate(startTitle.trim() || undefined)
      setStartTitle('')
    })
    setStarting(false)
  }, [activate, runAction, startTitle, starting])

  const handleStartSubmit = useCallback((event: SyntheticEvent): void => {
    void handleStart(event)
  }, [handleStart])

  const handleStartTitleChange = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    setStartTitle(event.target.value)
  }, [])

  const handleMonitorChange = useCallback((checked: boolean): void => {
    void runAction(() => toggleAutoMonitor(checked))
  }, [runAction, toggleAutoMonitor])

  const handlePostMessage = useCallback(async (text: string, channel?: string): Promise<void> => {
    await runAction(async () => { await postMessage(text, channel) })
  }, [postMessage, runAction])

  const handleCreateChannel = useCallback(async (channel: string, topic?: string): Promise<void> => {
    await runAction(async () => { await createChannel(channel, topic) })
  }, [createChannel, runAction])

  const handleArchiveChannel = useCallback(async (channel: string): Promise<void> => {
    await runAction(async () => { await archiveChannel(channel) })
  }, [archiveChannel, runAction])

  const handleSwitchModel = useCallback(
    async (name: string, model: string, effort?: Parameters<typeof switchModel>[2]): Promise<void> => {
      await runAction(async () => { await switchModel(name, model, effort) })
    },
    [runAction, switchModel],
  )

  const handleKillWorker = useCallback(async (name: string): Promise<void> => {
    await runAction(async () => { await killWorker(name) })
  }, [killWorker, runAction])

  const handleCloseLightbox = useCallback((): void => {
    setLightbox(null)
  }, [])

  const handleNavigate = useCallback((params: SwarmNavParams): void => {
    if (params.tab !== undefined) setSubTab(params.tab)
    if (params.channel !== undefined) setSelectedChannel(params.channel)
    setHighlightedSeq(params.seq)
    setHighlightedWorker(params.worker)
  }, [])

  const openScreenshot = useCallback((shot: SwarmScreenshot, url: string): void => {
    setLightbox({ shot, url })
  }, [])

  const tabItems = useMemo((): readonly [SegmentedTab<SwarmSubTab>, ...SegmentedTab<SwarmSubTab>[]] => [
    { value: 'overview', label: t('tabs.overview'), id: `${idPrefix}-t-overview`, panelId: `${idPrefix}-p-overview` },
    { value: 'board', label: t('tabs.board'), id: `${idPrefix}-t-board`, panelId: `${idPrefix}-p-board` },
    { value: 'roster', label: t('tabs.roster'), id: `${idPrefix}-t-roster`, panelId: `${idPrefix}-p-roster` },
  ], [idPrefix, t])

  if (snapshot === null || !snapshot.active) {
    return (
      <div className={css.root}>
        <div className={css.emptyWrap}>
          <div className={css.emptyCard}>
            <h3 className={css.emptyHeading}>
              <IconLayersOutlineRegular size={18} />
              {t('empty.heading')}
            </h3>
            <p className={css.emptyBody}>{t('empty.body')}</p>
            {actionError !== null && <div className={css.memberError}>{actionError}</div>}
            <form className={css.emptyForm} onSubmit={handleStartSubmit}>
              <Input
                value={startTitle}
                placeholder={t('empty.titlePlaceholder')}
                onChange={handleStartTitleChange}
              />
              <Button type="submit" variant="primary" disabled={starting}>
                {starting ? t('empty.starting') : t('empty.start')}
              </Button>
            </form>
          </div>
        </div>
      </div>
    )
  }

  const workingCount = snapshot.members.filter(m => m.state === 'working').length
  const isFullscreen = tabInfo.sidebar.fullscreen

  return (
    <div className={css.root}>
      <header className={css.header}>
        <div className={css.headerTop}>
          <div className={css.titleGroup}>
            <StateDot state={workingCount > 0 ? 'ongoing' : 'idle'} />
            <h2 className={css.titleText} title={snapshot.title}>{snapshot.title}</h2>
          </div>
          <div className={css.headerActions}>
            <Button variant="ghost" onClick={toggleFullscreen}>
              {isFullscreen ? t('header.collapseView') : t('header.expandView')}
            </Button>
            <span className={css.monitorControl}>
              <span>{t('header.monitor')}</span>
              <Switch
                checked={snapshot.autoMonitor}
                label={t('header.monitorToggle')}
                onChange={handleMonitorChange}
              />
            </span>
          </div>
        </div>
        <SegmentedTabs
          size="sm"
          label={t('tabs.ariaLabel')}
          items={tabItems}
          value={subTab}
          onChange={setSubTab}
        />
      </header>

      {actionError !== null && <div className={css.errorBanner}>{actionError}</div>}

      {subTab === 'overview' && (
        <OverviewTab
          snapshot={snapshot}
          loadScreenshot={loadScreenshot}
          onOpenScreenshot={openScreenshot}
          onNavigate={handleNavigate}
          onInspectWorker={inspectWorker}
          t={t}
        />
      )}

      {subTab === 'board' && (
        <BoardTab
          snapshot={snapshot}
          selectedChannel={selectedChannel}
          onSelectChannel={setSelectedChannel}
          {...(highlightedSeq === undefined ? {} : { highlightedSeq })}
          onPostMessage={handlePostMessage}
          onCreateChannel={handleCreateChannel}
          onArchiveChannel={handleArchiveChannel}
          loadScreenshot={loadScreenshot}
          onOpenScreenshot={openScreenshot}
          t={t}
        />
      )}

      {subTab === 'roster' && (
        <RosterTab
          snapshot={snapshot}
          {...(highlightedWorker === undefined ? {} : { highlightedWorker })}
          onListModels={listModels}
          onSwitchModel={handleSwitchModel}
          onKillWorker={handleKillWorker}
          onInspectWorker={inspectWorker}
          t={t}
        />
      )}

      {lightbox !== null && (
        <ImageLightbox
          src={lightbox.url}
          alt={lightbox.shot.caption || lightbox.shot.author}
          labels={{ dialog: t('lightbox.dialog'), close: t('lightbox.close') }}
          onClose={handleCloseLightbox}
        />
      )}
    </div>
  )
}
