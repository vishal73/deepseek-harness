/** Roster name validation, board mention extraction, tag detection, and screenshot line parsing. */

import { extname, isAbsolute } from 'node:path'
import { SwarmError } from './error.ts'
import type { SwarmMessageMentions } from './types.ts'

/** Valid worker roster name pattern matching `native_swarm`: lowercase, 1-24 chars. */
const WORKER_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,23}$/u

/** Valid channel slug pattern: lowercase, 1-32 chars, no leading `#`. */
const CHANNEL_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/u

/** Reserved roster names that workers cannot claim. */
export const RESERVED_ROSTER_NAMES = new Set(['all', 'coordinator', 'user'])

/** Built-in default channel name. */
export const MAIN_CHANNEL = 'main'

/** Coordinator roster name. */
export const COORDINATOR_NAME = 'coordinator'

/** Supported image extensions for timeline screenshots and their MIME types. */
const SCREENSHOT_MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

/** Parsed candidate screenshot line extracted from a board message before filesystem checks. */
export interface ParsedScreenshotLine {
  /** Raw absolute path written in the post. */
  readonly path: string
  /** Optional caption after `|`. */
  readonly caption: string
  /** MIME type inferred from the file extension. */
  readonly mimeType: string
}

/**
 * Validate a worker roster name (including any `-<k>` suffix).
 * @param name - candidate roster name.
 * @returns normalized valid name.
 * @throws {@link SwarmError} `SWARM_INVALID_NAME` when invalid or reserved.
 */
export function validateWorkerName(name: string): string {
  const trimmed = name.trim()
  if (!WORKER_NAME_PATTERN.test(trimmed)) {
    throw new SwarmError(
      `Invalid worker name ${JSON.stringify(name)}: must be 1-24 lowercase characters matching [a-z0-9][a-z0-9_-]*`,
      'SWARM_INVALID_NAME',
    )
  }
  if (RESERVED_ROSTER_NAMES.has(trimmed) || trimmed.startsWith('coordinator-')) {
    throw new SwarmError(
      `Worker name ${JSON.stringify(trimmed)} is reserved`,
      'SWARM_INVALID_NAME',
    )
  }
  return trimmed
}

/**
 * Validate a channel name (accepts optional leading `#` and strips it).
 * @param raw - raw channel name.
 * @returns normalized channel slug without `#`.
 * @throws {@link SwarmError} `SWARM_INVALID_CHANNEL` when malformed.
 */
export function normalizeChannelName(raw: string): string {
  const stripped = raw.trim().replace(/^#/u, '')
  if (!CHANNEL_NAME_PATTERN.test(stripped)) {
    throw new SwarmError(
      `Invalid channel name ${JSON.stringify(raw)}: must be 1-32 lowercase characters matching [a-z0-9][a-z0-9_-]*`,
      'SWARM_INVALID_CHANNEL',
    )
  }
  return stripped
}

/**
 * Map a swarm worker name to a DSH `SubagentRuntime` name (`/^[a-z][a-z0-9-]{0,31}$/`).
 * @param workerName - validated swarm worker name.
 * @returns valid subagent name prefixed with `sw-`.
 */
export function toSubagentName(workerName: string): string {
  const normalized = workerName.replaceAll('_', '-')
  return `sw-${normalized}`.slice(0, 32)
}

/**
 * Extract `@name`, `@all`, and `@#channel` mentions from a board message.
 * Strips fenced code blocks and inline code spans before scanning so code snippets do not trigger wakeups.
 * @param text - raw board message body.
 * @returns deduplicated mention targets.
 */
export function parseMentions(text: string): SwarmMessageMentions {
  const withoutFences = text.replace(/```[\s\S]*?```/gu, ' ').replace(/`[^`\n]+`/gu, ' ')
  const members: string[] = []
  const memberSet = new Set<string>()
  const channels: string[] = []
  const channelSet = new Set<string>()
  let all = false

  // Channel mentions: `@#channel` preceded by start or non-identifier char.
  const channelRegex = /(?:^|[^A-Za-z0-9_-])@#([a-z0-9][a-z0-9_-]{0,31})\b/gu
  for (const match of withoutFences.matchAll(channelRegex)) {
    const channel = match[1]
    if (channel !== undefined && !channelSet.has(channel)) {
      channelSet.add(channel)
      channels.push(channel)
    }
  }

  // Member / broadcast mentions: `@name` or `@all` preceded by start or non-identifier char.
  const memberRegex = /(?:^|[^A-Za-z0-9_.-])@([a-z0-9][a-z0-9_-]{0,23})(?=$|[^A-Za-z0-9_-])/gu
  for (const match of withoutFences.matchAll(memberRegex)) {
    const target = match[1]
    if (target === undefined) continue
    if (target === 'all') {
      all = true
      continue
    }
    if (!memberSet.has(target)) {
      memberSet.add(target)
      members.push(target)
    }
  }

  return { members, channels, all }
}

/**
 * Detect whether a board post marks task completion (`[done]`).
 * @param text - raw message body.
 * @returns true when `[done]` appears as a marker token.
 */
export function hasDoneTag(text: string): boolean {
  return /(?:^|\s)\[done\](?=$|\s|[:.,!?;])/iu.test(text)
}

/**
 * Detect whether a board post is a stall alert (`[stall]`).
 * @param text - raw message body.
 * @returns true when `[stall]` appears as a marker token.
 */
export function hasStallTag(text: string): boolean {
  return /(?:^|\s)\[stall\](?=$|\s|[:.,!?;])/iu.test(text)
}

/**
 * Extract `Screenshot: <absolute path> | <caption (optional)>` lines from a board post.
 * Only lines pointing to absolute paths with supported image extensions are returned.
 * @param text - raw message body.
 * @returns parsed screenshot entries in line order.
 */
export function parseScreenshotLines(text: string): ParsedScreenshotLine[] {
  const results: ParsedScreenshotLine[] = []
  const seen = new Set<string>()
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim()
    const match = /^Screenshot:\s*(.+)$/iu.exec(line)
    if (!match?.[1]) continue
    const payload = match[1].trim()
    const pipeIndex = payload.indexOf('|')
    const rawPath = (pipeIndex >= 0 ? payload.slice(0, pipeIndex) : payload).trim()
    const caption = (pipeIndex >= 0 ? payload.slice(pipeIndex + 1) : '').trim()
    if (rawPath === '' || !isAbsolute(rawPath)) continue
    const mimeType = SCREENSHOT_MIME_BY_EXT[extname(rawPath).toLowerCase()]
    if (mimeType === undefined) continue
    if (seen.has(rawPath)) continue
    seen.add(rawPath)
    results.push({ path: rawPath, caption, mimeType })
  }
  return results
}

/**
 * Check whether a roster member name matches a single mention target (exact name or numbered group prefix).
 * @param memberName - member's roster name.
 * @param memberGroup - member's optional numbered group base name.
 * @param target - mention token without `@`.
 * @returns true when the mention targets this member.
 */
export function memberMatchesMention(
  memberName: string,
  memberGroup: string | undefined,
  target: string,
): boolean {
  return memberName === target || (memberGroup !== undefined && memberGroup === target)
}
