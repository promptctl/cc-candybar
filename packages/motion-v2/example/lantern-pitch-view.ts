import {
  closedPolyline,
  pitchSites,
  polyline,
  type Quantity,
} from "@promptctl/candymotion";

const frame = Symbol("printing rail");
const metres = (value: number): Quantity<"m"> => ({ unit: "m", value });
const tracks = {
  open: [
    [0, 0],
    [2, 0],
    [2, 1],
  ],
  closed: [
    [2, 0],
    [4, 0],
    [4, 3],
    [0, 3],
    [0, 0],
  ],
} as const;
const format = new Intl.NumberFormat("en", { maximumFractionDigits: 6 });

function fixture(closed: boolean) {
  const contour = closed ? tracks.closed : tracks.open;
  const knots = contour.map(([x, y]) => ({
    id: Symbol(),
    at: { frame, x, y } as const,
  }));
  const path = closed ? closedPolyline(frame, knots) : polyline(frame, knots);
  const origin = metres(closed ? 0 : 0.25);
  const registration = path.sample(origin);
  return { path, origin, registration, contour, closed };
}

type Track = ReturnType<typeof fixture>;
function placements(track: Track, pitch: number, includeEnd: boolean) {
  return Array.from(
    pitchSites(track.path, {
      origin: track.origin,
      pitch: metres(pitch),
      end: !track.closed && includeEnd ? "include" : "exclude",
    }),
  );
}

type Placements = ReturnType<typeof placements>;
function draw(
  canvas: HTMLCanvasElement,
  track: Track,
  sites: Placements,
  sensors: boolean,
) {
  const { width, height } = canvas.getBoundingClientRect();
  const density = canvas.ownerDocument.defaultView?.devicePixelRatio ?? 1;
  const px = Math.round(width * density);
  const py = Math.round(height * density);
  if (canvas.width !== px || canvas.height !== py) {
    canvas.width = px;
    canvas.height = py;
  }
  const ink = canvas.getContext("2d")!;
  ink.setTransform(density, 0, 0, density, 0, 0);
  ink.clearRect(0, 0, width, height);

  const scale = track.closed
    ? Math.min((width - 48) / 4.4, (height - 42) / 3.35)
    : Math.min((width - 48) / 2.65, (height - 52) / 1.45);
  const x = (u: number) => width * 0.5 + (u - (track.closed ? 2 : 1)) * scale;
  const y = (v: number) =>
    height * 0.5 - (v - (track.closed ? 1.5 : 0.5)) * scale;

  ink.strokeStyle = "#75e5ca";
  ink.lineWidth = 2.5;
  ink.lineJoin = "round";
  ink.beginPath();
  const [first, ...rest] = track.contour;
  ink.moveTo(x(first[0]), y(first[1]));
  for (const [u, v] of rest) ink.lineTo(x(u), y(v));
  if (track.closed) ink.closePath();
  ink.stroke();

  ink.textAlign = "center";
  ink.textBaseline = "middle";
  ink.font = "12px ui-monospace, monospace";
  for (const { sample, distance } of sites) {
    const px = x(sample.at.x);
    const py = y(sample.at.y);
    const [dx, dy] = sample.tangent;
    ink.fillStyle = sensors ? "#aebfff" : "#ffc375";
    ink.save();
    ink.translate(px, py);
    ink.rotate(-Math.atan2(dy, dx));
    if (sensors) {
      ink.beginPath();
      ink.arc(0, 0, 5, 0, 2 * Math.PI);
      ink.fill();
    } else ink.fillRect(-4.5, -7, 9, 14);
    ink.restore();
    ink.fillStyle = "#eaf2ed";
    ink.fillText(format.format(distance.value), px - 16 * dy, py - 16 * dx);
  }

  // This named registration sample is chosen once by the author. The
  // spacing operation reports stations and cannot allocate mark identity.
  const { at } = track.registration;
  ink.strokeStyle = "#fff9ea";
  ink.lineWidth = 1.5;
  ink.beginPath();
  ink.arc(x(at.x), y(at.y), 10, 0, 2 * Math.PI);
  ink.stroke();
}

function mount(doc: Document) {
  const canvas = doc.querySelector("canvas")!;
  const loading = doc.querySelector<HTMLElement>("#loading")!;
  const rail = doc.querySelector<HTMLSelectElement>("#rail")!;
  const pitch = doc.querySelector<HTMLSelectElement>("#pitch")!;
  const role = doc.querySelector<HTMLSelectElement>("#role")!;
  const endpoint = doc.querySelector<HTMLInputElement>("#include-end")!;
  const length = doc.querySelector<HTMLElement>("#length")!;
  const number = doc.querySelector<HTMLElement>("#count")!;
  const distances = doc.querySelector<HTMLElement>("#stations")!;
  const origin = doc.querySelector<HTMLElement>("#origin")!;
  const mark = doc.querySelector<HTMLElement>("#mark")!;
  let track = fixture(false);
  let sites = placements(track, Number(pitch.value), endpoint.checked);

  const paint = () => draw(canvas, track, sites, role.value === "sensors");
  function show() {
    length.textContent = `${format.format(track.path.length.value)} m`;
    origin.textContent = `${format.format(track.origin.value)} m`;
    const { x, y } = track.registration.at;
    mark.textContent = `(${format.format(x)}, ${format.format(y)}) m`;
    number.textContent = String(sites.length);
    distances.textContent = sites
      .map(({ distance }) => format.format(distance.value))
      .join(", ");
    endpoint.disabled = track.closed;
    paint();
  }
  function respace() {
    sites = placements(track, Number(pitch.value), endpoint.checked);
    show();
  }

  rail.onchange = () => {
    track = fixture(rail.value === "closed");
    pitch.value = track.closed ? "2" : "1";
    respace();
  };
  pitch.onchange = endpoint.onchange = respace;
  role.onchange = paint;
  new ResizeObserver(paint).observe(canvas);
  show();
  for (const control of [rail, pitch, role]) control.disabled = false;
  loading.hidden = true;
}

if (typeof document !== "undefined") mount(document);
