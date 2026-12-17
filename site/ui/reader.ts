// Reading, navigating and selecting examples work without JavaScript.
for (const button of document.querySelectorAll<HTMLButtonElement>(".sample [data-copy]")) {
  button.hidden = false;
  const code = button.closest("figure")!.querySelector("code")!;
  let timer: number;
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(code.textContent!);
      button.textContent = "Copied";
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      button.textContent = selection ? "Selected · copy manually" : "Copy unavailable";
    }
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      button.textContent = "Copy";
    }, 2400);
  });
}

const chapters = Array.from(document.querySelectorAll<HTMLAnchorElement>(".toc a"), (link) => ({
  link,
  target: document.getElementById(decodeURIComponent(link.hash.slice(1)))!,
}));
let current: (typeof chapters)[number] | undefined;
function markSection() {
  const active = chapters.findLast(({ target }) => target.getBoundingClientRect().top < 140);
  if (active === current) return;
  current?.link.removeAttribute("aria-current");
  current = active;
  current?.link.setAttribute("aria-current", "location");
}
window.addEventListener("scroll", markSection, { passive: true });
markSection();
