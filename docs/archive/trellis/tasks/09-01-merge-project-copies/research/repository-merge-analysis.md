> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# Repository merge analysis

## Source state

| Source | Current branch | HEAD | Working tree |
|---|---|---|---|
| `learn/opensupport-agentops` | `dev` | `e6849a8` | Tracked files clean; untracked Trellis task material exists |
| `Internship/opensupport-agentops` | `fix/ssrf-allowlist-and-quality-hardening` | `6e54e23` | Clean |

Both repositories use `ssh://git@ssh.github.com:443/Grove-ovo/opensupport-agentops.git`
as `origin`. The destination path does not yet exist.

## Commit relationship

The current tips share merge base `f594706`.

* `learn/dev` has 3 exclusive commits after the merge base.
* The Internship security-fix tip has 50 exclusive commits after the merge base.
* `Internship/dev` alone is 47 commits ahead of the merge base.
* The `learn` side primarily contributes the August bilingual dashboard change,
  its archived Trellis task, and journal bookkeeping.
* The Internship side contains the broader July development line: bilingual UI,
  deployment validation, production integration, CI fixes, and SSRF hardening.

## Ref inventory

There are no tags in either source. Every local branch name from the `learn`
copy also exists in the Internship copy.

The Internship copy has one stash at `3ebb54e`:
`pre-existing dirty worktree (not part of task 09-01)`. The `learn` copy has no
stash. The consolidated repository must retain the Internship stash at the
standard `refs/stash` ref so normal `git stash list` and recovery still work.
Both copies also contain non-colliding `refs/codex/turn-diffs/*` checkpoint refs;
these are carried forward as supporting recovery metadata.

Only three same-named branch tips differ:

| Branch | Relationship |
|---|---|
| `dev` | Diverged; requires the real merge described below |
| `main` | `learn/main` is an ancestor of `Internship/main` |
| `feat/i18n-language-switcher` | The `learn` tip is an ancestor of the Internship tip |

All other shared branch names point to identical objects. The Internship copy
also has seven branch names absent from `learn`: `claude/cranky-dirac-be76ad`,
`feat/bilingual-operator-ui`, `feat/bilingual-operator-ui-complete`,
`feat/cloudflare-temporary-deploy-readiness`,
`feat/production-server-deployment-validation`,
`feat/web-locale-parity-ci-guard`, and
`fix/ssrf-allowlist-and-quality-hardening`.

The consolidated regular branch set can therefore use the Internship tips for
all names, except unified `dev`, which will point at the new merge commit.
`source/learn/dev`, `source/internship/dev`, and
`source/internship/fix/ssrf-allowlist-and-quality-hardening` retain the original
important tips explicitly.

## Trial merge

A no-commit merge of `learn/dev` into the Internship security-fix tip was run in
`/private/tmp/opensupport-merge-analysis.xzlEtw/trial`.

Git merged the non-overlapping backend, deployment, security, and several
frontend files automatically. Sixteen conflicts remain, limited to:

* duplicate or evolved localization catalogs/components;
* frontend tests and views that use the competing localization APIs;
* two Trellis workspace journal/index files.

This confirms the histories are related and can be merged normally. There is no
unrelated-history or object corruption condition.

## Recommended consolidation

1. Use `6e54e23` as the baseline because it contains the complete later
   development and security line.
2. Merge `e6849a8` with a real two-parent merge commit so the `learn` work remains
   reachable and auditable.
3. Resolve frontend conflicts semantically: retain later security/deployment and
   mobile-CI behavior, while incorporating any August localization behavior or
   tests not already present on the Internship side.
4. Combine Trellis journals without dropping either source's entries.
5. Preserve original divergent tips under explicit `source/learn/*` and
   `source/internship/*` refs before advancing the unified `dev` branch.
6. Copy only `git ls-files --others --exclude-standard` material from the source
   working trees; do not copy ignored caches or build output.
7. Leave both old directories available as rollback copies. The merge-task files
   created for this operation may be removed from the `learn` copy after they are
   safely present in the consolidated repository.

## Verification

* No unmerged index entries.
* Frontend localization/type contracts and targeted tests pass.
* Project typecheck/lint/tests are run in proportion to available dependencies.
* `git fsck --full`, source-tip ancestry checks, refs/remotes, and working-tree
  status are recorded after materializing the destination.
