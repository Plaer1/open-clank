# Adding an Open Clank window manager

Settings → Appearance → Window manager stores independent choices in this browser.
ClankerMobile is the default through 768 CSS pixels. Wider windows use ClankerOS.
Fullscreen fills the available workspace with one applet and keeps the others open.

Create a bundled module beside `static/js/windowManager.js` and import it from
`static/app.js`. Register once at module load. The name appears automatically
in each supported picker. Only the ID is persisted.

```js
import { registerWindowManager } from './windowManager.js';

const unregister = registerWindowManager({
  id: 'my-layout',
  name: 'My layout',
  targets: ['desktop', 'mobile'],
  mode: 'multiple',
  mount({ target, signal }) {
    signal.addEventListener('abort', () => {
      // Remove your controls and restore any inline styles you changed.
    }, { once: true });
    return ({ applets, active, bounds }) => {
      // Arrange frames within bounds. Release frames missing since the last update.
    };
  },
});
```

- Use `multiple` for tiling. Use `fullscreen` for automatic single-applet placement.
  Register separate IDs to offer both variants. The host disables stock drag,
  resize and snap for managed frames.
- Each entry contains the content element `frame`, its window `root`, the
  outer stacking element `owner` and numeric `z`. `active` is an entry or null.
  Track windows by frame element. Blocking dialogs stay with the host.
- Layout runs on animation frames after workspace, applet and theme changes.
  Keep the applet DOM in place. Scope CSS to `html[data-window-manager="my-layout"]`
  and inherit Open Clank theme variables. Leave the background canvas mounted.
- Switching targets or managers aborts the current mount. Attach event listeners
  with `{ signal }`. Calling `unregister()` removes the choice. A missing manager
  or synchronous layout error falls back to the target's stock layout.
