/** Typed Swarm domain failures. */

import { HarnessError } from '@deepseek-ai/dsh-llm'

/** Closed set of coded Swarm runtime errors. */
export type SwarmErrorCode =
  | 'SWARM_INVALID_CONFIG'
  | 'SWARM_NOT_ACTIVE'
  | 'SWARM_INVALID_NAME'
  | 'SWARM_DUPLICATE_NAME'
  | 'SWARM_MEMBER_NOT_FOUND'
  | 'SWARM_MEMBER_BUSY'
  | 'SWARM_MEMBER_KILLED'
  | 'SWARM_UNAUTHORIZED'
  | 'SWARM_INVALID_CHANNEL'
  | 'SWARM_CHANNEL_EXISTS'
  | 'SWARM_CHANNEL_NOT_FOUND'
  | 'SWARM_CHANNEL_ARCHIVED'
  | 'SWARM_INVALID_MODEL'
  | 'SWARM_WORKSPACE_FAILED'
  | 'SWARM_FORK_FAILED'
  | 'SWARM_INVALID_PLAN'
  | 'SWARM_SCREENSHOT_NOT_FOUND'
  | 'SWARM_INVALID_ARGS'

/** Structured failure raised by the Swarm runtime. */
export class SwarmError extends HarnessError {
  constructor(message: string, override readonly code: SwarmErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'SwarmError'
  }
}
