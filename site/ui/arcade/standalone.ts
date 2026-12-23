import { mountGames } from "./player";

// The kit's arcade.js: the page loads it deferred, so the document is parsed
// and the game's data block is there when this runs.
mountGames(document, {
  request: (callback) => requestAnimationFrame(callback),
  cancel: (handle) => cancelAnimationFrame(handle),
});
