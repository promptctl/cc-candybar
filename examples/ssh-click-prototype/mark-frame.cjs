// Appended to the prototype's private copy of Candybar's B frame adapter.
// It gets both the on-demand result and any later animation frames.
const originalFeed = module.exports.createStatusLinePush;
module.exports.createStatusLinePush = function withClickableMenu(options) {
  const feed = originalFeed(options);
  const fs = process.getBuiltinModule("node:fs");
  const { CANDY_CLICK_DIR: dir, CANDY_CLICK_PALETTE: color } = process.env;
  let previous;
  const menu =
    /(\x1b\]8;[^;\x07\x1b]*;(cc-candybar:\/\/dispatch\/does=step\+candybar\.menu\.toggle[^\x07\x1b]*)(?:\x07|\x1b\\)(?:\x1b\[[0-9;:]*m)*)🍫/u;
  function mark(frame) {
    const match = typeof frame === "string" && menu.exec(frame);
    const url = match ? match[2] : undefined;
    if (url !== previous) {
      const entry = dir + "/menu";
      if (url) {
        fs.writeFileSync(entry + ".new", url, { mode: 0o600 });
        fs.renameSync(entry + ".new", entry);
      } else fs.rmSync(entry, { force: true });
      previous = url;
    }
    return match
      ? frame.replace(
          menu,
          (_, prefix) => prefix + "\x1b[3;38;5;" + color + "m🍫",
        )
      : frame;
  }
  return {
    async statusLine(controller, payload, emit, run) {
      const text = await feed.statusLine(
        controller,
        payload,
        (frame) => emit(mark(frame)),
        run,
      );
      return mark(text);
    },
  };
};
