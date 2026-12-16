// [LAW:parse-dont-validate] Only explicit choices persist. Auto lets each
// browser host choose its own responsive default.
export const fontSizes = Array.from({ length: 23 }, (_, index) => index + 10);
const key = "cc-candybar:bar-font-size";

export function storedFontSize() {
  try {
    const size = Number(localStorage.getItem(key));
    return fontSizes.includes(size) ? size : undefined;
  } catch (error) {
    console.warn("Cannot read the saved font size", error);
    return undefined;
  }
}

/** @param {number | undefined} size */
export function rememberFontSize(size) {
  try {
    if (size === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, String(size));
  } catch (error) {
    console.warn("Cannot save the font size", error);
  }
}
