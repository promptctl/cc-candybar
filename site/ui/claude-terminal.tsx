import { useContext, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { diagnosticMessage } from "../../src/utils/describe-value";
import type { Packet } from "../activity";
import type { Guide } from "../guide-api";
import { connectorRoutes, type TerminalPacket, type TerminalRequest } from "../terminal-wire";
import type { mountXterm } from "./console";
import { TerminalAppearance } from "./terminal";

interface Props {
  guide: Guide;
  restart: () => boolean;
  columns: number;
}

export function ClaudeTerminal({ guide, restart, columns }: Props) {
  const { font, light, fitBar } = useContext(TerminalAppearance)!;
  const host = useRef<HTMLDivElement>(null);
  const fitCurrent = useRef<(() => void) | null>(null);
  const [status, setStatus] = useState("Opening Claude Code…");
  const [activityError, setActivityError] = useState("");
  const [skipped, setSkipped] = useState(0);

  // [LAW:no-ambient-temporal-coupling] Applying a layout or receiving a
  // Candybar frame never reconnects the terminal with a new conversation.
  const record = useEffectEvent((packet: Extract<Packet, { type: "events" }>) => {
    if (packet.reset && !restart()) throw new Error("Could not reset the Candybar activity feed.");
    setActivityError("");
    guide.record(packet.events);
    setSkipped((count) => (packet.reset ? 0 : count) + packet.skipped);
  });
  const resize = useEffectEvent(({ terminal, fit, fontSize, setLight }: ReturnType<typeof mountXterm>) => {
    const sizeInPixels = fontSize();
    if (terminal.options.fontSize !== sizeInPixels) terminal.options.fontSize = sizeInPixels;
    const size = fit.proposeDimensions();
    if (size) terminal.resize(columns || size.cols, size.rows);
    setLight(light);
    fitBar(terminal.cols);
  });

  useLayoutEffect(() => {
    let disposed = false;
    let close: (() => void) | undefined;
    void import("./console").then(({ mountXterm }) => {
      if (disposed) return;
      const console = mountXterm(host.current!);
      const { terminal } = console;
      terminal.options.disableStdin = true;
      const peer = new WebSocket("ws://" + location.host + connectorRoutes.terminal);
      const fit = () => resize(console);
      const observer = new ResizeObserver(fit);
      fitCurrent.current = fit;
      fit();
      observer.observe(host.current!);

      function send(packet: TerminalRequest) {
        if (peer.readyState === WebSocket.OPEN) peer.send(JSON.stringify(packet));
      }
      const input = terminal.onData(text => send({ type: "input", text }));
      const dimensions = terminal.onResize(size => send({ type: "resize", ...size }));
      peer.onopen = () => send({ type: "resize", cols: terminal.cols, rows: terminal.rows });
      let ended = false;
      function finish(message: string) {
        ended = true;
        terminal.options.disableStdin = true;
        setStatus(message);
      }
      peer.onmessage = ({ data }) => {
        if (disposed) return;
        try {
          // Both ends of the socket come from the downloaded build.
          const packet: TerminalPacket = JSON.parse(data);
          switch (packet.type) {
            case "ready":
              terminal.options.disableStdin = false;
              terminal.focus();
              setStatus("Claude Code ready");
              break;
            case "output": terminal.write(packet.text); break;
            case "exit":
              finish(packet.signal ? "Claude Code stopped." : `Claude Code exited (${packet.code}).`);
              break;
            case "terminal-error": finish(packet.message); break;
            case "error": setActivityError(packet.message); break;
            case "events":
              try {
                record(packet);
              } catch (error) {
                setActivityError(diagnosticMessage(error));
              }
          }
        } catch (error) {
          finish("Could not read the Claude terminal. " + diagnosticMessage(error));
          peer.close();
        }
      };
      peer.onerror = () => finish("Could not connect to Claude Code. Check the launcher terminal.");
      peer.onclose = () => {
        if (!disposed && !ended) finish("Claude Code disconnected. Check the launcher terminal.");
      };
      close = () => {
        fitCurrent.current = null;
        observer.disconnect();
        input.dispose();
        dimensions.dispose();
        peer.onerror = null;
        peer.close();
        terminal.dispose();
      };
    }).catch((error) => {
      if (!disposed) setStatus("Could not open the browser terminal. " + diagnosticMessage(error));
    });
    return () => {
      disposed = true;
      close?.();
    };
  }, []);
  useLayoutEffect(() => fitCurrent.current?.(), [columns, font, light]);

  return (
    <section className="claude-workspace" aria-label="Claude Code terminal">
      <p role="status">{status}</p>
      <div className="claude-console" ref={host} />
      {activityError && <p role="alert">{activityError}</p>}
      {skipped > 0 && <p role="alert">Skipped {skipped} unreadable transcript lines.</p>}
    </section>
  );
}
