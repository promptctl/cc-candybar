import type { Exposure } from "../../exposure-view.js";
import type { LiveStatus } from "./live.js";
import { wingBumper } from "./study.js";

type Picture = LiveStatus["scene"];
export type WindowName = "balcony" | "closeup";

const scale = 52;
const horizontal = (x: number) => 450 + scale * x;
const vertical = (y: number) => 488 - scale * y;

function gradient(id: string, light: string, middle: string, dark: string) {
  return `<linearGradient id="@${id}" x1="0" y1="0" x2=".7" y2="1">
    <stop stop-color="${light}"/><stop offset=".54" stop-color="${middle}"/>
    <stop offset="1" stop-color="${dark}"/></linearGradient>`;
}

// The ornamental leadwork is fixed to the proscenium. Both cameras use
// the same drawing coordinates, including the cut aperture on each wing.
const glasswork = `
<defs>
  ${gradient("gold", "#fff3b1", "#db9750", "#854526")}
  ${gradient("teal", "#bafbf0", "#188c91", "#064254")}
  ${gradient("blue", "#60bcd4", "#346a9a", "#1e294f")}
  ${gradient("violet", "#f3c5ef", "#9575bc", "#44336c")}
  ${gradient("ruby", "#ffce97", "#d05c50", "#712d4a")}
  ${gradient("opal", "#fffacf", "#8bf9dd", "#4392a5")}
  <radialGradient id="@sky"><stop stop-color="#253f55"/><stop offset="1" stop-color="#090e1c"/></radialGradient>
  <radialGradient id="@lamp"><stop stop-color="#fffac2"/><stop offset=".28" stop-color="#fcbb58" stop-opacity=".72"/><stop offset="1" stop-color="#fea43e" stop-opacity="0"/></radialGradient>
  <pattern id="@grain" width="31" height="27" patternUnits="userSpaceOnUse">
    <path d="M0 8 10 0H0ZM21 27l10-14v14Z" fill="white" opacity=".038"/>
    <path d="M5 26 16 11l1 12Z" fill="black" opacity=".05"/>
  </pattern>
  <path id="@spark" d="M0-12Q1-1 9 0 1 1 0 12-1 1-9 0-1-1 0-12Z" fill="#ffdf99"/>
  <g id="@bulb"><circle r="12" fill="url(#@lamp)"/><circle r="3" fill="#fff1ae"/></g>
  <g id="@wing" stroke="#0b1726" stroke-width="4" stroke-linejoin="round">
    <path d="M427 211 Q305 71 111 58 Q42 46 45 107 Q48 213 142 294
             Q99 379 200 419 Q232 436 243 474 Q316 428 356 390
             Q411 343 445 260Z" fill="url(#@gold)" stroke="#ab703e" stroke-width="6"/>
    <path d="M423 235 Q301 92 113 72 Q57 59 59 109 Q65 224 160 289
             Q116 373 208 406 Q235 421 247 451 Q382 373 423 261Z" fill="url(#@blue)"/>
    <path d="M423 242Q258 257 161 285Q130 348 174 381L290 388Q378 319 423 242Z" fill="url(#@teal)"/>
    <path d="M163 290Q214 309 314 271L236 362Z" fill="url(#@violet)"/>
    <path d="M158 303Q143 337 166 365L228 362Z" fill="url(#@ruby)"/>
    <path d="M164 367Q231 398 245 436L265 391 232 365Z" fill="url(#@gold)"/>
    <path d="M247 448L264 391 363 324Q309 413 247 448Z" fill="url(#@violet)"/>
    <path d="M296 285L236 362 265 391 340 302 382 277Z" fill="url(#@blue)"/>
    <path d="M274 344 335 292 291 362 265 387Z" fill="url(#@opal)"/>
    <path d="M158 290Q67 216 59 113Q49 57 118 73Q288 87 421 229L329 254 255 265Z" fill="url(#@teal)"/>
    <path d="M60 102 108 116 178 93Q57 46 60 102Z" fill="url(#@blue)"/>
    <path d="M60 102Q64 185 119 236L105 145 177 93 108 116Z" fill="url(#@violet)"/>
    <path d="M106 144 174 94 147 176 111 205Z" fill="url(#@opal)"/>
    <path d="M110 193Q115 260 183 282L148 173Z" fill="url(#@ruby)"/>
    <path d="M179 93 235 88 283 125 232 176 147 173Z" fill="url(#@blue)"/>
    <path d="M177 93 232 176 193 168Z" fill="url(#@gold)"/>
    <path d="M235 88Q362 144 419 225L280 126Z" fill="url(#@violet)"/>
    <path d="M280 126 412 220 290 199 231 177Z" fill="url(#@opal)"/>
    <path d="M419 225 290 199 312 246 390 256Z" fill="url(#@blue)"/>
    <path d="M290 199 319 260 228 268 182 282 147 173Z" fill="url(#@gold)"/>
    <path d="M182 282 228 268 290 199 305 235 273 263Z" fill="url(#@ruby)"/>
    <path d="M331 179 377 209 332 199 311 176Z" fill="url(#@gold)"/>
    <path d="M158 290Q237 311 422 238" fill="none" stroke="#f5ce8c" stroke-width="2"/>
    <path d="M53 103Q64 211 148 288M179 303Q143 355 215 389M281 418Q369 352 399 295"
      fill="none" stroke="#ffdc94" stroke-width="2"/>
    <g fill="#0e3041" stroke="#edc682" stroke-width="2">
      <circle cx="199" cy="339" r="20"/><circle cx="199" cy="339" r="13" fill="url(#@opal)"/>
      <circle cx="101" cy="104" r="11"/><circle cx="145" cy="262" r="6"/>
      <circle cx="286" cy="132" r="6"/><circle cx="308" cy="245" r="5"/>
    </g>
    <path fill="url(#@grain)" stroke="none" d="M424 218Q305 71 111 58Q42 46 45 107Q48 213 142 294Q99 379 200 419Q232 436 243 474Q410 360 424 218Z"/>
    <g stroke="none"><use href="#@spark" x="101" y="104"/><use href="#@spark" x="199" y="339"/></g>
  </g>
  <g id="@iris">
    <path d="M-106 0Q0-116 106 0Q0 116-106 0Z" fill="#0d1b30" stroke="#1e1b29" stroke-width="8"/>
    <path d="M-106 0Q0-116 106 0Q0 116-106 0Z" fill="none" stroke="#f6cd89" stroke-width="2.7"/>
    <g id="@awake">
      <path d="M-95 0Q0-100 95 0Q0 100-95 0Z" fill="url(#@opal)"/>
      <circle r="42" fill="#fff1b6"/>
      <circle r="17" fill="#091427"/>
      <circle cx="-6" cy="-6" r="5" fill="white"/>
    </g>
    <g transform="rotate(45)">
      <path id="@pane" fill-rule="evenodd" fill="url(#@teal)" stroke="#ffd696" stroke-width="2.2"/>
      <path d="M-33-33 33 33M33-33-33 33" stroke="#102538" stroke-width="1.5" clip-path="url(#@glass-clip)"/>
      <path id="@ray" stroke="#ffda76" stroke-linecap="round" stroke-width="3"/>
      <g id="@ties" fill="#f9fffd" stroke="#093a54"/>
      <circle id="@mark" r="4.3" stroke="#fffdf0" stroke-width="1.6" fill="#0d263b"/>
    </g>
  </g>
  <clipPath id="@glass-clip"><use href="#@pane" clip-rule="evenodd"/></clipPath>
</defs>`;

