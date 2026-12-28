export function resetButton(id: string, name: string, restore: () => void) {
  const template = document.querySelector<HTMLTemplateElement>("#settingReset")!;
  const button = template.content.querySelector("button")!.cloneNode(true) as HTMLButtonElement;
  button.id = id + "Reset";
  button.title = "Reset " + name;
  button.setAttribute("aria-label", button.title);
  button.onclick = restore;
  return button;
}
