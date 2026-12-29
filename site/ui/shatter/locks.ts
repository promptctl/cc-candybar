type Control = HTMLInputElement | HTMLSelectElement;

// A control owns its entire setting, including any curve and slider range.
// Panel membership comes from the same element that the tabs show and hide.
export function settingLocks(controls: Control[], edited: () => void) {
  const template = document.querySelector<HTMLTemplateElement>("#settingLock")!;
  const locks = new Set<string>();
  function attach(control: Control, anchor: HTMLElement, label: string, id: string) {
    const key = control.id || control.name;
    const button = template.content.querySelector("button")!.cloneNode(true) as HTMLButtonElement;
    button.id = id + "Lock";
    button.setAttribute("aria-label", "Lock " + label + " when randomizing");
    function reflect() {
      const locked = locks.has(key);
      button.ariaPressed = String(locked);
      button.title = (locked ? "Unlock " : "Lock ") + label + " for randomization";
    }
    button.onclick = () => {
      if (locks.has(key)) locks.delete(key);
      else locks.add(key);
      edited();
      refresh();
    };
    anchor.after(button);
    return reflect;
  }
  const updates = controls.map((control) => {
    if (control.name === "segmentCount") {
      const group = control.closest<HTMLElement>(".quick-controls")!;
      return attach(control, group.querySelector(".choices")!, "Segments", control.name);
    }
    const label = control.labels![0]!;
    return attach(control, label, label.firstChild!.textContent!.trim(), control.id);
  });
  const speed = document.querySelector<HTMLInputElement>("#speed")!;
  updates.push(attach(speed, document.querySelector("#speedLabel + .choices")!, "Playback speed", "quickSpeed"));
  function refresh() {
    for (const update of updates) update();
  }
  refresh();
  return {
    snapshot: () => [...locks],
    restore(keys: string[]) {
      locks.clear();
      for (const control of controls) {
        const key = control.id || control.name;
        if (keys.includes(key)) locks.add(key);
      }
      refresh();
    },
    unlocked(panel?: HTMLElement) {
      return controls.filter((control) => (!panel || panel.contains(control)) && !locks.has(control.id || control.name));
    },
  };
}
