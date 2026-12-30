import type { ClaudeHookData } from "../src/utils/claude";
import { qwenContext, type LiveSource, type Observation, type QwenModel } from "./activity";
import { appendTranscript, observedProject } from "./world";

// [LAW:one-source-of-truth] Bind a live feed to its own workspace and status
// hook. The replay's Git repository, quota and synthetic costs never apply.
export class LiveSession {
  // [LAW:no-ambient-temporal-coupling] A signed run carries its session.
  // A successor never inherits callbacks from the previous project.
  private actions?: ReadonlyMap<string, () => void>;

  bindActions(actions: ReadonlyMap<string, () => void>) {
    this.actions = actions;
    return () => {
      if (this.actions === actions) this.actions = undefined;
    };
  }
  action(session: string, name: string) {
    return session === this.id ? this.actions?.get(name) : undefined;
  }

  readonly id = crypto.randomUUID();
  readonly project = observedProject(this.id);
  private model: string;
  private context?: ClaudeHookData["context_window"];

  constructor(readonly source: LiveSource) {
    this.model = source === "qwen" ? "Qwen" : "Claude Code";
    if (source === "qwen")
      this.context = {
        context_window_size: qwenContext,
        current_usage: {
          input_tokens: 0,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
        used_percentage: 0,
        remaining_percentage: 100,
      };
  }

  setQwenModel(model: QwenModel) {
    this.model = model.name;
  }

  hook(): ClaudeHookData {
    const cwd = this.source === "qwen" ? "/afterglow" : "/local-session";
    return {
      hook_event_name: "Status",
      session_id: this.id,
      transcript_path: this.project.path,
      cwd,
      workspace: { current_dir: cwd, project_dir: cwd },
      model: { id: this.model, display_name: this.model },
      context_window: this.context,
    };
  }

  append(events: readonly Observation[]) {
    const { cwd } = this.hook();
    const records = events.map((event) => {
      const base = {
        timestamp: new Date(event.at).toISOString(),
        sessionId: this.id,
        cwd,
      };
      if (event.kind === "response") {
        if (this.source === "claude" && event.model) this.model = event.model;
        if (this.source === "qwen" && event.usage && !event.auxiliary) {
          // [LAW:one-source-of-truth] The context meter reports the model's
          // current context usage. Short internal classifiers omit workspace
          // context and do not overwrite the context reading.
          const percent = (100 * event.usage.input_tokens) / qwenContext;
          this.context = {
            context_window_size: qwenContext,
            used_percentage: percent,
            remaining_percentage: 100 - percent,
            current_usage: event.usage,
          };
        }
        return {
          ...base,
          type: "assistant",
          requestId: event.request,
          message: {
            role: "assistant",
            // [LAW:one-source-of-truth] Qwen belongs to the workspace.
            // The connector only reports models named on individual messages.
            model: this.source === "qwen" ? this.model : event.model,
            id: event.message,
            usage: event.usage,
            stop_reason: event.stop,
            content: event.calls.map(({ id, name }) => ({
              type: "tool_use",
              id,
              name,
              input: {},
            })),
          },
        };
      }
      const content =
        event.kind === "result"
          ? event.ids.map((tool_use_id) => ({
              type: "tool_result",
              tool_use_id,
              is_error: event.failed,
              content: "",
            }))
          : event.kind === "interrupt"
            ? "[Request interrupted by user]"
            : "Prompt";
      return { ...base, type: "user", message: { role: "user", content } };
    });
    appendTranscript(this.project.path, records);
  }
}
