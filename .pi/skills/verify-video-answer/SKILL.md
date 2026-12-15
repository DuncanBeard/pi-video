---
name: verify-video-answer
description: Check whether askVideo can accept text before sending media or exceed ten provider requests. Use when changing request replay, read results, answer acceptance or the request limit.
---

# Verify video answers

Run the commands from the repository root. The coverage record applies to commit `2b99f3f1020b1ab9bc4507f7eaa750c92bc8c64a`.

1. Run `git diff 2b99f3f1020b1ab9bc4507f7eaa750c92bc8c64a -- src/astra.ts src/media.ts`. Compare changes to `askVideo` and the return contract of `readMedia` with `verification/VideoAnswer.tla`.
2. Run `tla-ts verification/VideoAnswer.tla` with `tla-ts` 0.0.8. Read each result with `/skill:statechart` from pi-rex-pstack. If a tool is missing, report that check as skipped. Ask before installing anything.
3. Run `npm run verify` with Node.js 22.19 or later. Run `npm test` for coverage of FFmpeg and Pi. A model pass cannot replace either check.

## Compare the model with the code

A provider step starts when `askVideo` calls `request([...history])`. `Read` stops at the await of `readMedia`. Its result either appends a diagnostic string or supplies frames, audio or both. `counted` represents nonzero local media counters. `sent` represents the kinds of media in the input the provider saw. Metadata and diagnostic strings do not count.

- `AnswerHasMedia`. Accepting text requires a request that carried media. Otherwise Pi could present a guess as a video observation.
- `RequestBound`. Each question makes at most ten provider requests. Extra requests can cost the user money.

The model assumes one question, one native call per nonterminal reply and stateless replay. It combines errors into rejection. It omits byte sizes, timing, multiple calls in a reply and transport behavior. The executable check replaces the decoder and provider. It enumerates all traces ending in text or an empty answer through five responses, then checks selected tenth-request cases. It does not check every longer trace or cancellation. Neither check proves that Astra understood a recording.

## Investigate a failure

Replay the shortest failing sequence through `askVideo` with a deterministic provider. Inspect each request input for the matching `video_read_call_output`. If the model admits a step the code cannot take, fix the model. If the code violates the promise, report the steps and the user impact. Do not relax a rule to get a pass.

For an intentional behavior change, update the rule and the executable check together. Confirm each rule fails on a broken copy. For example, replace media with a diagnostic in the replayed output or allow an eleventh request. Restore the copy and rerun the checks. Advance the sync commit only after checking that the model still describes the new committed code.
