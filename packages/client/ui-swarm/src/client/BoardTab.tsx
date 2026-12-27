/** Swarm shared message board sub-tab: channels, search filter, live post stream, and user composer. */

import { useCallback, useMemo, useState, type ChangeEvent, type SyntheticEvent } from 'react'
import clsx from 'clsx'
import {
  Button,
  IconPlusOutlineRegular,
  Input,
  MarkdownText,
  Pill,
  Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { MarkdownLabels, TagTone } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  SwarmBoardMessage,
  SwarmScreenshot,
  SwarmScreenshotPayload,
  SwarmSnapshot,
} from '@deepseek-ai/dsh-swarm/types'
import type { NS } from './face.ts'
import { ScreenshotThumb } from './ScreenshotThumb.tsx'
import css from './SwarmPane.module.css'

/** Props for {@link BoardTab}. */
export interface BoardTabProps {
  /** Live Swarm snapshot. */
  readonly snapshot: SwarmSnapshot
  /** Selected channel filter (`'*'` for all channels). */
  readonly selectedChannel: string
  /** Update the selected channel filter. */
  readonly onSelectChannel: (channel: string) => void
  /** Optional `#seq` to visually highlight in the feed. */
  readonly highlightedSeq?: number
  /** Post a user message to the selected channel. */
  readonly onPostMessage: (text: string, channel?: string) => Promise<void>
  /** Create a new board channel. */
  readonly onCreateChannel: (channel: string, topic?: string) => Promise<void>
  /** Archive a board channel. */
  readonly onArchiveChannel: (channel: string) => Promise<void>
  /** Fetch screenshot image bytes. */
  readonly loadScreenshot: (screenshotId: string) => Promise<SwarmScreenshotPayload>
  /** Open a screenshot in the lightbox. */
  readonly onOpenScreenshot: (shot: SwarmScreenshot, url: string) => void
  /** Localized translator. */
  readonly t: TranslateNS<typeof NS>
}

function roleTone(role: SwarmBoardMessage['authorRole']): TagTone {
  switch (role) {
    case 'coordinator': return 'info'
    case 'monitor': return 'warning'
    case 'user': return 'solid'
    case 'worker': return 'neutral'
  }
}

function roleLabel(role: SwarmBoardMessage['authorRole'], t: TranslateNS<typeof NS>): string {
  switch (role) {
    case 'coordinator': return t('board.roleCoordinator')
    case 'monitor': return t('board.roleMonitor')
    case 'user': return t('board.roleUser')
    case 'worker': return t('board.roleWorker')
  }
}

function formatClock(timestamp: number): string {
  const d = new Date(timestamp)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const ss = String(d.getSeconds()).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
}

interface ChannelPillProps {
  readonly channel: SwarmSnapshot['channels'][number]
  readonly active: boolean
  readonly onSelect: (channel: string) => void
  readonly t: TranslateNS<typeof NS>
}

function ChannelPill({ channel, active, onSelect, t }: ChannelPillProps) {
  const handleClick = useCallback((): void => {
    onSelect(channel.name)
  }, [channel.name, onSelect])

  return (
    <Pill
      active={active}
      title={channel.topic || undefined}
      onClick={handleClick}
    >
      {`#${channel.name}${channel.archived ? ` (${t('status.archived')})` : ''}`}
    </Pill>
  )
}

/**
 * Render the shared Swarm board with channel pills, search filtering, markdown posts,
 * inline screenshots, and direct user posting.
 * @param props - snapshot, channel selection, mutation callbacks, and translator.
 * @returns Board sub-tab layout.
 */
