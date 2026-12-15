import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { openVideo, readMedia } from "../src/media.ts";
import { fixture } from "./fixture.ts";

function decode(url: string) {
  return Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
}

test("read clips at the requested timestamps, crop and resize, retain audio alignment", async t => {
  const { dir } = fixture(t);
  const video = await openVideo('@"color test.mp4"', dir, "tool");
  assert.deepEqual(video.metadata, {
    duration_seconds: 2, width: 160, height: 96, source_fps: 12, has_audio: true,
  });
  const read = await readMedia(video, {
    start_seconds: 0.5, end_seconds: 1.5, modalities: ["frames", "audio"],
    frames: { fps: 4, size: { width: 41, height: 33 }, crop: { x: 1, y: 1, width: 81, height: 70 } },
  });
  assert(typeof read !== "string" && read.frames && read.audio);
  assert.deepEqual(read.frames.map(f => f.timestamp_seconds), [0.5, 0.75, 1, 1.25]);
  const colors = read.frames.map(frame => {
    const rgb = execFileSync("ffmpeg", ["-v", "error", "-i", "pipe:0", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"],
      { input: decode(frame.image_url) });
    assert.equal(rgb.length, 41 * 33 * 3);
    return rgb[0]! > 200 ? "red" : rgb[2]! > 200 ? "blue" : "unknown";
  });
  assert.deepEqual(colors, ["red", "red", "blue", "blue"]);
  assert.equal(read.audio.start_seconds, 0.5);
  const wav = decode(read.audio.audio_url);
  assert.equal(wav.readUInt32LE(4), wav.length - 8);
  const pcm = wav.subarray(wav.indexOf("data", 12) + 8);
  assert.equal(pcm.length, 48_000);
  let offset = 0;
  while (offset < pcm.length && Math.abs(pcm.readInt16LE(offset)) < 200) offset += 2;
  assert(Math.abs(read.audio.start_seconds + offset / 48_000 - 1) < 0.01);
});

test("a seek between frames uses the frame on display, including at the end", async t => {
  const { dir, path } = fixture(t);
  const video = await openVideo(path, dir, "tool");
  const frameAt = async (start: number) => {
    const result = await readMedia(video, {
      start_seconds: start, end_seconds: start + 0.01, modalities: ["frames"], frames: { fps: 4 },
    });
    assert(typeof result !== "string" && result.frames?.length === 1);
    return result.frames[0]!.image_url;
  };
  const red = await frameAt(0);
  const blue = await frameAt(1);
  assert.notEqual(red, blue);
  assert.equal(await frameAt(0.99), red);
  assert.equal(await frameAt(1.99), blue);
});

test("a replaced attachment must be selected again", async t => {
  const { dir, path } = fixture(t);
  const video = await openVideo(path, dir, "command");
  appendFileSync(path, "changed");
  const call = { start_seconds: 0, end_seconds: 1, modalities: ["audio"] };
  await assert.rejects(readMedia(video, call), /changed/);
});

test("silent files, optional frame size and end-of-file clipping", async t => {
  const { path, dir } = fixture(t, true);
  const v = await openVideo(path, dir, "command");
  assert.equal(v.metadata.has_audio, false);
  const read = { start_seconds: 1, end_seconds: 4, modalities: ["frames", "audio"], frames: { fps: 2 } };
  const result = await readMedia(v, read);
  assert(typeof result !== "string");
  assert.equal(result.audio, undefined);
  assert.deepEqual(result.frames?.map(f => f.timestamp_seconds), [1, 1.5]);
  assert.match(String(await readMedia(v, { ...read, modalities: ["audio"] })), /No audio/);
});

test("reject network sources and agent paths outside cwd, allow explicit attachments", async t => {
  const { dir, path } = fixture(t);
  const cwd = join(dir, "project");
  mkdirSync(cwd);
  await assert.rejects(openVideo("https://example.com/movie.mp4", cwd, "command"), /local video/);
  await assert.rejects(openVideo("../color test.mp4", cwd, "tool"), /outside/);
  await assert.rejects(openVideo(path, cwd, "tool"), /outside/);
  assert.equal((await openVideo(path, cwd, "command")).metadata.width, 160);
  await assert.rejects(openVideo("missing.mp4", cwd, "tool"), /not found/);
});

test("invalid reads never reach the decoder; cancellation interrupts extraction", async t => {
  const { dir, path } = fixture(t);
  const v = await openVideo(path, dir, "tool");
  const read = { start_seconds: 0, end_seconds: 2, modalities: ["frames"], frames: { fps: 1 } };
  for (const patch of [
    { start_seconds: -1 }, { start_seconds: 3 }, { end_seconds: NaN }, { modalities: [] },
    { frames: { fps: "bad" } }, { frames: { fps: 100 } }, { frames: { fps: 1, size: { width: 4096, height: 4096 } } },
    { frames: { fps: 1, crop: { width: 100, height: 90, x: 80, y: 10 } } },
  ]) {
    assert.equal(typeof await readMedia(v, { ...read, ...patch }), "string");
  }
  await assert.rejects(readMedia(v, read, AbortSignal.abort()), { name: "AbortError" });
});
