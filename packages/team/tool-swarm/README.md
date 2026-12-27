---
description: "Model-facing Swarm tools (`swarm`, `post_message`, `read_board`, `swarm_wait`), the `/swarm` slash command, coordinator and worker prompt guidance, and internal `swarm-pane` and `swarm-monitor` skills."
kind: "reference"
---

# `@deepseek-ai/dsh-tool-swarm`

English | [中文](README.zh.md)

## Summary

`@deepseek-ai/dsh-tool-swarm` connects `@deepseek-ai/dsh-swarm` to live Agent loops. Tools stay hidden on ordinary Sessions; activating Swarm mode via `/swarm` dynamically adds `swarm` to the coordinator and exposes `post_message`, `read_board`, and `swarm_wait` as soon as workers join. It also registers the coordinator system prompt, the `<swarm_worker>` runtime context, and internal `swarm-pane` and `swarm-monitor` skills.

## Configuration

This plugin takes no configuration (`{}`); configure worker limits, wait timeouts, and watchdog intervals on [`@deepseek-ai/dsh-swarm`](../swarm/README.md).

## Model Experience

- `/swarm <task>` activates Swarm mode on the root Session and starts the coordinator turn.
- `/swarm` or `/swarm open` activates Swarm mode and opens the Swarm UI pane.
- `/swarm status` prints a compact status line of working, waiting, and killed workers plus board post count.
- Coordinators manage workers, channels, models, and Overview plans via `swarm`; all members collaborate on the shared board via `post_message`, `read_board`, and `swarm_wait`.

## Known Limitations and Deferred Work

The `/swarm` command accepts text-only arguments (`attachments: false`). Existing `subagent` and `team_task_*` tools remain independent of Swarm mode.
