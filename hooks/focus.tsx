import type { ClientModule } from 'claude-code'

// Draws the bar's "Read aloud" label and tells the hooks module when this session's terminal
// window gains the focus, so Option+~ answers in the window the person is looking at.
// Posts only on a change: a redraw in a window in the background claims nothing.
type State = { isFocused: boolean }

const Focus: ClientModule<null, State> = (_props, surface) => {
  const isFocused = surface.isWindowFocused
  if (surface.state?.isFocused !== isFocused) {
    surface.setState({ isFocused })
    if (isFocused) surface.post({ focused: true })
  }
  return surface.elements.Text({ dimColor: true, children: 'Read aloud' })
}

export default Focus
