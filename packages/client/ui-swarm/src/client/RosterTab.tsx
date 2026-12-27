/** Swarm Roster sub-tab: live/killed members, model switcher, workspace paths, cursors, and split-pane inspection. */

import { useCallback, useRef, useState } from 'react'
import clsx from 'clsx'
import {
  Button,
  DisclosureRow,
  IconAgentsOutlineRegular,
  IconEyeOutlineRegular,
  IconGitBranchOutlineRegular,
  MenuItemButton,
  MenuSurface,
  PathLabel,
  StateDot,
  Tag,
  useDismissOnOutsidePointer,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TagTone } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  SwarmMember,
  SwarmMemberState,
  SwarmModelOption,
  SwarmSnapshot,
} from '@deepseek-ai/dsh-swarm/types'
import type { NS } from './face.ts'
import { memberDotState } from './OverviewTab.tsx'
import css from './SwarmPane.module.css'

/** Props for {@link RosterTab}. */
export interface RosterTabProps {
  /** Live Swarm snapshot. */
  readonly snapshot: SwarmSnapshot
  /** Optional worker name to highlight. */
  readonly highlightedWorker?: string
  /** Load selectable models from `ctx.llm`. */
  readonly onListModels: () => Promise<readonly SwarmModelOption[]>
  /** Switch a member's model. */
  readonly onSwitchModel: (name: string, model: string, reasoningEffort?: ReasoningEffortId) => Promise<void>
  /** Permanently kill a worker. */
  readonly onKillWorker: (name: string) => Promise<void>
  /** Open a worker's conversation in a split pane right beside Swarm. */
  readonly onInspectWorker: (workerSessionId: SessionId, parentSessionId?: SessionId) => void
  /** Localized translator. */
  readonly t: TranslateNS<typeof NS>
}

function stateTone(state: SwarmMemberState): TagTone {
  switch (state) {
    case 'working': return 'info'
    case 'waiting': return 'neutral'
    case 'stopped': return 'warning'
    case 'killed': return 'danger'
  }
}

function stateLabel(state: SwarmMemberState, t: TranslateNS<typeof NS>): string {
  switch (state) {
    case 'working': return t('status.working')
    case 'waiting': return t('status.waiting')
    case 'stopped': return t('status.stopped')
    case 'killed': return t('status.killed')
  }
}

function workspaceLabel(mode: SwarmMember['workspace'], t: TranslateNS<typeof NS>): string {
  switch (mode) {
    case 'inherit': return t('roster.workspaceInherit')
    case 'share': return t('roster.workspaceShare')
    case 'branch': return t('roster.workspaceBranch')
  }
}

interface MemberRowProps {
  readonly member: SwarmMember
  readonly highlighted: boolean
  readonly onListModels: () => Promise<readonly SwarmModelOption[]>
  readonly onSwitchModel: (name: string, model: string, reasoningEffort?: ReasoningEffortId) => Promise<void>
  readonly onKillWorker: (name: string) => Promise<void>
  readonly onInspectWorker: (workerSessionId: SessionId, parentSessionId?: SessionId) => void
  readonly t: TranslateNS<typeof NS>
}

interface ModelMenuItemProps {
  readonly option: SwarmModelOption
  readonly onPick: (selector: string) => void
}

function ModelMenuItem({ option, onPick }: ModelMenuItemProps) {
  const handleSelect = useCallback((): void => {
    onPick(option.selector)
  }, [onPick, option.selector])

  return (
    <MenuItemButton onSelect={handleSelect}>
      {`${option.displayName} (${option.provider})`}
    </MenuItemButton>
  )
}

