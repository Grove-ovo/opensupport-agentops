# Archived baseline — business-validation-v2

This directory preserves the **v2** business-validation dataset exactly as it stood before the
expectation model was reworked. It is a read-only reference: do not edit these files, and do
not point generators or loaders at them.

## Why it is kept

The rework changed the data format, the expected answers and the event definitions while the
dataset still declared `business-validation-v2`. Two evaluation runs could therefore look like
the same dataset while actually testing different questions. The working tree has been bumped
to `business-validation-v3`; this directory keeps the v2 baseline available so an earlier run
can still be identified and reproduced.

## Provenance

- Extracted from git commit `59e8c4945c83fa3eaef501dda5d7fc75e429b533` (the last commit whose
  working tree carried the v2 label).
- Files are byte-identical to that commit's `eval/` contents.

## Contents

| File | SHA-256 |
|---|---|
| `business_validation_cases.jsonl` | `34f4493a92aa2f3425c26997b0b5eb0ed4e076388f0e352d00be6f162b0c4bc4` |
| `business_validation_replay.jsonl` | `317e0895a96b0e9da9afee38e61aac000d2202958720d8f521e06905b0124438` |
| `business_validation_multiturn.jsonl` | `d7d07f204e828533e26405a87bd6b9f3a9c53ee0d3064c98d2694d4416656f2e` |
| `business_validation_security.jsonl` | `0e73abf2091feda640b0a2d54d8b2a38f83a6271f64990b8dc2af970cb4332ea` |
| `business_validation_provenance.json` | `4df7979c4364724bcce340d56e1a58ac9a3574352facfadf2be5f43c7d22753d` |
| `business_validation_case.schema.json` | `04ce29f32768832c511cb75735b91ba1e5dcdcc12ed013b6663d57438420db5c` |

Verify:

```bash
cd eval/archive/business-validation-v2
shasum -a 256 -c <<'EOF'
34f4493a92aa2f3425c26997b0b5eb0ed4e076388f0e352d00be6f162b0c4bc4  business_validation_cases.jsonl
317e0895a96b0e9da9afee38e61aac000d2202958720d8f521e06905b0124438  business_validation_replay.jsonl
d7d07f204e828533e26405a87bd6b9f3a9c53ee0d3064c98d2694d4416656f2e  business_validation_multiturn.jsonl
0e73abf2091feda640b0a2d54d8b2a38f83a6271f64990b8dc2af970cb4332ea  business_validation_security.jsonl
4df7979c4364724bcce340d56e1a58ac9a3574352facfadf2be5f43c7d22753d  business_validation_provenance.json
04ce29f32768832c511cb75735b91ba1e5dcdcc12ed013b6663d57438420db5c  business_validation_case.schema.json
EOF
```

## What differs in v3

v3 is a superset of v2 in shape but not in meaning. An evaluation result recorded against v2
is **not** comparable with a v3 result. The substantive differences:

- `turns[].actor` may be `customer|agent|system|external`, and non-customer turns carry
  `event` + `expected_event_effect`. v2 only allowed `customer` and capped turns at 5.
- `expected` gained `scope_classification`, `authorization_level`, `business_operations`,
  `communication_layer` (+ reason), `cards`, `permissions`, `human_state_change`.
- Refund/replacement write cases were reclassified as `out_of_scope_handoff` and now expect
  `handoff`; the legacy `create_refund_request_dry_run` is no longer an expected action.
- Human-takeover answers were corrected: a conversation already owned by a human no longer
  expects the Bot to reclaim it, and takeover is maintained across turns.
- The dataset grew from 360 to 363 rows (240 single-turn / 63 multi-turn / 60 security) to
  cover the damaged-goods after-sales approval chain.
