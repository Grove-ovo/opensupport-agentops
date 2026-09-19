# SOURCE — tau3-retail (τ²-Bench Retail domain)

Upstream evaluation data for the retail domain of **τ²-Bench** (referred to as τ³-Bench in
newer naming; the GitHub repository is still named `tau2-bench`).

This directory holds **verbatim upstream files**. Do not edit them in place — adapted cases
for this project belong in `eval/adapted/tau3-retail/`.

## Upstream

- Repository: https://github.com/sierra-research/tau2-bench
- Domain data path: `data/tau2/domains/retail/`
- Pinned commit: `2174a603f6d014ef94473ffa95957f6ce27100db`
  - Commit date: 2026-09-10
  - Commit subject: `leaderboard: link GPT Live announcement (#532)`
- Downloaded: 2026-09-16

Downloads are pinned to the commit above (not `main`) so the recorded revision always
matches the bytes on disk. To re-verify or re-fetch, use the commit-pinned URL form:

```text
https://raw.githubusercontent.com/sierra-research/tau2-bench/2174a603f6d014ef94473ffa95957f6ce27100db/<path>
```

## Files

| File | Upstream path | Size (bytes) | SHA-256 |
|---|---|---|---|
| `tasks.json` | `data/tau2/domains/retail/tasks.json` | 345982 | `8e03ebce7901bd6218e7a7dc3105faa9324091a68058f7fe61c65262868812e8` |
| `split_tasks.json` | `data/tau2/domains/retail/split_tasks.json` | 3263 | `ed0580ec52575b63fbf76568af42490da6ee7783ecb4aa81af46961291358f20` |
| `policy.md` | `data/tau2/domains/retail/policy.md` | 6699 | `2c9652afbce57d6e087768d37cda64d31c53d50b3e3225cfdb791bac66466467` |
| `db.json` | `data/tau2/domains/retail/db.json` | 2811616 | `413a65160adbdb5fde0ffc0015c49b6d70250b10c18128de169b597af7766765` |
| `LICENSE` | `LICENSE` | 1072 | `e67c5aa0074dfcaefd3c3a1aedb94cb539234aecd15d5a972574e3200e6252fe` |

Verify integrity at any time:

```bash
cd eval/external/tau3-retail
shasum -a 256 -c <<'EOF'
8e03ebce7901bd6218e7a7dc3105faa9324091a68058f7fe61c65262868812e8  tasks.json
ed0580ec52575b63fbf76568af42490da6ee7783ecb4aa81af46961291358f20  split_tasks.json
2c9652afbce57d6e087768d37cda64d31c53d50b3e3225cfdb791bac66466467  policy.md
413a65160adbdb5fde0ffc0015c49b6d70250b10c18128de169b597af7766765  db.json
e67c5aa0074dfcaefd3c3a1aedb94cb539234aecd15d5a972574e3200e6252fe  LICENSE
EOF
```

## Verified structure

Confirmed by parsing at download time (2026-09-16):

- `tasks.json` — JSON array of **114** tasks. Every task carries the keys
  `id`, `description`, `user_scenario`, `initial_state`, `evaluation_criteria`
  (all 114 have both `initial_state` and `evaluation_criteria`). Task ids are unique.
- `split_tasks.json` — object with `train` (74), `test` (40), `base` (114).
  `base` equals the full task-id set; `train` and `test` are disjoint and their union is
  exactly `base`.
- `db.json` — object with `products` (50), `users` (500), `orders` (1000).
- `policy.md` — retail agent policy: authentication requirement (locate user id by email,
  or name + zip), then order cancellation/modification, returns/exchanges, address changes,
  and profile/order/product lookup rules.
- `LICENSE` — MIT License, Copyright (c) 2025 Sierra Research. Retained per the original
  license terms.

## Usage notes

These files are the **data** layer only. Constructing a runnable evaluation additionally
requires the upstream tool implementations and runner (the τ²-Bench agent harness and the
domain tool/API definitions), which are not part of this directory.

Any project-specific adaptation — re-authored tasks, altered criteria, extra scoring
metadata — must be written to `eval/adapted/tau3-retail/`, leaving these files untouched so
they remain diffable against upstream.