function bulbs(arch: boolean) {
  return Array.from({ length: 15 }, (_, i) => {
    const x = i * 22;
    const y = arch ? Math.round(0.00031 * x * x) : 0;
    return `<use href="#@bulb" x="${x}" y="${y}"/>`;
  }).join("");
}

const backdrop = `
<rect width="900" height="546" fill="url(#@sky)"/>
<path d="M20 510V80L76 24H824L880 80V510L855 534H45Z" stroke="#c89154" stroke-width="2" fill="none"/>
<path d="M28 488V84L80 32H820L872 84V488" fill="none" stroke="#86593e"/>
<g stroke="#b6864f" stroke-width="2" fill="none">
  <path d="M450 0V48M169 0V74M731 0V74M68 478H832M68 482H832"/>
  <path d="M450 193 Q405 56 323 68 M450 193 Q495 56 577 68" stroke="#eed499" stroke-width="4"/>
</g>
<g transform="translate(450 33)">${bulbs(true)}<g transform="scale(-1 1)">${bulbs(true)}</g></g>
<g transform="translate(323 68)"><use href="#@bulb"/><use href="#@spark"/></g>
<g transform="translate(577 68)"><use href="#@bulb"/><use href="#@spark"/></g>
<use href="#@wing"/><use href="#@wing" transform="translate(900 0) scale(-1 1)"/>
<use href="#@iris" x="222" y="194"/><use href="#@iris" transform="translate(678 194) scale(-1 1)"/>
<path d="M450 126Q533 199 450 417Q367 199 450 126Z" stroke="#121621" stroke-width="6" fill="url(#@gold)"/>
<path d="M450 155Q502 229 450 393Q398 229 450 155Z" stroke="#1a1720" stroke-width="4" fill="#103243"/>
<g fill="none" stroke="#ffdaa2" stroke-width="2" opacity=".76">
  <path d="M350 119H550M350 218H550M333 337H567M294 462H606"/>
  <path d="M350 124H550M350 223H550M333 342H567" stroke="#122536"/>
</g>
<g fill="#eab879" stroke="#0f202d" stroke-width="2">
  <rect x="447.4" y="90.2" width="5.2" height="57.2"/>
  <rect x="${horizontal(wingBumper.x - wingBumper.halfWidth)}" y="${vertical(wingBumper.y + wingBumper.halfHeight)}"
    width="${scale * 2 * wingBumper.halfWidth}" height="${scale * 2 * wingBumper.halfHeight}"/>
</g>
<g fill="url(#@gold)" stroke="#ffd492" stroke-width="1.4">
  <g id="@brass"><rect x="-23.4" y="-20.8" width="46.8" height="41.6" rx="7" stroke="#151823" stroke-width="4"/>
    <circle r="14" fill="#5d3926"/><use href="#@spark"/></g>
  <g id="@soft"><rect x="-52" y="-26" width="104" height="52" rx="8" fill="url(#@opal)" stroke="#0c1826" stroke-width="5"/>
    <path d="M-46 0-21-19 0 0-21 19ZM46 0 21-19 0 0 21 19Z" fill="#237d81" stroke="#145270"/>
    <circle r="14" fill="#0e4450"/><circle r="6" fill="#b3f6d5"/></g>
  <g id="@fixed"><rect x="-52" y="-26" width="104" height="52" rx="7" fill="url(#@ruby)" stroke="#211523" stroke-width="5"/>
    <path d="M-44-18H44V18H-44Z M-40 0-24-14-9 0-24 14ZM40 0 24-14 9 0 24 14Z" fill="none"/>
    <path d="M-30 0h12M18 0h12M24-6V6" stroke="white" stroke-width="3"/></g>
  <circle id="@print" r="5" fill="#fff8ce"/>
</g>
<rect x="294" y="436" width="312" height="52" stroke="#f8d493" stroke-width="2" fill="#0d1c2c" stroke-dasharray="6 4"/>
<g id="@moving-wing">
  <rect x="-153.4" y="-26" width="306.8" height="52" rx="5" fill="url(#@violet)" stroke="#140f23" stroke-width="4"/>
  <path d="M-144 0H144M-118-14H118V14H-118Z" fill="none" stroke="#f5c593"/>
  <rect x="-96" y="-18" width="192" height="36" rx="3" fill="#241e38"/>
  <text id="@sign" x="0" y="8" font-family="Georgia,serif" font-size="21" fill="#ffe2a3" text-anchor="middle" letter-spacing="4">CINEMA</text>
</g>
<g stroke="#e0b07b" stroke-width="2" fill="#502a3e">
  <g id="@left"><path d="M-26-35H26V35H-26Z"/><path d="m-12-11 12 11-12 11M1-11 13 0 1 11" fill="none"/></g>
  <g id="@right"><path d="M-26-35H26V35H-26Z"/><path d="m12-11-12 11 12 11M-1-11-13 0-1 11" fill="none"/></g>
</g>
<g transform="translate(450 515)">${bulbs(false)}<g transform="scale(-1 1)">${bulbs(false)}</g></g>
<g fill="#ffcf7c">
  <use href="#@spark" x="76" y="329"/><use href="#@spark" x="824" y="329"/>
  <use href="#@spark" x="124" y="420"/><use href="#@spark" x="776" y="420"/>
  <use href="#@spark" x="40" y="452"/><use href="#@spark" x="860" y="452"/>
</g>`;

