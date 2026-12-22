import { createRoot } from "react-dom/client";
import { threeDevice } from "@promptctl/motion/three";
import { StationPanel } from "./panel.js";
import { station } from "./station.js";

const host = document.getElementById("app")!;
createRoot(host).render(<StationPanel app={station()} output={threeDevice()} home={host.dataset.home}/>);
