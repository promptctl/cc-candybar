import { testChanges } from "./test-end";
import {
  paneColumns,
  clientColumns,
  windowColumns,
} from "./tmux-layout-formats";
import type { TmuxRequest, TmuxReply } from "./tmux-command-peer";

// Replies at the tmux command boundary. The test supplies the membership,
// hook inventory, flags, and snapshots independently of the observer.
// No shell or tmux program received here is evaluated.
export class ObserverCommands {
  readonly changes = testChanges();
  generation = 71;
  readonly inputs: string[] = [];
  readonly calls: string[][] = [];
  token = "";
  tables =
    "S g\npane-exited\nafter-set-hook\nafter-refresh-client\nS gw\nS $0\nafter-set-hook[7] user\nS @0\nS %0\npane-exited[18] user\n";
  rows =
    "B 71\nP %0 $0 1 1 0 1 1 200 /dev/pts/0\nC $0 0\nL %0|$0|@0|0|0|80|24|0|1|1|\nW @0|b25d,80x24,0,0,0\nK /dev/pts/0|200|$0|@0|0|0|0|bottom|off\nE 71\n";
  dirty = true;
  renew = false;
  live = false;
  named = true;
  installed = 0;
  released = 0;
  waiter?: { pid: number; release: () => void };
  afterSnapshot?: () => Promise<void>;
  afterInstall?: () => Promise<void>;

  constructor(readonly socket: string) {}
  change(rows: string, renew = false) {
    this.rows = rows;
    this.dirty = true;
    this.renew ||= renew;
    this.waiter?.release();
  }
  async answer(
    { args, input, pid }: TmuxRequest,
    signal: AbortSignal,
  ): Promise<TmuxReply> {
    this.calls.push(args);
    const prefix =
      args[0] === "-N" ? ["-N", "-S", this.socket] : ["-S", this.socket, "-N"];
    expect(args.slice(0, 3)).toEqual(prefix);
    const words = args.slice(3);
    switch (words[0]) {
      case "display-message":
        if (words[2] === "#{pid}") return { stdout: this.generation + "\n" };
        expect(words[2]).toBe(`#{pid} #{@ccb_observer_${this.token}_live}`);
        return { stdout: this.generation + " " + Number(this.live) + "\n" };
      case "show-hooks":
        expect(words).toEqual([
          "show-hooks",
          "-g",
          "after-set-hook[ccb_observer_probe]",
        ]);
        return this.named
          ? {}
          : { code: 1, stderr: "invalid option: " + words[2] };
      case "list-panes":
        expect(words).toEqual([
          "list-panes",
          "-a",
          "-F",
          "#{session_id} #{window_id} #{pane_id}",
        ]);
        return { stdout: "$0 @0 %0\n" };
      case "if-shell": {
        const name = "@ccb_observer_" + this.token;
        expect(words).toEqual([
          "if-shell",
          "-F",
          `#{&&:#{&&:#{==:#{pid},71},#{${name}_live}},#{!:#{||:#{${name}_dirty},#{${name}_hooks}}}}`,
          `set-option -s ${name}_waiting 1 ; wait-for ccb_observer_${this.token}`,
        ]);
        if (this.dirty || this.renew || this.generation !== 71) return {};
        await new Promise<void>((resolve) => {
          this.waiter = { pid, release: resolve };
          this.changes.notify();
          if (signal.aborted) resolve();
          else
            signal.addEventListener("abort", () => resolve(), { once: true });
        });
        this.waiter = undefined;
        return {};
      }
      case "source-file":
        expect(words).toEqual(["source-file", "-"]);
        return this.source(input);
      default:
        throw Error("unexpected command: " + words.join(" "));
    }
  }
  private async source(input: string): Promise<TmuxReply> {
    this.inputs.push(input);
    expect(input).toContain("} { display-message -p OBSERVER_RETIRED }");
    expect(input.split("\n")[0]).toContain("#{==:#{pid},71}");
    if (this.generation !== 71) return { stdout: "OBSERVER_RETIRED\n" };
    if (input.includes("'B #{pid}'")) {
      expect(input.split("\n").slice(1, -2)).toEqual([
        `'set-option' '-su' '@ccb_observer_${this.token}_dirty'`,
        "'display-message' '-p' 'B #{pid}'",
        "'list-panes' '-a' '-F' 'P #{pane_id} #{session_id} #{session_attached} #{window_active} #{window_zoomed_flag} #{pane_active} #{?mouse,1,0} #{?pane_pid,#{pane_pid},-} #{?pane_tty,#{pane_tty},-}'",
        "'list-clients' '-F' 'C #{session_id} #{client_control_mode}'",
        `'list-panes' '-a' '-F' 'L ${paneColumns}'`,
        `'list-windows' '-a' '-F' 'W ${windowColumns}'`,
        `'list-clients' '-F' 'K ${clientColumns}'`,
        "'display-message' '-p' 'E #{pid}'",
      ]);
      const snapshot = this.rows;
      this.dirty = false;
      const hold = this.afterSnapshot;
      this.afterSnapshot = undefined;
      await hold?.();
      return { stdout: snapshot };
    }
    if (input.includes("'D#{"))
      return {
        stdout: `D${this.dirty ? "1" : ""} H${this.renew ? "1" : ""}\n`,
      };
    if (input.includes("'show-hooks'")) return { stdout: this.tables };
    if (input.includes("'set-option' '-so'")) {
      const match = /'@ccb_observer_([0-9a-f]{32})_live' '1'/.exec(input);
      if (!match) throw Error("missing registration identity: " + input);
      this.token = match[1]!;
      this.live = true;
      return {};
    }
    if (input.includes("'set-option' '-qo'")) {
      this.installed++;
      this.changes.notify();
      const hold = this.afterInstall;
      this.afterInstall = undefined;
      await hold?.();
      return {};
    }
    if (input.includes("'wait-for' '-U'")) {
      expect(input).toContain(
        `'set-option' '-su' '@ccb_observer_${this.token}_live'`,
      );
      this.released++;
      this.changes.notify();
      return {};
    }
    if (input.includes(`'@ccb_observer_${this.token}_live' '0'`)) {
      this.live = false;
      return {};
    }
    if (
      input.includes(`'set-option' '-su' '@ccb_observer_${this.token}_hooks'`)
    ) {
      this.renew = false;
      return {};
    }
    throw Error("unexpected observer program: " + input);
  }
}
