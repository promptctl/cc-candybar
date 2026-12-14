import type { SelectedAfterContext } from "../../src/daemon/statusline-answer";

// A daemon with one renderer: the context turn's host draws the request.
export const keepsHost: SelectedAfterContext = async (
  _session,
  host,
  configured,
) => ({
  host,
  configured,
});
