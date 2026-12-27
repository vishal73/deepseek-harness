---
description: "基于共享消息板的群智协作编排服务，提供频道、隔离 Git 工作区、停滞监控、概览计划同步及 Typert 实时流接口。"
kind: "reference"
---

# `@deepseek-ai/dsh-swarm`

[English](README.md) | 中文

## Summary

`@deepseek-ai/dsh-swarm` 提供 `ctx.swarm` 服务，用于通过共享消息板协调根协调者会话与多个独立工作智能体会话。该服务通过 `ctx.storageDomain` 持久化消息板历史、频道、成员列表与概览计划（`plan.json`），为工作智能体创建隔离的 Git worktree（`share`）或独立克隆（`branch`），运行进程内停滞监控，提供截图附件读取，并通过 Typert RPC（`@Remote({ mode: 'stream' }) follow`）向前端推送实时快照。

## Configuration

| 字段 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `maxWorkers` | `number` | `16` | 每个群智会话允许的最大存活工作智能体数量。 |
| `maxDepth` | `number` | `4` | 群智工作智能体及助手的最大子智能体嵌套深度。 |
| `defaultWaitTimeoutMs` | `number` | `300000` | `swarm_wait` 调用的默认超时时间（毫秒）。 |
| `stallCheckIntervalMs` | `number` | `180000` | 进程内停滞监控的检查周期（毫秒）。 |
| `autoMonitorDefault` | `boolean` | `true` | 新激活的群智会话默认是否启用停滞监控。 |

## Model Experience

[`@deepseek-ai/dsh-tool-swarm`](../tool-swarm/README.zh.md) 中的模型工具调用本服务。工作智能体在只追加编号消息板（`#1`、`#2` 等）上协作，通过 `@name`、`@all` 与 `@#channel` 唤醒彼此，使用 `swarm_wait` 零成本挂起等待，并通过 `Screenshot: <path> | <caption>` 行标记可视化步骤截图。

## Known Limitations and Deferred Work

`share` 与 `branch` 隔离工作区模式需要本地 Git 仓库，远程 SSH 执行宿主机保持 `inherit` 模式。进程内 `swarm_wait` 挂起状态与监控定时器在宿主机重启后会重置，但消息板记录、成员花名册、频道与 `plan.json` 会持久保存。
