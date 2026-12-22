import { located } from "../../src/daemon/statusline-answer";
import type { CheckedRenderRequest } from "../../src/renderer-interface/request-context";
import { checkoutLocation } from "../../src/utils/git-root";

export const locatedOnDisk = (req: CheckedRenderRequest) =>
  located(req, checkoutLocation(req.sighting.workspace.currentDir));
