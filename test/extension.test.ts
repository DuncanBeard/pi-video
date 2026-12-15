import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { fixture } from "./fixture.ts";

const model = "gpt-6.3-astra";
const answer = "Red, then blue.";

// Drive the real Pi CLI with a private agent directory and a loopback-only
// Responses endpoint. This exercises slash dispatch, tool registration, raw SSE
// handling, media replay, and the final answer without signing in or billing.
test("print mode waits for /video and returns the read_video answer", async t => {
  const { dir } = fixture(t);
  const agentDir = join(dir, "agent");
  mkdirSync(agentDir);
  const requests: string[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const n = requests.push(body);
    let item: object;
    if (n === 1) {
      item = { type: "function_call", id: "fc_1", name: "read_video", status: "completed",
        call_id: "call_1", arguments: JSON.stringify({ question: "What colors?", path: "attached" }) };
    } else if (n === 2) {
      item = { type: "video_read_call", id: "vrc_1", video_id: "clip", call_id: "call_2",
        status: "completed", modalities: ["frames", "audio"], start_seconds: 0, end_seconds: 2,
        frames: { fps: 2, size: { width: 100, height: 60 } }, compression: 0.05 };
    } else {
      item = { type: "message", id: "msg_" + n, role: "assistant", status: "completed",
        content: [{ type: "output_text", text: answer, annotations: [] }] };
    }
    const response = { id: "resp_" + n, object: "response", model, status: "completed", output: [item],
      usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } };
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const event of [
      { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
      { type: "response.output_item.added", output_index: 0, item },
      { type: "response.output_item.done", output_index: 0, item },
      { type: "response.completed", response },
    ]) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    res.end();
  });
  t.after(() => { server.close(); });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  assert(address && typeof address !== "string");
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({
    providers: { localtest: {
      api: "openai-responses", apiKey: "synthetic", baseUrl: "http://127.0.0.1:" + address.port,
      models: [{ id: model, reasoning: true, input: ["text", "image"] }],
    } },
  }));
  const invocation = promisify(execFile)(process.execPath, [
    resolve("node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"),
    "--offline", "--no-session", "-nc", "-ns", "-np", "-ne", "-e", process.cwd(),
    "--tools", "read_video", "--model", "localtest/" + model, "-p",
    '/video "color test.mp4" -- What colors?',
  ], { cwd: dir, env: { ...process.env, PI_CODING_AGENT_DIR: agentDir }, timeout: 30_000 });
  invocation.child.stdin?.end();
  const result = await invocation;
  assert.equal(result.stdout.trim(), answer, result.stderr || "Pi exited before answering.");
  assert.equal(requests.length, 4);
  const [outer, first, second, last] = requests.map(body => JSON.parse(body));
  assert.match(JSON.stringify(outer.input), /Local video attachment/);
  assert.deepEqual(first.tools, [{ type: "video_read", execution: "client" }]);
  assert.equal(first.input[0].content[1].type, "input_video_reference");
  assert.equal(first.store, false);
  assert.equal(second.input[1].execution, "client");
  assert.equal(second.input[1].compression, 0.05);
  const media = second.input[2];
  assert.equal(media.call_id, "call_2");
  assert.equal(media.output.frames.length, 4);
  assert.match(media.output.audio.audio_url, /^data:audio\/wav/);
  assert.match(JSON.stringify(last.input), /Red, then blue/);
  assert.doesNotMatch(JSON.stringify(last.input), /base64|color test\.mp4/);
});