const meter = `
<g stroke="#f8e5b4" stroke-width="1.2">
  <circle id="@meter" cx="146" cy="194" r="7"/>
  <rect x="291" y="187" width="14" height="14" fill="#7c7c7c"/>
</g>`;

// The close-up gain is applied in linear light. The meter disk and the
// gray reference square pass through the same adjustment as the pane.
function artwork(name: WindowName) {
  const detail = name === "closeup";
  const view = detail ? "72 94 300 200" : "0 0 900 546";
  const description = detail
    ? "Close-up of the cut glass, side lamp, inspection points and gray reference"
    : "A stained-glass moth on a cinema marquee with four moving tiles and two shutters";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${view}" role="img"
    aria-label="${description}" preserveAspectRatio="xMidYMid ${detail ? "slice" : "meet"}">
    ${glasswork}
    <defs><filter id="@exposure" color-interpolation-filters="linearRGB">
      <feComponentTransfer>
        <feFuncR type="linear" slope="1"/><feFuncG type="linear" slope="1"/><feFuncB type="linear" slope="1"/>
      </feComponentTransfer>
    </filter></defs>
    <g id="@image">${backdrop}${detail ? meter : ""}</g>
  </svg>`.replaceAll("@", name + "-");
}

const plateX = (x: number) => (x - 2) * 16;
const plateY = (y: number) => (2 - y) * 16;
const platePoint = ({ x, y }: { x: number; y: number }) =>
  `${plateX(x)} ${plateY(y)}`;

export function marquee(screen: HTMLElement, name: WindowName) {
  screen.innerHTML = artwork(name);
  const svg = screen.querySelector("svg")!;
  const part = (key: string) =>
    svg.querySelector<SVGElement>(`#${name}-${key}`)!;
  const slopes = svg.querySelectorAll("feComponentTransfer > *");
  let pane: Picture["glass"] | undefined;

  function glaze(glass: Picture["glass"]) {
    const path = glass.contours.map(
      (loop) => `M${loop.map(platePoint).join("L")}Z`,
    );
    part("pane").setAttribute("d", path.join(""));
    part("pane").setAttribute("opacity", String(0.48 + glass.transmitted / 8));
    part("ray").setAttribute(
      "d",
      `M${platePoint(glass.start)}L${platePoint(glass.exit)}`,
    );
    part("mark").setAttribute(
      "transform",
      `translate(${platePoint(glass.mark)})`,
    );
    part("ties").innerHTML = glass.ties
      .map(
        (point) =>
          `<circle cx="${plateX(point.x)}" cy="${plateY(point.y)}" r="2"/>`,
      )
      .join("");
    pane = glass;
  }

  function place(
    id: string,
    { x, y, angle = 0 }: { x: number; y: number; angle?: number },
  ) {
    part(id).setAttribute(
      "transform",
      `translate(${horizontal(x)} ${vertical(y)}) rotate(${(-angle * 180) / Math.PI})`,
    );
  }

  return (picture: Picture, exposure: Exposure) => {
    if (pane !== picture.glass) glaze(picture.glass);
    const lit = !!picture.wingPrint;
    part("awake").setAttribute("opacity", lit ? "1" : "0");
    if (name === "balcony") {
      const { fixed, soft, brass, wing } = picture.tiles;
      place("fixed", fixed);
      place("soft", soft);
      place("brass", brass);
      place("moving-wing", wing);
      place("print", picture.print.at);
      place("left", { x: picture.shutters.left ? -4.2 : -3, y: 0.5 });
      place("right", { x: picture.shutters.right ? 4.2 : 3, y: 0.5 });
      part("sign").textContent = lit ? "GLASSWING" : "CINEMA";
    } else {
      part("meter").setAttribute(
        "fill",
        exposure.measured > 0.2 ? "#e7e7e7" : "#7c7c7c",
      );
      if (exposure.stops === 0) part("image").removeAttribute("filter");
      else {
        slopes.forEach((channel) =>
          channel.setAttribute("slope", String(2 ** exposure.stops)),
        );
        part("image").setAttribute("filter", `url(#${name}-exposure)`);
      }
    }
    svg.dataset.tick = String(picture.tick);
    svg.dataset.revision = String(picture.revision);
  };
}
