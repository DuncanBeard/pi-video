# pi-video

Ask [Pi](https://pi.dev) about a screen recording, including what was said or heard. GPT-6.3 Astra picks the time ranges, frame rates, crops and resolutions to inspect using its native [`video_read` tool](https://developers.openai.com/api/docs/guides/tools-video-understanding). FFmpeg decodes the requested frames and audio locally.

## Install

- Pi 1.5.2 or later (tested with 1.5.2), with `gpt-6.3-astra` available through a provider that supports `openai-responses` and client-side video reads. Tested with `github-copilot`.
- `ffmpeg` and `ffprobe` on your PATH. Check both with `ffmpeg -version` and `ffprobe -version`.
- Git access to this private repository.

```sh
pi install git:github.com/DuncanBeard/pi-video
```

Restart Pi or run `/reload`. Use `/login` and `/model` to select GitHub Copilot and GPT-6.3 Astra. The extension uses Pi's configured authentication. No separate OpenAI API key is needed with Copilot.

To try a local checkout without changing Pi settings, run `pi -e /path/to/pi-video`. Pi supplies the runtime dependencies. If you use a tool allowlist, include `read_video`.

## Use it

Attach one recording, then ask questions in the same Pi session:

```text
/video "C:\Recordings\checkout bug.mp4"
When does the price first change? What does the presenter say just before it?
Look at the checkout code and explain why that happened.
```

Or attach and ask in one step:

```text
/video ./recordings/demo.webm -- What happens between 00:12 and 00:16?
```

- `/video` shows the active path and usage. `/video clear` detaches it.
- Attaching alone probes the file locally. The selection lasts until replaced, cleared, or the session runtime ends (including reload). Reattach after changing the file.
- Paths can contain spaces. Use a space on each side of `--` to separate an optional question.
- Use a local file with known duration and frame rate, such as MP4, MOV, MKV or WebM. URLs and playlists aren't supported.

For a recording under the working directory, you can skip the attachment and ask Pi directly:

```sh
pi -p "Use read_video on ./recordings/demo.mp4 and list the UI errors with timestamps."
```

The Pi tool takes `{ question, path? }`. For an attachment, use `path: "attached"` or omit it. Other paths must resolve inside Pi's working directory. Only an explicit `/video` command can select a file elsewhere.

## Data and cost

The extension runs a separate Astra request loop on **the active Pi provider**. It doesn't switch providers. Each question starts fresh; Pi passes a self-contained question and receives a text answer. Astra can request metadata and timestamped JPEG frames and WAV audio, potentially covering the entire recording. The original file is not uploaded. **Requested media is sent to your provider.** Only use trusted recordings you have permission to share.

The loop uses `store: false` and replays earlier reads inside that question. Repeated reads and replayed inputs can cost tokens. The tool reports nested usage to Pi. It does not save extracted media to disk or add it to the parent conversation. As with other Pi tools, prompts, tool arguments (including any explicit project path) and text answers can appear in session history.

One `read_video` call allows up to 10 Astra requests and 32 MiB of accumulated inline media. A single read can request up to 180 frames and 180 seconds of audio. If a limit is reached, ask about a shorter interval. Text results are truncated at 2,000 lines or 50 KiB. Timestamps are model estimates, not guaranteed frame-accurate measurements.

## Development

With Node.js 22.19+ and FFmpeg installed:

```sh
npm ci
npm run check
npm test
```

Tests generate synthetic clips and use a loopback Responses API to drive the real Pi CLI. They require neither a provider login nor a live model call.

## Verify the video request loop

Pi must not accept an answer until a provider request carries frames or audio. A question must not trigger more than ten provider requests.

Run the two checks from the repository root:

```sh
tla-ts verification/VideoAnswer.tla
npm run verify
```

The first command needs `tla-ts` 0.0.8 on your PATH. It checks the [TLA+ model](verification/VideoAnswer.tla) through all ten requests. The model separates the local media counters from the media in the provider's input. Metadata and decoder diagnostics do not count as media.

The second command only needs Node.js 22.19 or later. It runs the real `askVideo` with a synthetic provider and decoder. It checks the replayed calls, their IDs, the media payloads and the final result. At each step the provider can request metadata, get a diagnostic, receive frames, receive audio or receive both. The check covers every such sequence ending in text or an empty reply within five responses. It also checks 28 cases at the tenth request.

Both checks assume one native call per continuing response. They do not prove the decoder, cancellation behavior, byte limits or the accuracy of Astra's answers.
