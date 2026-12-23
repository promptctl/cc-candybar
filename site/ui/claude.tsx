import { Target } from "./inspect";
import { useLayoutEffect, useRef, useState } from "react";
import type { Guide } from "../guide-api";
import type { Observation, Packet } from "../activity";
import { diagnosticMessage } from "../../src/utils/describe-value";
import { connectorRoutes, type ConnectorMode } from "../terminal-wire";
import { ClaudeTerminal } from "./claude-terminal";

function describe(event: Observation): string {
  switch (event.kind) {
    case "prompt":
      return "New prompt";
    case "interrupt":
      return "Interrupted";
    case "result":
      return event.ids.length === 1 ? "Tool returned" : event.ids.length + " tools returned";
    case "response":
      return event.calls.map((call) => call.name).join(" · ") || "Assistant response";
  }
}

interface Props {
  guide: Guide;
  local: ConnectorMode | null;
  restart: () => boolean;
  columns: number;
}

export function Claude({ guide, local, restart, columns }: Props) {
  if (local === "terminal") return <ClaudeTerminal {...{ guide, restart, columns }} />;
  if (local === "1") return <ClaudeActivity {...{ guide, restart }} />;
  return (
    <Target area="claude" className="agent">
      <h3>Run Claude Code with Candybar</h3>
      <p>Download the launcher. Run it from the project you want to use and it opens a fresh Claude Code session in your browser.</p>
      <pre>node ~/Downloads/candybar-connect.cjs</pre>
      <p>Requires Claude Code on PATH and Node.js 20.19+ on macOS or glibc Linux (x64 or arm64).</p>
      <a className="agent-action" download href="./candybar-connect.cjs">
        ↓ Download launcher
      </a>
    </Target>
  );
}

function ClaudeActivity({ guide, restart }: Pick<Props, "guide" | "restart">) {
  const socket = useRef<WebSocket | null>(null);
  const [state, setState] = useState({ connected: false, label: "Ready to connect" });
  const [events, setEvents] = useState<Observation[]>([]);
  const [skipped, setSkipped] = useState(0);
  function disconnect(reason: string) {
    const old = socket.current;
    socket.current = null;
    old?.close();
    setState({ connected: false, label: reason });
  }
  useLayoutEffect(
    () => () => {
      socket.current?.close();
      socket.current = null;
    },
    [],
  );

  function connect() {
    try {
      const peer = new WebSocket("ws://" + location.host + connectorRoutes["1"]);
      socket.current = peer;
      setState({ connected: true, label: "Connecting…" });
      peer.onmessage = ({ data }) => {
        if (socket.current !== peer) return;
        try {
          // The connector serves the UI and the producer from the same build.
          const packet: Packet = JSON.parse(data);
          if (packet.type === "error") return disconnect(packet.message);
          if (packet.reset && !restart()) return disconnect("Could not reset the local session.");
          guide.record(packet.events);
          setSkipped((n) => (packet.reset ? 0 : n) + packet.skipped);
          setEvents((old) => [...(packet.reset ? [] : old), ...packet.events].slice(-4));
          setState({ connected: true, label: "Following Claude Code" });
        } catch (error) {
          disconnect("Could not read activity. " + diagnosticMessage(error));
        }
      };
      peer.onclose = () => {
        if (socket.current === peer) disconnect("Connection closed. Check the connector terminal.");
      };
    } catch (error) {
      disconnect(diagnosticMessage(error));
    }
  }
  return (
    <Target area="claude" className="agent">
      <div className="agent-heading">
        <strong role="status">{state.label}</strong>
        {state.connected ? (
          <button onClick={() => disconnect("Disconnected · last reading")}>Disconnect</button>
        ) : (
          <button className="agent-action" onClick={connect}>
            Connect
          </button>
        )}
      </div>
      {events.length > 0 ? (
        <ol>
          {events.map((event, i) => (
            <li key={i}>
              <time>{new Date(event.at).toLocaleTimeString()}</time>
              {describe(event)}
            </li>
          ))}
        </ol>
      ) : (
        <p>Tool names and completions from the selected transcript will appear here.</p>
      )}
      {skipped > 0 && <p role="alert">Skipped {skipped} unreadable transcript lines.</p>}
    </Target>
  );
}
