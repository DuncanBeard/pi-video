import { execFile } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";

const exec = promisify(execFile);
const MiB = 1024 * 1024;
const maxFrames = 180;
const maxAudioSeconds = 180;
const inputOptions = [
  "-protocol_whitelist", "file",
  "-format_whitelist", "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,flv,mpeg,mpegts,asf",
];

export interface Metadata {
  duration_seconds: number;
  width: number;
  height: number;
  source_fps: number;
  has_audio: boolean;
}

export interface Video {
  path: string;
  fingerprint: string;
  metadata: Metadata;
}

interface Media {
  frames?: { timestamp_seconds: number; image_url: string }[];
  audio?: { start_seconds: number; audio_url: string };
}

const dimension = Type.Integer({ minimum: 1, maximum: 32768 });
const size = { width: dimension, height: dimension };
const offset = Type.Integer({ minimum: 0 });
const readSchema = Type.Object({
  start_seconds: Type.Number({ minimum: 0 }),
  end_seconds: Type.Number({ exclusiveMinimum: 0 }),
  modalities: Type.Array(Type.Union([Type.Literal("frames"), Type.Literal("audio")]), {
    minItems: 1, maxItems: 2, uniqueItems: true,
  }),
  frames: Type.Optional(Type.Union([Type.Null(), Type.Object({
    fps: Type.Number({ minimum: 0.0001, maximum: 120 }),
    size: Type.Optional(Type.Union([Type.Null(), Type.Object(size)])),
    crop: Type.Optional(Type.Union([Type.Null(), Type.Object({ ...size, x: offset, y: offset })])),
  })])),
});
type FrameOptions = NonNullable<Static<typeof readSchema>["frames"]>;

async function run(bin: "ffprobe" | "ffmpeg", args: string[], signal?: AbortSignal) {
  signal?.throwIfAborted();
  try {
    const { stdout } = await exec(bin, ["-v", "error", ...args], {
      signal, windowsHide: true, encoding: "buffer", maxBuffer: 24 * MiB, timeout: 45_000,
    });
    return stdout;
  } catch (error) {
    signal?.throwIfAborted();
    const { code, killed } = error as NodeJS.ErrnoException & { killed?: boolean };
    if (code === "ENOENT") throw new Error("Install FFmpeg with ffprobe and add both to PATH.");
    if (killed || code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
      throw new Error(`${bin} exceeded its time or output limit. Try a shorter clip.`);
    }
    throw new Error(`${bin} could not decode this video. Check its format and permissions.`);
  }
}

interface Stream {
  codec_type: string;
  width: number;
  height: number;
  duration?: string;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  disposition?: { attached_pic: number };
  side_data_list?: { rotation?: number }[];
}

function rate(value?: string) {
  const [n, d] = (value ?? "").split("/").map(Number);
  const fps = Number(n) / Number(d);
  return Number.isFinite(fps) && fps > 0 ? fps : 0;
}

async function fingerprint(path: string) {
  const file = await lstat(path);
  if (!file.isFile()) throw new Error("Select a regular local video file.");
  return [file.dev, file.ino, file.size, file.mtimeMs].join(":");
}

