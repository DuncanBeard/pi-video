import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";

export function fixture(t: TestContext, silent = false) {
  const dir = mkdtempSync(join(tmpdir(), "pi-video-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "color test.mp4");
  execFileSync("ffmpeg", [
    "-v", "error", "-nostdin", "-f", "lavfi", "-i", "color=red:s=160x96:d=1:r=12",
    "-f", "lavfi", "-i", "color=blue:s=160x96:d=1:r=12",
    ...silent ? [] : ["-f", "lavfi", "-i", "sine=frequency=500:sample_rate=24000:duration=1,adelay=1000"],
    "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[v]", "-map", "[v]",
    ...silent ? [] : ["-map", "2:a", "-c:a", "aac"],
    "-c:v", "mpeg4", path,
  ]);
  return { dir, path };
}
