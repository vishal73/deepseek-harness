/** Lazy screenshot thumbnail loader backed by `remote.swarm.getScreenshot` binary bytes. */

import { useEffect, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SwarmScreenshot, SwarmScreenshotPayload } from '@deepseek-ai/dsh-swarm/types'
import type { NS } from './face.ts'
import css from './SwarmPane.module.css'

/** Props for one lazy screenshot thumbnail card. */
export interface ScreenshotThumbProps {
  /** Screenshot metadata from the Swarm timeline. */
  readonly shot: SwarmScreenshot
  /** Host binary loader. */
  readonly loadScreenshot: (screenshotId: string) => Promise<SwarmScreenshotPayload>
  /** Open the resolved blob URL inside the shared lightbox. */
  readonly onOpen: (shot: SwarmScreenshot, url: string) => void
  /** Localized translator. */
  readonly t: TranslateNS<typeof NS>
  /** Compact inline mode for board post cards. */
  readonly compact?: boolean
}

/**
 * Fetch and display one Swarm screenshot thumbnail, revoking its blob URL on unmount.
 * @param props - screenshot record, loader, lightbox callback, and locale translator.
 * @returns clickable thumbnail card.
 */
export function ScreenshotThumb({ shot, loadScreenshot, onOpen, t, compact = false }: ScreenshotThumbProps) {
  const [url, setUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    let objectUrl: string | undefined
    setUrl(null)
    setFailed(false)
    void loadScreenshot(shot.id).then((payload) => {
      if (cancelled) return
      const bytes = new Uint8Array(payload.bytes.byteLength)
      bytes.set(payload.bytes)
      const blob = new Blob([bytes.buffer], { type: payload.mimeType })
      objectUrl = URL.createObjectURL(blob)
      setUrl(objectUrl)
    }).catch(() => {
      if (!cancelled) setFailed(true)
    })
    return () => {
      cancelled = true
      if (objectUrl !== undefined) URL.revokeObjectURL(objectUrl)
    }
  }, [loadScreenshot, shot.id])

  const caption = shot.caption || shot.author
  const cardClass = compact ? css.inlineShotCard : css.shotCard

  return (
    <div className={cardClass}>
      <button
        type="button"
        className={css.shotButton}
        disabled={url === null}
        aria-label={caption}
        onClick={() => { if (url !== null) onOpen(shot, url) }}
      >
        {url !== null && <img className={css.shotImage} src={url} alt={caption} />}
        {url === null && !failed && <span className={css.shotPlaceholder}>{t('lightbox.loading')}</span>}
        {failed && <span className={css.shotPlaceholder}>{t('lightbox.error')}</span>}
      </button>
      <div className={css.shotMeta}>
        <div className={css.shotMetaTop}>
          <span>{t('board.seq', { seq: shot.seq })}</span>
          <span>{shot.author}</span>
        </div>
        <p className={css.shotCaption} title={caption}>{caption}</p>
      </div>
    </div>
  )
}
