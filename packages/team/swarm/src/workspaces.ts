/** Isolated git worktree (`share`) and local clone (`branch`) lifecycle for swarm workers. */

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { SwarmError } from './error.ts'
import type { SwarmWorkspaceMode } from './types.ts'

const execFileAsync = promisify(execFile)

/** Prepared workspace location returned when creating a swarm worker. */
export interface PreparedSwarmWorkspace {
  /** Absolute directory assigned as the worker's working directory. */
  readonly path: string
  /** Created git branch name for `share` or `branch` modes. */
  readonly branch?: string
  /** Source git repository root used for worktree cleanup on `kill`. */
  readonly repoRoot?: string
}

async function runGit(args: readonly string[], cwd: string, signal?: AbortSignal): Promise<string> {
  try {
    const result = await execFileAsync('git', [...args], {
      cwd,
      signal,
      timeout: 120_000,
      maxBuffer: 4 * 1024 * 1024,
    })
    return result.stdout.trim()
  } catch (error: unknown) {
    let stderr = ''
    if (typeof error === 'object' && error !== null && 'stderr' in error) {
      const raw = (error as { stderr?: unknown }).stderr
      if (typeof raw === 'string') stderr = raw.trim()
      else if (raw instanceof Uint8Array) stderr = Buffer.from(raw).toString('utf8').trim()
    }
    const fallbackMessage = error instanceof Error ? error.message : String(error)
    const detail = stderr !== '' ? stderr : fallbackMessage
    throw new SwarmError(`git ${args[0] ?? ''} failed: ${detail}`, 'SWARM_WORKSPACE_FAILED', { cause: error })
  }
}

async function resolveGitRoot(cwd: string, signal?: AbortSignal): Promise<string> {
  try {
    return await runGit(['rev-parse', '--show-toplevel'], cwd, signal)
  } catch (error: unknown) {
    throw new SwarmError(
      `Workspace isolation requires a git repository, but ${JSON.stringify(cwd)} is not inside one`,
      'SWARM_WORKSPACE_FAILED',
      { cause: error },
    )
  }
}

function shortSwarmTag(rootSessionId: SessionId): string {
  return createHash('sha256').update(rootSessionId).digest('hex').slice(0, 8)
}

/**
 * Prepare a worker's working directory according to its requested isolation mode.
 * - `inherit`: reuses `baseCwd` directly.
 * - `share`: adds a linked git worktree under `<repoRoot>/.agents/worktrees/swarm-<tag>-<worker>`.
 * - `branch`: creates an isolated local git clone under `<repoRoot>/.agents/worktrees/swarm-<tag>-<worker>-clone`.
 * @param options - mode, base directory, root session id, and worker name.
 * @returns prepared path and git metadata.
 * @throws {@link SwarmError} `SWARM_WORKSPACE_FAILED` when git worktree/clone creation fails.
 */
export async function prepareWorkerWorkspace(options: {
  readonly mode: SwarmWorkspaceMode
  readonly baseCwd: string
  readonly rootSessionId: SessionId
  readonly workerName: string
  readonly signal?: AbortSignal
}): Promise<PreparedSwarmWorkspace> {
  if (options.mode === 'inherit') return { path: options.baseCwd }

  const repoRoot = await resolveGitRoot(options.baseCwd, options.signal)
  const tag = shortSwarmTag(options.rootSessionId)
  const safeName = options.workerName.replace(/[^a-z0-9_-]/gu, '-')
  const worktreesBase = join(repoRoot, '.agents', 'worktrees')
  await mkdir(worktreesBase, { recursive: true })

  if (options.mode === 'share') {
    const branch = `swarm/${tag}/${safeName}`
    const targetPath = join(worktreesBase, `swarm-${tag}-${safeName}`)
    await runGit(['worktree', 'add', '-b', branch, targetPath, 'HEAD'], repoRoot, options.signal)
    return { path: targetPath, branch, repoRoot }
  }

  const branch = `swarm/${tag}/${safeName}`
  const targetPath = join(worktreesBase, `swarm-${tag}-${safeName}-clone`)
  await runGit(['clone', '--local', repoRoot, targetPath], repoRoot, options.signal)
  await runGit(['checkout', '-b', branch], targetPath, options.signal)
  return { path: targetPath, branch, repoRoot }
}

/**
 * Remove a killed worker's `share` worktree or `branch` clone. Never deletes an `inherit` workspace.
 * @param options - workspace mode, path, and optional source repository root.
 */
export async function cleanupWorkerWorkspace(options: {
  readonly mode: SwarmWorkspaceMode
  readonly workspacePath: string
  readonly repoRoot?: string
}): Promise<void> {
  if (options.mode === 'inherit') return
  if (options.mode === 'share' && options.repoRoot !== undefined) {
    try {
      await runGit(['worktree', 'remove', '--force', options.workspacePath], options.repoRoot)
      await runGit(['worktree', 'prune'], options.repoRoot)
      return
    } catch (_worktreeCleanup) {
      // Fallback to direct removal if git worktree metadata was already pruned.
    }
  }
  await rm(options.workspacePath, { recursive: true, force: true })
}
