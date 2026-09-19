> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# Technical Design

Status: Implemented and verified

`ReplayEvalRunner` receives an `EvalCandidateExecutor` adapter. It freezes each
normalized observation into an `EvalCaseResult` and derives one immutable
`EvalRun` summary using project-owned metric functions.
