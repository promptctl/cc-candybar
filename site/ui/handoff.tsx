import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Bar } from "./bar";
import type { HitMap } from "./grid";
import type { Player } from "./player";

export function ConsoleBar({ map, player, speed, children }: {
  map: HitMap | null;
  player: Player;
  speed: number;
  children?: ReactNode;
}) {
  // xterm withdraws its targets between writes. Keep the frozen panel in
  // its last measured space until the destination publishes a new grid.
  const links = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!map) return;
    const { top, left, width, height, fontSize, lineHeight } = map.style;
    Object.assign(links.current!.style, {
      top: top + "px", left: left + "px", width: width + "px",
      height: height + "px", fontSize: fontSize + "px", lineHeight,
    });
  }, [map]);
  return (
    <div className="bounds grid-links" ref={links}>
      {children}
      <Bar surface={map} player={player} speed={speed} />
    </div>
  );
}
