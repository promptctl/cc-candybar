const paths = {
  qwen: "M5 5h14v14H5zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3M9 9h6v6H9z",
  claude: "M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1",
  play: "M7 4v16l13-8z",
  pause: "M8 5v14m8-14v14",
  reset: "M3 11a9 9 0 1 1 2.1 7M3 4v7h7",
  file: "M6 3h8l5 5v13H6zM13 3v6h6M9 13h6m-6 4h4",
  code: "m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16",
  download: "M12 2v13m-5-5 5 5 5-5M4 15v6h16v-6",
  edit: "M5 14 16 3l5 5-11 11-7 2zM13 6l5 5",
  copy: "M8 8h13v13H8zM4 16H2V2h14v2",
  out: "M5 19 19 5M6 5h13v13",
  next: "M4 12h16m-7-7 7 7-7 7",
  session: "M3 4h18v16H3zM7 9l3 3-3 3m6 0h4",
  context: "M2 7h20v10H2zm4 3v4m4-4v4m4-4v4",
  limits: "M3 20h18M6 16v-4m6 4V5m6 11V9",
  git: "M6 8v9m0 0c0-5 12-2 12-9M3 5a3 3 0 1 1 6 0 3 3 0 0 1-6 0m12 0a3 3 0 1 1 6 0 3 3 0 0 1-6 0M3 19a3 3 0 1 1 6 0 3 3 0 0 1-6 0",
  checks: "M5 3h14v18H5zM9 3v3h6V3M8 13l3 3 5-6",
  health: "M2 12h5l3-8 4 16 3-8h5",
  rollout: "M12 3l8 3v6q-1 6-8 9-7-3-8-9V6zM8 12l3 3 5-6",
  deploy: "M12 16V3m-5 5 5-5 5 5m-6 13H4v-7m16 0v7h-9",
  narrow: "M2 4h20v16H2zm8 0v16",
  builder: "M3 6h4m4 0h10M7 4h4v4H7zM3 17h10m4 0h4m-8-2h4v4h-4z",
};
export function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg viewBox="0 0 24 24" className="icon" aria-hidden="true">
      <path d={paths[name]} />
    </svg>
  );
}