function MemberCard({
  member,
  highlighted,
  onListModels,
  onSwitchModel,
  onKillWorker,
  onInspectWorker,
  t,
}: MemberRowProps) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [models, setModels] = useState<readonly SwarmModelOption[] | null>(null)
  const [confirmKill, setConfirmKill] = useState(false)
  const menuWrapRef = useRef<HTMLDivElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  useDismissOnOutsidePointer(menuWrapRef, menuOpen, setMenuOpen, popupRef)

  const canSwitchModel = member.state !== 'killed' && (member.role === 'coordinator' || member.state !== 'working')

  const openModelMenu = useCallback((): void => {
    setMenuOpen((prev) => {
      const next = !prev
      if (next && models === null) {
        void onListModels().then((list) => { setModels(list) }).catch(() => { setModels([]) })
      }
      return next
    })
  }, [models, onListModels])

  const handleInspect = useCallback((): void => {
    onInspectWorker(member.sessionId, member.parentSessionId)
  }, [member.parentSessionId, member.sessionId, onInspectWorker])

  const handlePickModel = useCallback((selector: string): void => {
    setMenuOpen(false)
    void onSwitchModel(member.name, selector)
  }, [member.name, onSwitchModel])

  const handleAskKill = useCallback((): void => {
    setConfirmKill(true)
  }, [])

  const handleConfirmKill = useCallback((): void => {
    setConfirmKill(false)
    void onKillWorker(member.name)
  }, [member.name, onKillWorker])

  const handleCancelKill = useCallback((): void => {
    setConfirmKill(false)
  }, [])

  return (
    <div className={clsx(css.memberCard, highlighted && css.memberCardHighlighted)}>
      <div className={css.memberTop}>
        <div className={css.memberIdentity}>
          <StateDot state={memberDotState(member.state)} />
          <span className={css.memberName}>{member.name}</span>
          <Tag tone={stateTone(member.state)}>{stateLabel(member.state, t)}</Tag>
          {member.group !== undefined && <Tag tone="outline">{member.group}</Tag>}
          {member.model !== undefined && (
            <Tag tone="quiet">{`${member.model.provider}/${member.model.model}`}</Tag>
          )}
        </div>

        <div className={css.memberControls}>
          {member.role !== 'coordinator' && (
            <Button
              variant="ghost"
              onClick={handleInspect}
            >
              <IconEyeOutlineRegular size={14} />
              {t('roster.inspectChat')}
            </Button>
          )}

          {member.state !== 'killed' && (
            <div ref={menuWrapRef} className={css.modelMenuWrap}>
              <Button
                variant="outline"
                disabled={!canSwitchModel}
                title={canSwitchModel ? t('roster.switchModel') : t('roster.switchModelBusy')}
                onClick={openModelMenu}
              >
                {t('roster.switchModel')}
              </Button>
              {menuOpen && (
                <div ref={popupRef} className={css.modelMenuPopup}>
                  <MenuSurface>
                    {models === null && <div className={css.shotPlaceholder}>{t('roster.loadingModels')}</div>}
                    {models !== null && models.length === 0 && (
                      <div className={css.shotPlaceholder}>{t('roster.noModels')}</div>
                    )}
                    {models !== null && models.map(option => (
                      <ModelMenuItem
                        key={option.selector}
                        option={option}
                        onPick={handlePickModel}
                      />
                    ))}
                  </MenuSurface>
                </div>
              )}
            </div>
          )}

          {member.role !== 'coordinator' && member.state !== 'killed' && !confirmKill && (
            <Button variant="ghost" onClick={handleAskKill}>
              {t('roster.kill')}
            </Button>
          )}
          {confirmKill && (
            <>
              <Button
                variant="primary"
                onClick={handleConfirmKill}
              >
                {t('roster.killConfirm')}
              </Button>
              <Button variant="ghost" onClick={handleCancelKill}>
                {t('roster.killCancel')}
              </Button>
            </>
          )}
        </div>
      </div>

      <div className={css.memberMetaRow}>
        {member.addedBy !== undefined && <span>{t('roster.addedBy', { name: member.addedBy })}</span>}
        <span>{t('roster.cursor', { read: member.readSeq })}</span>
        <span>
          {member.lastPostSeq === undefined
            ? t('roster.noPosts')
            : t('roster.lastPost', { seq: member.lastPostSeq })}
        </span>
        {member.parkedOn !== undefined && (
          <Tag tone="info">
            {member.parkedOn.mode === 'mentions'
              ? t('roster.parkedMentions', { seq: member.parkedOn.since })
              : t('roster.parkedAnything', { seq: member.parkedOn.since })}
          </Tag>
        )}
      </div>

      <div className={css.workspaceLine}>
        <Tag tone="outline">{workspaceLabel(member.workspace, t)}</Tag>
        {member.workspaceBranch !== undefined && (
          <Tag tone="neutral">
            <IconGitBranchOutlineRegular size={12} />
            {member.workspaceBranch}
          </Tag>
        )}
        <PathLabel path={member.workspacePath} />
      </div>

      {member.channels.length > 0 && (
        <div className={css.mentionRow}>
          <Tag tone="outline">{t('board.mainChannel')}</Tag>
          {member.channels.map(ch => (
            <Tag key={ch} tone="outline">{`#${ch}`}</Tag>
          ))}
        </div>
      )}

      {member.lastError !== undefined && member.lastError !== '' && (
        <div className={css.memberError}>{member.lastError}</div>
      )}
    </div>
  )
}

/**
 * Render active and killed Swarm roster members with workspace, model, cursor, and chat-inspection controls.
 * @param props - snapshot, callbacks, and translator.
 * @returns Roster sub-tab content.
 */
export function RosterTab({
  snapshot,
  highlightedWorker,
  onListModels,
  onSwitchModel,
  onKillWorker,
  onInspectWorker,
  t,
}: RosterTabProps) {
  const [killedOpen, setKilledOpen] = useState(false)
  const toggleKilledOpen = useCallback((): void => {
    setKilledOpen(value => !value)
  }, [])
  const activeMembers = snapshot.members.filter(m => m.state !== 'killed')
  const killedMembers = snapshot.members.filter(m => m.state === 'killed')

  return (
    <div className={css.body}>
      <section className={css.section}>
        <h4 className={css.sectionTitle}>{t('roster.activeHeading', { count: activeMembers.length })}</h4>
        {activeMembers.length === 0 ? (
          <p className={css.mutedNote}>{t('roster.noMembers')}</p>
        ) : (
          <div className={css.rosterList}>
            {activeMembers.map(member => (
              <MemberCard
                key={member.name}
                member={member}
                highlighted={highlightedWorker === member.name}
                onListModels={onListModels}
                onSwitchModel={onSwitchModel}
                onKillWorker={onKillWorker}
                onInspectWorker={onInspectWorker}
                t={t}
              />
            ))}
          </div>
        )}
      </section>

      {killedMembers.length > 0 && (
        <DisclosureRow
          icon={<IconAgentsOutlineRegular size={14} />}
          title={t('roster.killedHeading', { count: killedMembers.length })}
          open={killedOpen}
          expandable
          expandOnRowClick
          onToggle={toggleKilledOpen}
        >
          <div className={css.rosterList}>
            {killedMembers.map(member => (
              <MemberCard
                key={member.name}
                member={member}
                highlighted={highlightedWorker === member.name}
                onListModels={onListModels}
                onSwitchModel={onSwitchModel}
                onKillWorker={onKillWorker}
                onInspectWorker={onInspectWorker}
                t={t}
              />
            ))}
          </div>
        </DisclosureRow>
      )}
    </div>
  )
}
