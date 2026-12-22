// The observer's Client: it draws nothing, and posts whether its window has
// focus each time Claude Code calls it again, which it does on every change.
import type { ClientModule } from "claude-code";

const Focus: ClientModule<null> = (_props, surface) => {
  surface.post({ focused: surface.isWindowFocused });
  const { Box } = surface.elements;
  return <Box />;
};
export default Focus;
