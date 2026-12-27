// Each panel owns its document. Load its faces before Motion measures controls
// or copies their computed fonts into the canvas.
export async function loadBarFonts(doc: Document): Promise<void> {
  const family = doc
    .defaultView!.getComputedStyle(doc.documentElement)
    .getPropertyValue("--mono")
    .trim();
  await Promise.all(
    ["normal", "bold", "italic", "italic bold"].map(async (style) => {
      const faces = await doc.fonts.load(`${style} 16px ${family}`);
      if (!faces.length)
        throw new Error(`Missing bundled font: ${style} ${family}`);
    }),
  );
}
