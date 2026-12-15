import { basename } from "node:path";
import { truncateHead, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type Static, Type } from "typebox";
import { askVideo, astraRequest } from "./astra.ts";
import { openVideo, type Video } from "./media.ts";

const parameters = Type.Object({
  question: Type.String({ minLength: 1, description: "Self-contained question, including any relevant time range." }),
  path: Type.Optional(Type.String({ minLength: 1, description: "Use the literal string \"attached\" for the active attachment, otherwise a local video path in the working directory." })),
});
export type ReadVideoInput = Static<typeof parameters>;

const help = "/video <local path> [-- question] · /video clear";

export default function videoExtension(pi: ExtensionAPI) {
  let attachment: Video | undefined;
  let sequence = 0;

  pi.registerCommand("video", {
    description: "Attach a local recording for read_video. " + help,
    async handler(args, ctx) {
      const input = args.trim();
      if (!input) {
        ctx.ui.notify(attachment ? `Attached: ${attachment.path}\n${help}` : help, "info");
        return;
      }
      if (!ctx.isIdle()) {
        ctx.ui.notify("Wait for Pi to finish before changing the video attachment.", "warning");
        return;
      }
      attachment = undefined;
      ctx.ui.setStatus("pi-video", undefined);
      if (input === "clear") {
        ctx.ui.notify("Video detached.", "info");
        return;
      }
      const [path, ...rest] = input.split(/\s+--\s+/);
      try {
        const video = await openVideo(path!, ctx.cwd, "command");
        const { width, height, duration_seconds, has_audio } = video.metadata;
        attachment = video;
        sequence++;
        ctx.ui.setStatus("pi-video", `Video: ${basename(video.path)}`);
        ctx.ui.notify(`Attached ${width}×${height} · ${duration_seconds.toFixed(2)}s · ${has_audio ? "audio" : "silent"}. Reads send requested media to Astra.`, "info");
        if (rest.length) {
          // sendUserMessage returns before async prompt preflight. A triggered
          // custom message starts the run synchronously so print mode can wait.
          pi.sendMessage({ customType: "pi-video", content: rest.join(" -- "), display: true }, { triggerTurn: true });
          if (!ctx.hasUI) await ctx.waitForIdle();
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Could not attach video.";
        if (!ctx.hasUI) throw new Error(message);
        ctx.ui.notify(message, "error");
      }
    },
  });

  // Keep the actual path local. A new number distinguishes successive attachments
  // even when the new recording has exactly the same dimensions and duration.
  pi.on("before_agent_start", event => {
    const sections = event.systemPromptOptions.sections;
    if (attachment) {
      sections.pi_video = `Local video attachment #${sequence} is active. For questions about this recording, call read_video with path="attached" and a self-contained question. Never guess a filename. Do not rely on observations from earlier attachments.`;
    } else {
      delete sections.pi_video;
    }
  });

  pi.on("session_shutdown", (_event, ctx) => {
    attachment = undefined;
    ctx.ui.setStatus("pi-video", undefined);
  });

  pi.registerTool({
    name: "read_video",
    label: "Read video",
    description: "Ask GPT-6.3 Astra about a local recording. Sends requested frames and audio to the current provider. Only for user-requested video analysis. Returns text, limited to 2,000 lines or 50 KiB.",
    promptSnippet: "Inspect the attached video or a local project recording, including audio and timestamps.",
    parameters,
    executionMode: "sequential",
    annotations: { readOnlyHint: true, openWorldHint: true, destructiveHint: false },
    async execute(_id, { path, question }, signal, update, ctx) {
      if (!question.trim()) throw new Error("Give read_video a specific question.");
      const video = !path || path === "attached" ? attachment : await openVideo(path, ctx.cwd, "tool", signal);
      if (!video) throw new Error("No video attached. Supply a project path or ask the user to run /video <path>.");
      const result = await askVideo(video, question, astraRequest(ctx, signal), text => {
        update?.({ content: [{ type: "text", text }], details: undefined });
      }, signal);
      const output = truncateHead(result.text);
      const text = output.content + (output.truncated ? "\n[Video analysis truncated. Ask about a shorter interval.]" : "");
      return {
        content: [{ type: "text", text }],
        details: result.details,
        usage: result.usage,
        isError: result.isError,
      };
    },
  });
}