// Only the slash command can select files outside the workspace.
export async function openVideo(input: string, cwd: string, source: "command" | "tool", signal?: AbortSignal): Promise<Video> {
  const name = input.trim().replace(/^@/, "").replace(/^(["'])(.*)\1$/, "$2").replace(/^~(?=[/\\])/, () => homedir());
  if (/^(?:[a-z][a-z0-9+.-]+:|[/\\]{2})/i.test(name)) {
    throw new Error("Select a local video file, not a URL or network path.");
  }
  const path = await realpath(resolve(cwd, name)).catch(() => {
    throw new Error("Video not found. Check the path relative to Pi's working directory.");
  });
  if (source === "tool") {
    const rel = relative(await realpath(cwd), path);
    if (isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep)) {
      throw new Error("For videos outside the working directory, ask the user to attach one with /video.");
    }
  }
  if (!/\.(mp4|m4v|mov|mkv|webm|avi|flv|mpg|mpeg|ts|mts|m2ts|wmv|3gp)$/i.test(path)) {
    throw new Error("Expected a local video file, such as an MP4, MOV, MKV or WebM.");
  }
  const original = await fingerprint(path);
  const json = await run("ffprobe", [
    ...inputOptions, "-show_entries",
    "stream=codec_type,width,height,duration,avg_frame_rate,r_frame_rate:stream_side_data=rotation:stream_disposition=attached_pic:format=duration",
    "-of", "json", path,
  ], signal);
  const { streams, format }: { streams: Stream[]; format: { duration?: string } } = JSON.parse(json.toString());
  const video = streams.find(s => s.codec_type === "video" && !s.disposition?.attached_pic);
  if (!video) throw new Error("No video stream found.");
  const duration = Number(format.duration ?? video.duration);
  const fps = rate(video.avg_frame_rate) || rate(video.r_frame_rate);
  if (!Number.isFinite(duration) || duration <= 0 || !fps || !video.width || !video.height) {
    throw new Error("The video needs a known duration, frame rate and dimensions.");
  }
  const rotation = video.side_data_list?.find(s => s.rotation !== undefined)?.rotation ?? 0;
  const rotated = Math.abs(rotation) % 180 === 90;
  return { path, fingerprint: original, metadata: {
    duration_seconds: duration,
    width: rotated ? video.height : video.width,
    height: rotated ? video.width : video.height,
    source_fps: fps,
    has_audio: streams.some(s => s.codec_type === "audio"),
  } };
}

async function decode(video: Video, start: number, track: "frames" | "audio", options: string[], signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (await fingerprint(video.path).catch(() => null) !== video.fingerprint) {
    throw new Error("Video changed or is unavailable. Select it again before reading.");
  }
  // For frames, keep pre-roll until the fps filter selects the frame on
  // display at t=0. Accurate seeking drops it when seeking between frames.
  const seek = track === "frames" ? "-noaccurate_seek" : "-accurate_seek";
  return run("ffmpeg", [
    "-nostdin", seek, "-ss", start.toFixed(6), ...inputOptions, "-i", video.path,
    "-map_metadata", "-1", ...options, "pipe:1",
  ], signal);
}

async function frames(video: Video, start: number, end: number, options: FrameOptions, signal?: AbortSignal) {
  const { fps, crop } = options;
  const size = options.size ?? crop ?? video.metadata;
  const count = Math.ceil((end - start) * fps - 1e-9);
  if (count < 1 || count > maxFrames || size.width * size.height > 4_194_304 || Math.max(size.width, size.height) > 4096) {
    return "Request 1–180 frames at a time and at most 4 megapixels per frame. Shorten the interval or lower fps.";
  }
  if (crop && (crop.x + crop.width > video.metadata.width || crop.y + crop.height > video.metadata.height)) {
    return "The crop must fit within the source dimensions.";
  }

  // Decode the interval once, not one process/seek per frame. The fps grid
  // starts at the seek time. Round up so a later frame never moves earlier.
  const filters = [`fps=${fps}:start_time=0:round=up:eof_action=pass`];
  if (crop) filters.push(`crop=${crop.width}:${crop.height}:${crop.x}:${crop.y}:exact=1`);
  filters.push(`scale=${size.width}:${size.height}`);
  const jpeg = await decode(video, start, "frames", [
    "-map", "0:V:0", "-vf", filters.join(","), "-frames:v", String(count),
    "-c:v", "mjpeg", "-q:v", "3", "-f", "image2pipe",
  ], signal);

  // FFmpeg's JPEG encoder byte-stuffs the entropy stream; FF D9 ends an image.
  const result: NonNullable<Media["frames"]> = [];
  const eoi = Buffer.from([0xff, 0xd9]);
  for (let pos = 0; pos < jpeg.length;) {
    const marker = jpeg.indexOf(eoi, pos);
    if (marker < 0 || jpeg[pos] !== 0xff || jpeg[pos + 1] !== 0xd8) throw new Error("Incomplete JPEG output.");
    const timestamp_seconds = start + result.length / fps;
    if (timestamp_seconds >= end) break;
    result.push({ timestamp_seconds, image_url: "data:image/jpeg;base64," + jpeg.toString("base64", pos, marker + 2) });
    pos = marker + 2;
  }
  return result.length ? result : "No frames in this interval. Try an earlier time.";
}

async function audio(video: Video, start: number, duration: number, signal?: AbortSignal) {
  const wav = await decode(video, start, "audio", [
    "-map", "0:a:0", "-t", duration.toFixed(6), "-af", "aresample=24000:first_pts=0", "-ac", "1",
    "-c:a", "pcm_s16le", "-f", "wav",
  ], signal);
  // FFmpeg uses placeholder lengths when writing WAV to a non-seekable pipe.
  const data = wav.indexOf("data", 12);
  if (data < 0 || wav.length - data - 8 < 600) return undefined; // minimum 12.5 ms
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.writeUInt32LE(wav.length - data - 8, data + 4);
  return { start_seconds: start, audio_url: "data:audio/wav;base64," + wav.toString("base64") };
}

export async function readMedia(video: Video, request: unknown, signal?: AbortSignal): Promise<Media | string> {
  if (!Value.Check(readSchema, request)) return "Invalid read: specify a time range, modalities and, for frames, fps and size.";
  const { start_seconds: start, modalities } = request;
  const end = Math.min(video.metadata.duration_seconds, request.end_seconds);
  if (start >= end) return "Choose a nonempty interval inside the recording.";
  const result: Media = {};
  const wantAudio = modalities.includes("audio") && video.metadata.has_audio;
  if (wantAudio && end - start > maxAudioSeconds) return "Request at most 180 seconds of audio per read.";
  if (modalities.includes("frames")) {
    if (!request.frames) return "Specify frame rate and size.";
    const images = await frames(video, start, end, request.frames, signal);
    if (typeof images === "string") return images;
    result.frames = images;
  }
  if (wantAudio) result.audio = await audio(video, start, end - start, signal);
  if (!result.audio && !result.frames) return "No audio available for this interval.";
  return result;
}
