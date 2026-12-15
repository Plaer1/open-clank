# Make state visible without relying on color

To tell whether a switch is on, look for its text or state indicator as well as its color. To tell where a keyboard action will go, follow the visible focus indicator. Try reading the example without relying on red or green.

- Respect reduced-motion preferences. Reapplying an unchanged animated background should retain one running owner; repeated flicker is evidence to report.

**Offline review:** status uses only red/green; keyboard focus has no visible outline; motion is enabled despite reduced-motion preference. Reapplying the same background starts a second animation loop and visibly flickers.

Propose text status, visible focus and reduced motion. Record the repeatable flicker behavior; this exercise does not ask you to edit theme code.
