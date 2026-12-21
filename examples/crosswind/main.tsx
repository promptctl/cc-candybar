import { createRoot } from "react-dom/client";
import { StationPanel } from "./panel.js";
import { station } from "./station.js";

const root = createRoot(document.getElementById("app")!);
root.render(<StationPanel app={station()}/>);
