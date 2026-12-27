---
description: "Web 与桌面端群智协作界面：包含概览、共享消息板、截图时间线、支持分屏查看会话的成员花名册及对话入口。"
kind: "reference"
---

# `@deepseek-ai/dsh-client-ui-swarm`

[English](README.md) | 中文

## Summary

`@deepseek-ai/dsh-client-ui-swarm` 基于 `@deepseek-ai/dsh-swarm` 的 Typert 实时流渲染群智协作界面。本插件在右侧边栏注册持久化标签页（`kind: 'swarm'`），包含**概览**（目标、工作流分组、带灯箱预览的截图时间线、最新里程碑）、**消息板**（频道切换、搜索筛选、Markdown 消息流与用户直接发言）以及**成员**（实时状态、模型切换、Git worktree 路径、游标状态、终止控制，以及通过 `subagentchat` 分屏查看成员会话），同时提供输入框上方状态条、会话顶栏开关、会话面板活动项、`/swarm` 命令回执与自定义工具卡片。

## Configuration

本浏览器插件无配置项，在 `web-app` 中加载后自动连接 `ctx.remote.swarm`。

## Model Experience

本浏览器插件仅负责界面展示，不向模型注入提示词或工具。

## Known Limitations and Deferred Work

当前群智面板按会话作用域持久化在右侧边栏，尚未提供跨会话全局群智目录面板。
