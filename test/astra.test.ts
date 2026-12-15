import assert from "node:assert/strict";
import { test } from "node:test";
import { askVideo, type Request } from "../src/astra.ts";
import { openVideo, type Video } from "../src/media.ts";
import { fixture } from "./fixture.ts";

const usage = {
  input: 10, output: 3, reasoning: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 13,
  cost: { input: 0.01, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.01 },
};
const metadata = { type: "video_metadata_call", execution: "client", video_id: "clip", call_id: "call_1" };
const read = {
  type: "video_read_call", video_id: "clip", call_id: "call_2", status: "completed",
  modalities: ["frames"], frames: { fps: 1 }, start_seconds: 0, end_seconds: 1,
};
const video: Video = {
  path: "not sent to provider", fingerprint: "unused",
  metadata: { width: 640, height: 360, duration_seconds: 4, has_audio: true, source_fps: 10 },
};
const progress = () => {};

test("stateless replay matches calls in order, preserves reasoning, and totals nested usage", async t => {
  const { dir, path } = fixture(t);
  const video = await openVideo(path, dir, "command");
  const thinking = { type: "reasoning", encrypted_content: "synthetic" };
  let calls = 0;
  const request: Request = async input => {
    calls++;
    if (calls === 1) return { output: [thinking, metadata, read], usage, text: "" };
    const frames = (input[5]?.output as { frames: unknown[] }).frames;
    return {
      text: JSON.stringify({
        first: input[1], metadata: input[4], readId: input[5]?.call_id,
        execution: input[3]?.execution, frameCount: frames.length,
      }),
      output: [], usage,
    };
  };
  const result = await askVideo(video, "What is the first color?", request, progress);
  assert.equal(result.isError, false);
  assert.deepEqual(JSON.parse(result.text), {
    first: thinking, metadata: { type: "video_metadata_call_output", call_id: "call_1", execution: "client", output: video.metadata },
    execution: "client", readId: "call_2", frameCount: 1,
  });
  assert.equal(result.usage.totalTokens, 26);
  assert.equal(result.usage.reasoning, 4);
  assert.equal(result.usage.cost.total, 0.02);
  assert.equal(result.details.frames, 1);
  assert.doesNotMatch(JSON.stringify(result), /base64/);
});

test("never report ungrounded answers or honor unexpected video identifiers", async () => {
  for (const output of [[], [{ ...read, video_id: "elsewhere" }], [{ ...read, execution: "server" }],
    [{ ...read, file_id: "file" }], [{ ...read, status: "incomplete" }]]) {
    const result = await askVideo(video, "Question", async () => ({ output, usage, text: "Guess" }), progress);
    assert(result.isError);
    assert.doesNotMatch(result.text, /Guess/);
    assert.equal(result.details.requests, 1);
  }
});

test("limits repeated requests, propagates cancellation and counts usage on failure", async () => {
  const loop: Request = async () => ({ output: [metadata], text: "", usage });
  const result = await askVideo(video, "Question", loop, progress);
  assert(result.isError);
  assert.match(result.text, /10-request limit/);
  assert.equal(result.usage.totalTokens, 130);
  await assert.rejects(askVideo(video, "Question", loop, progress, AbortSignal.abort()), { name: "AbortError" });
});
