> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# 合并 opensupport-agentops 两个开发副本

## Goal

将 `/Users/grove/Project/learn/opensupport-agentops` 与
`/Users/grove/Project/Internship/opensupport-agentops` 合并为一个统一项目，结果位于
`/Users/grove/Project/opensupport-agentops`，同时保留可追溯的 Git 历史与尚未提交的有效工作。

## What I already know

* 两个源目录都是独立 Git 工作区，且指向同一个 GitHub 远端。
* `learn` 副本当前位于 `dev`，相对 `origin/dev` ahead 3，并包含未跟踪的 Trellis 任务资料。
* `Internship` 副本当前位于 `fix/ssrf-allowlist-and-quality-hardening`，相对同名远端分支 ahead 1，工作区干净。
* 目标目录目前不存在。

## Requirements

* 统一仓库必须保留两个副本中所有仅本地存在的提交、分支、标签、stash 和不冲突的自定义恢复 refs。
* 统一工作树必须包含两个副本中所有应保留的未提交、未跟踪项目资料。
* 除本次操作新建的 Trellis 任务记录外，合并过程中不得修改、删除或覆盖两个源目录；任务记录进入目标仓库后可从 `learn` 副本移除，使两个旧目录继续作为回退备份。
* 目标仓库继续使用现有 `origin` 远端。
* 不复制依赖缓存、构建产物或其他可再生的 Git ignored 文件。
* 所有文件冲突必须基于 Git 历史、提交意图和实际内容显式解决，不做静默覆盖。

## Acceptance Criteria

* [ ] `/Users/grove/Project/opensupport-agentops` 是有效且可用的 Git 工作区。
* [ ] 两个源副本所有独有提交均可从统一仓库中的分支或标签到达。
* [ ] `Internship` 副本中的 stash 可在统一仓库通过 `git stash list` 找到。
* [ ] 两个源副本的有效未提交资料均出现在统一工作区中。
* [ ] `git fsck` 未发现仓库损坏。
* [ ] 合并后的项目质量检查通过，或明确记录与本次合并无关的既有失败。
* [ ] 两个源目录保持原样，可作为回退副本。

## Definition of Done

* Git 历史、引用、工作区和远端配置完成校验。
* 合并决策与冲突处理有记录。
* 不自动推送远端，不删除旧副本。

## Technical Approach

先在临时目录通过本地 clone/fetch 汇集两个 `.git` 对象库和 refs；以 Internship 当前安全修复提交 `6e54e23` 为完整基线，用真实两父提交合并 `learn/dev` 的 `e6849a8`。冲突处理中保留后续部署、安全和移动端 CI 行为，并补入 8 月双语实现中尚未被后续开发覆盖的行为。统一 `dev` 指向合并结果，两侧原始尖端保存在显式 `source/learn/*` 与 `source/internship/*` 引用中。随后只叠加 Git 未跟踪且非 ignored 的有效资料，并执行仓库与项目检查。

## Decision (ADR-lite)

**Context**: 直接复制文件会丢失一侧的本地提交或静默覆盖内容。

**Decision**: 以 Git 对象和 refs 为主进行历史级合并，再处理工作树层面的未提交资料；源目录只读保留。

**Consequences**: 过程比文件覆盖多一步，但可审计、可回滚，并能验证两侧独有工作均未丢失。

## Out of Scope

* 删除或归档两个旧目录。
* 向远端 push。
* 与副本合并无关的产品功能开发或大规模代码重构。

## Technical Notes

* 本任务属于仓库整合，不修改产品层实现；Trellis 的包级编码规范不直接适用。
* 依赖缓存和构建产物按目标仓库 `.gitignore` 重新生成。
* 提交关系和试合并结果记录于 `research/repository-merge-analysis.md`。
