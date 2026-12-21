import { createRoot } from "react-dom/client";
import { StationPanel } from "./panel.js";
import { station } from "./station.js";

const host = document.getElementById("app")!;
createRoot(host).render(<StationPanel app={station()} home={host.dataset.home}/>);
