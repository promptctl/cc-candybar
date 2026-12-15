import type { Display, Guide, Playback } from "../guide-api";

export interface Screen {
  time: Playback;
  display: Display;
  width: number;
}

// [LAW:no-ambient-temporal-coupling] The daemon can be awaiting Git while a
// visitor changes recipes. Publish a clock reading with its own frame, coalesce
// redraws, and never replace a new session with an old session's answer.
export class Player {
  private width = 100;
  private generation = 0;
  private time!: Playback;
  private lastSource = "";
  private dirty = false;
  private drawing = false;
  private clicking = false;

  constructor(
    private guide: Guide,
    private show: (screen: Screen) => void,
    private tell: (message: string) => void,
  ) {}

  listen() {
    return this.guide.scenario.subscribe((time) => {
      this.time = time;
      this.refresh();
    });
  }

  resize(width: number) {
    this.width = width;
    this.refresh();
  }

  apply(text: string) {
    const notices = this.guide.apply(text);
    this.generation++;
    this.refresh();
    return notices;
  }

  follow(url: string, description: string) {
    if (!url.startsWith("cc-candybar://")) {
      if (/^https?:/i.test(url)) window.open(url, "_blank", "noopener");
      else this.tell(`This demo cannot open ${url}`);
      return;
    }
    // Clipboard writes need the original click gesture. Start it now, even
    // when a previous non-interactive draw is still pending.
    if (this.clicking) return;
    this.clicking = true;
    this.generation++;
    void this.draw(url, description).finally(() => {
      this.clicking = false;
      this.refresh();
    });
  }

  private refresh() {
    this.dirty = true;
    if (this.drawing || this.clicking) return;
    this.drawing = true;
    queueMicrotask(async () => {
      try {
        while (this.dirty && !this.clicking) {
          this.dirty = false;
          await this.draw();
        }
      } finally {
        this.drawing = false;
      }
    });
  }

  private async draw(url?: string, description?: string) {
    const { width, time, generation } = this;
    const size = { width, rows: 40 };
    try {
      const display = await (url ? this.guide.click(url, size) : this.guide.render(size));
      if (generation !== this.generation) return;
      this.show({ display, width, time });
      if (display.refused) this.tell(display.refused);
      else if (description && display.source !== this.lastSource)
        this.tell("The preview file changed. Get config saves the current file.");
      this.lastSource = display.source;
    } catch (e) {
      this.tell(`Bar update failed. ${String(e)}`);
    }
  }
}