export function BoardTab({
  snapshot,
  selectedChannel,
  onSelectChannel,
  highlightedSeq,
  onPostMessage,
  onCreateChannel,
  onArchiveChannel,
  loadScreenshot,
  onOpenScreenshot,
  t,
}: BoardTabProps) {
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState('')
  const [posting, setPosting] = useState(false)
  const [addingChannel, setAddingChannel] = useState(false)
  const [newChannelName, setNewChannelName] = useState('')
  const [newChannelTopic, setNewChannelTopic] = useState('')

  const postChannel = selectedChannel === '*' ? 'main' : selectedChannel
  const postChannelMeta = snapshot.channels.find(ch => ch.name === postChannel)
  const postChannelArchived = postChannelMeta?.archived === true

  const markdownLabels = useMemo((): MarkdownLabels => ({
    code: { copyLabel: t('markdown.copy'), copiedLabel: t('markdown.copied') },
    footnotes: t('markdown.footnotes'),
  }), [t])

  const filteredMessages = useMemo(() => {
    const trimmed = query.trim().toLowerCase()
    return snapshot.messages.filter((msg) => {
      if (selectedChannel !== '*' && msg.channel !== selectedChannel) return false
      if (trimmed === '') return true
      if (`#${String(msg.seq)}`.includes(trimmed)) return true
      if (msg.author.toLowerCase().includes(trimmed)) return true
      if (msg.channel.toLowerCase().includes(trimmed)) return true
      return msg.text.toLowerCase().includes(trimmed)
    })
  }, [snapshot.messages, selectedChannel, query])

  const handlePost = useCallback(async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault()
    const clean = draft.trim()
    if (clean === '' || posting || postChannelArchived) return
    setPosting(true)
    try {
      await onPostMessage(clean, postChannel)
      setDraft('')
    } finally {
      setPosting(false)
    }
  }, [draft, onPostMessage, postChannel, postChannelArchived, posting])

  const handleCreateChannel = useCallback(async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault()
    const slug = newChannelName.trim().replace(/^#/u, '')
    if (slug === '') return
    await onCreateChannel(slug, newChannelTopic.trim() || undefined)
    setNewChannelName('')
    setNewChannelTopic('')
    setAddingChannel(false)
    onSelectChannel(slug)
  }, [newChannelName, newChannelTopic, onCreateChannel, onSelectChannel])

  const handleSelectAll = useCallback((): void => {
    onSelectChannel('*')
  }, [onSelectChannel])

  const handleToggleAddChannel = useCallback((): void => {
    setAddingChannel(value => !value)
  }, [])

  const handleCancelAddChannel = useCallback((): void => {
    setAddingChannel(false)
  }, [])

  const handleArchiveSelected = useCallback((): void => {
    void onArchiveChannel(selectedChannel)
  }, [onArchiveChannel, selectedChannel])

  const handleCreateChannelSubmit = useCallback((event: SyntheticEvent): void => {
    void handleCreateChannel(event)
  }, [handleCreateChannel])

  const handlePostSubmit = useCallback((event: SyntheticEvent): void => {
    void handlePost(event)
  }, [handlePost])

  const handleChannelNameChange = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    setNewChannelName(event.target.value)
  }, [])

  const handleChannelTopicChange = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    setNewChannelTopic(event.target.value)
  }, [])

  const handleQueryChange = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    setQuery(event.target.value)
  }, [])

  const handleDraftChange = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    setDraft(event.target.value)
  }, [])

  return (
    <div className={css.boardLayout}>
      <div className={css.boardToolbar}>
        <div className={css.channelBar}>
          <Pill active={selectedChannel === '*'} onClick={handleSelectAll}>
            {t('board.allChannels')}
          </Pill>
          {snapshot.channels.map(ch => (
            <ChannelPill
              key={ch.name}
              channel={ch}
              active={selectedChannel === ch.name}
              onSelect={onSelectChannel}
              t={t}
            />
          ))}
          <Button
            variant="ghost"
            onClick={handleToggleAddChannel}
          >
            <IconPlusOutlineRegular size={14} />
            {t('board.newChannel')}
          </Button>
          {selectedChannel !== '*' && selectedChannel !== 'main' && !postChannelArchived && (
            <Button
              variant="ghost"
              onClick={handleArchiveSelected}
            >
              {t('board.archiveChannel')}
            </Button>
          )}
        </div>

        {addingChannel && (
          <form className={css.channelForm} onSubmit={handleCreateChannelSubmit}>
            <Input
              className={clsx(css.channelInput)}
              value={newChannelName}
              placeholder={t('board.channelPlaceholder')}
              onChange={handleChannelNameChange}
            />
            <Input
              className={clsx(css.channelInput)}
              value={newChannelTopic}
              placeholder={t('board.topicPlaceholder')}
              onChange={handleChannelTopicChange}
            />
            <Button type="submit" variant="primary">{t('board.createChannel')}</Button>
            <Button type="button" variant="ghost" onClick={handleCancelAddChannel}>
              {t('board.cancel')}
            </Button>
          </form>
        )}

        <Input
          value={query}
          placeholder={t('board.searchPlaceholder')}
          onChange={handleQueryChange}
        />
      </div>

      <div className={css.messageFeed}>
        {filteredMessages.length === 0 ? (
          <p className={css.mutedNote}>{t('board.empty')}</p>
        ) : (
          filteredMessages.map(msg => (
            <article
              key={msg.seq}
              className={clsx(css.messageCard, highlightedSeq === msg.seq && css.messageCardHighlighted)}
            >
              <div className={css.messageHeader}>
                <span className={css.messageSeq}>{t('board.seq', { seq: msg.seq })}</span>
                <span className={css.messageAuthor}>{msg.author}</span>
                <Tag tone={roleTone(msg.authorRole)}>{roleLabel(msg.authorRole, t)}</Tag>
                <Tag tone="outline">{`#${msg.channel}`}</Tag>
                {msg.isDone && <Tag tone="success">{t('status.done')}</Tag>}
                {msg.isStall && <Tag tone="warning">{t('status.stall')}</Tag>}
                <span className={css.messageTime}>{formatClock(msg.timestamp)}</span>
              </div>

              {(msg.mentions.all || msg.mentions.members.length > 0 || msg.mentions.channels.length > 0) && (
                <div className={css.mentionRow}>
                  {msg.mentions.all && <Tag tone="info">{t('board.mentionAll')}</Tag>}
                  {msg.mentions.members.map(target => (
                    <Tag key={target} tone="info">{`@${target}`}</Tag>
                  ))}
                  {msg.mentions.channels.map(ch => (
                    <Tag key={ch} tone="info">{`@#${ch}`}</Tag>
                  ))}
                </div>
              )}

              <div className={css.messageBody}>
                <MarkdownText text={msg.text} labels={markdownLabels} />
              </div>

              {msg.screenshots.length > 0 && (
                <div className={css.inlineShots}>
                  {msg.screenshots.map(shot => (
                    <ScreenshotThumb
                      key={shot.id}
                      shot={shot}
                      loadScreenshot={loadScreenshot}
                      onOpen={onOpenScreenshot}
                      t={t}
                      compact
                    />
                  ))}
                </div>
              )}
            </article>
          ))
        )}
      </div>

      <form className={css.boardComposer} onSubmit={handlePostSubmit}>
        <Input
          className={clsx(css.composerInput)}
          value={draft}
          disabled={posting || postChannelArchived}
          placeholder={t('board.composerPlaceholder', { channel: postChannel })}
          onChange={handleDraftChange}
        />
        <Button type="submit" variant="primary" disabled={posting || postChannelArchived || draft.trim() === ''}>
          {posting ? t('board.posting') : t('board.post')}
        </Button>
      </form>
    </div>
  )
}
