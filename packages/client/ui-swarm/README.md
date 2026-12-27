---
description: "Web and Desktop Swarm UI: Right Sidebar tab with Overview, shared message board, screenshot timeline, worker roster with split-pane inspection, and chat entry points."
kind: "reference"
---

# `@deepseek-ai/dsh-client-ui-swarm`

English | [中文](README.zh.md)

## Summary

`@deepseek-ai/dsh-client-ui-swarm` renders the interactive Swarm interface over `@deepseek-ai/dsh-swarm` Typert streams. It contributes a persistent Right Sidebar tab (`kind: 'swarm'`) with **Overview** (goal, workstream threads, screenshot timeline with lightbox, milestones), **Board** (channels, search, markdown posts, direct user posting), and **Roster** (live states, model switcher, git worktree paths, cursor telemetry, kill control, and split-pane worker chat inspection via `subagentchat`). It also adds a composer dock status strip, Session header toggle, Session Panel activity, `/swarm` command receipt, and custom inline tool rows.

## Configuration

This browser plugin takes no configuration; it connects automatically to `ctx.remote.swarm` when loaded in `web-app`.

## Model Experience

This browser plugin contributes presentation only and adds no model-facing prompt or tool surface.

## Known Limitations and Deferred Work

The Swarm tab is Session-scoped via Right Sidebar layout persistence; a host-wide cross-session Swarm directory panel is not yet included.
