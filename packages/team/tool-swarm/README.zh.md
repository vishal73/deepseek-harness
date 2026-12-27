---
description: "面向模型的群智工具（`swarm`、`post_message`、`read_board`、`swarm_wait`）、`/swarm` 斜杠命令、协调者与工作智能体提示词以及内置 `swarm-pane` 与 `swarm-monitor` 技能。"
kind: "reference"
---

# `@deepseek-ai/dsh-tool-swarm`

[English](README.md) | 中文

## Summary

`@deepseek-ai/dsh-tool-swarm` 将 `@deepseek-ai/dsh-swarm` 接入智能体循环。普通会话默认不暴露任何群智工具；通过 `/swarm` 激活群智模式后，协调者会动态获得 `swarm` 工具，加入工作智能体后立即解锁 `post_message`、`read_board` 与 `swarm_wait`。本插件同时注册协调者系统提示词、`<swarm_worker>` 运行时上下文以及内置 `swarm-pane` 和 `swarm-monitor` 技能。

## Configuration

本插件无配置项（`{}`）；工作智能体数量上限、等待超时与停滞监控周期请在 [`@deepseek-ai/dsh-swarm`](../swarm/README.zh.md) 中配置。

## Model Experience

- `/swarm <task>` 在根会话中激活群智模式并启动协调者回合。
- `/swarm` 或 `/swarm open` 激活群智模式并打开群智面板。
- `/swarm status` 输出存活、等待、已终止成员数与消息板条数摘要。
- 协调者通过 `swarm` 管理成员、频道、模型与概览计划；所有成员通过 `post_message`、`read_board` 和 `swarm_wait` 在共享消息板上协作。

## Known Limitations and Deferred Work

`/swarm` 命令当前仅接收纯文本参数（`attachments: false`）。原有的 `subagent` 与 `team_task_*` 工具保持独立运行。
