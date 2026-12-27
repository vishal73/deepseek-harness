/** Lazy Host-streamed Swarm state observable for one Session, reconnecting on transport reset. */

import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SwarmSnapshot } from '@deepseek-ai/dsh-swarm/types'
import type { SwarmSourceSnapshot } from './face.ts'

/** One open Host stream of Swarm snapshots. */
export interface SwarmStream extends AsyncIterable<SwarmSnapshot | null> {
  /** Close the stream immediately. */
  dispose: () => void
}

/** Dependencies used to open the Host stream and observe transport resets. */
export interface SwarmSourceDeps {
  /**
   * Open the Host stream for this Session.
   * @param signal - abort signal owned by this source.
   * @returns live async iterable stream handle.
   */
  readonly open: (signal: AbortSignal) => SwarmStream
  /**
   * Subscribe to connection resets so the stream reopens cleanly after reconnect.
   * @param listener - invoked on connection reset.
   * @returns unsubscribe disposer.
   */
  readonly subscribeReset: (listener: () => void) => () => void
}

/** Per-Session observable handle returned by {@link createSwarmSource}. */
export interface SwarmSource {
  /** Observable bound as `useSwarm` by the slot renderer. */
  readonly observable: HostObservable<SwarmSourceSnapshot>
  /** Close any open stream and release all listeners. */
  readonly close: () => void
}

/**
 * Create a lazy Swarm state source for one Session.
 * Opens the Host stream on the first subscriber, closes it when the last subscriber leaves,
 * and transparently reopens on `connection/reset`.
 * @param deps - stream opener and reset subscription.
 * @returns observable and lifecycle disposer.
 */
export function createSwarmSource(deps: SwarmSourceDeps): SwarmSource {
  let state: SwarmSourceSnapshot = { ready: false, snapshot: null }
  const readers = new Set<() => void>()
  let active: { readonly stop: AbortController; readonly stream: SwarmStream } | undefined
  let stopReset: (() => void) | undefined

  const publish = (next: SwarmSourceSnapshot): void => {
    state = next
    for (const reader of [...readers]) reader()
  }

  const endStream = (): void => {
    const current = active
    active = undefined
    current?.stop.abort()
    current?.stream.dispose()
  }

  const startStream = (): void => {
    const stop = new AbortController()
    const opened = { stop, stream: deps.open(stop.signal) }
    active = opened
    void (async () => {
      try {
        for await (const snapshot of opened.stream) {
          if (active !== opened) return
          publish({ ready: true, snapshot })
        }
      } catch (_streamEnded) {
        // Stream termination or transport drop settles cleanly until next reset or resubscribe.
      }
      if (active !== opened) return
      active = undefined
    })()
  }

  const close = (): void => {
    readers.clear()
    stopReset?.()
    stopReset = undefined
    endStream()
  }

  return {
    observable: {
      getSnapshot: () => state,
      subscribe(reader) {
        readers.add(reader)
        if (readers.size === 1) {
          stopReset = deps.subscribeReset(() => {
            endStream()
            startStream()
          })
          startStream()
        }
        return () => {
          readers.delete(reader)
          if (readers.size === 0) close()
        }
      },
    },
    close,
  }
}
