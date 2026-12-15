import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const continuations = ["metadata", "diagnostic", "frames", "audio", "both"];
const endings = ["answer", "empty"];
const bound = 5;
const cap = 10;
const answer = "Synthetic answer.";
const video = {
  path: "unused", fingerprint: "unused",
  metadata: { duration_seconds: cap, width: 640, height: 360, source_fps: 10, has_audio: true },
};
const usage = {
  input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};
const mediaByTurn = Array.from({ length: cap }, (_, start) => {
  const frames = [{
    timestamp_seconds: start,
    image_url: "data:image/jpeg;base64," + Buffer.from(`frame ${start}`).toString("base64"),
  }];
  const audio = {
    start_seconds: start,
    audio_url: "data:audio/wav;base64," + Buffer.from(`audio ${start}`).toString("base64"),
  };
  return {
    diagnostic: "Specify frame rate and size.",
    frames: { frames },
    audio: { audio },
    both: { frames, audio },
  };
});

const mediaUrl = new URL("../src/media.ts", import.meta.url).href;
const hook = registerHooks({
  load(url, context, nextLoad) {
    if (url !== mediaUrl) return nextLoad(url, context);
    return {
      format: "module",
      shortCircuit: true,
      source: `
        const mediaByTurn = ${JSON.stringify(mediaByTurn)};
        export async function readMedia(_video, call) {
          const data = structuredClone(mediaByTurn[call.start_seconds]);
          if (call.modalities.length === 2) return data.both;
          if (call.modalities[0] === "audio") return data.audio;
          return call.frames ? data.frames : data.diagnostic;
        }
      `,
    };
  },
});
const { askVideo } = await import("../src/astra.ts").finally(() => hook.deregister());

function callFor(event, turn) {
  const base = { call_id: `call_${turn + 1}`, video_id: "clip" };
  if (event === "metadata") return { ...base, type: "video_metadata_call", execution: "client" };
  return {
    ...base, type: "video_read_call", status: "completed",
    start_seconds: turn, end_seconds: turn + 1,
    modalities: event === "both" ? ["frames", "audio"] : [event === "audio" ? "audio" : "frames"],
    ...(event === "frames" || event === "both" ? { frames: { fps: 1 } } : {}),
  };
}

function expectedReplay(event, turn) {
  const call = { ...callFor(event, turn), execution: "client" };
  const base = { call_id: call.call_id, execution: "client" };
  const result = event === "metadata"
    ? { ...base, type: "video_metadata_call_output", output: video.metadata }
    : { ...base, type: "video_read_call_output", status: "completed", output: mediaByTurn[turn][event] };
  return [call, result];
}

const videoItems = new Set([
  "video_metadata_call", "video_metadata_call_output", "video_read_call", "video_read_call_output",
]);

async function checkTrace(trace) {
  try {
    const requests = [];
    const result = await askVideo(structuredClone(video), "Synthetic question?", async input => {
      const turn = requests.length;
      requests.push(null);
      if (turn >= trace.length) throw new Error("Unexpected extra request");
      requests[turn] = structuredClone(input);
      const event = trace[turn];
      if (endings.includes(event)) return { output: [], text: event === "answer" ? answer : "", usage };
      return { output: [callFor(event, turn)], text: "Draft text alongside a call.", usage };
    }, () => {});

    assert.equal(requests.length, trace.length, "provider request count");
    for (const [turn, input] of requests.entries()) {
      assert(Array.isArray(input), `request ${turn + 1}: missing input array`);
      const replay = input.filter(item => videoItems.has(item.type));
      assert.deepEqual(replay, trace.slice(0, turn).flatMap(expectedReplay), `request ${turn + 1}: video replay by call_id`);
    }

    const gotMedia = trace.slice(0, -1).some(event => ["frames", "audio", "both"].includes(event));
    const accept = trace.at(-1) === "answer" && gotMedia;
    assert.equal(result.isError, !accept, `expected ${accept ? "an answer" : "rejection"}; got ${JSON.stringify(result.text)}`);
    if (accept) assert.equal(result.text, answer);
    return !result.isError;
  } catch (cause) {
    throw new Error(`Counterexample: ${trace.join(" -> ")}`, { cause });
  }
}

function* prefixes(length) {
  if (length === 0) {
    yield [];
    return;
  }
  for (const event of continuations) {
    for (const rest of prefixes(length - 1)) yield [event, ...rest];
  }
}

function* boundedTraces() {
  for (let depth = 1; depth <= bound; depth++) {
    for (const prefix of prefixes(depth - 1)) {
      for (const end of endings) yield [...prefix, end];
    }
  }
}

function* capTraces() {
  const dry = Array.from({ length: cap - 1 }, (_, turn) => turn % 2 === 0 ? "metadata" : "diagnostic");
  const metadataOnly = Array(cap - 1).fill("metadata");
  for (const prefix of [metadataOnly, dry, ["frames", ...dry.slice(1)], [...dry.slice(0, -1), "audio"]]) {
    for (const end of [...endings, ...continuations]) yield [...prefix, end];
  }
}

async function checkTraces(label, traces, expected) {
  const counts = { checked: 0, accepted: 0 };
  for (const trace of traces) {
    if (await checkTrace(trace)) counts.accepted++;
    counts.checked++;
  }
  assert.deepEqual(counts, expected, `${label}: coverage counts`);
  console.log(`${label}: ${counts.checked} traces passed (${counts.accepted} accepted, ${counts.checked - counts.accepted} rejected).`);
}

await checkTraces(`Complete traces through ${bound} responses`, boundedTraces(), { checked: 1562, accepted: 750 });
await checkTraces(`Request ${cap} boundary witnesses`, capTraces(), { checked: 28, accepted: 2 });
