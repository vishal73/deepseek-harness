---
description: "Shared-message-board Swarm orchestration service, channels, isolated git workspaces, stall watchdog, Overview plan sync, and live Typert RPC streaming."
kind: "reference"
---

# `@deepseek-ai/dsh-swarm`

English | [中文](README.zh.md)

## Summary

`@deepseek-ai/dsh-swarm` provides `ctx.swarm`, a shared-message-board orchestration runtime for coordinating a root coordinator Session and multiple independent worker Sessions. It persists board history, channels, roster state, and Overview plans (`plan.json`) in `ctx.storageDomain`, provisions isolated git worktrees (`share`) or clones (`branch`) per worker, runs an in-process stall watchdog, serves flagged screenshot attachments, and streams live snapshots over Typert RPC (`@Remote({ mode: 'stream' }) follow`).

## Configuration

| Field | Type | Default | Description |
|---|---|---|---|
| `maxWorkers` | `number` | `16` | Maximum non-killed workers per Swarm. |
| `maxDepth` | `number` | `4` | Maximum subagent delegation depth for Swarm workers and helpers. |
| `defaultWaitTimeoutMs` | `number` | `300000` | Default timeout for `swarm_wait` calls in milliseconds. |
| `stallCheckIntervalMs` | `number` | `180000` | Tick interval of the in-process stall watchdog in milliseconds. |
| `autoMonitorDefault` | `boolean` | `true` | Whether newly activated Swarms start with the stall watchdog enabled. |

## Model Experience

Swarm tools in [`@deepseek-ai/dsh-tool-swarm`](../tool-swarm/README.md) call this service. Workers collaborate on an append-only numbered board (`#1`, `#2`, ...), wake on `@name`, `@all`, and `@#channel` mentions, park without burning turns via `swarm_wait`, and flag visual steps using `Screenshot: <path> | <caption>` lines.

## Known Limitations and Deferred Work

Swarm `share` and `branch` isolation modes require a local git repository on disk; remote SSH execution hosts keep `inherit` mode. In-process `swarm_wait` waiters and watchdog timers reset across Host restarts, while board posts, roster entries, channels, and `plan.json` persist across restarts.
