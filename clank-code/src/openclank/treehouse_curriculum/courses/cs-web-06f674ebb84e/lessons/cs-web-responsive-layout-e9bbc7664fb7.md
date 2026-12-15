# Layout across viewport sizes

A responsive layout adapts to the available space. A row of three cards may fit on a large display but need to wrap or stack on a narrow one. The viewport is the area the browser uses to lay out the page.

- The complete starter below uses one grid column by default and three equal columns at `min-width:48rem`. A breakpoint tests viewport width; cards keep source order.
- `1fr` shares available grid space. `minmax(0,1fr)` allows a track to shrink; wrapping and `min-width:0` help content fit.
- With a 16px initial font and 100% zoom, 48rem corresponds to 768 CSS pixels. Zoom modes can change CSS viewport differently; record the actual width.

**Try:** Propose narrow/wide behavior for the three cards using the supplied rule: predict the layout at viewport widths of 320 and 1024 CSS pixels. Describe checks for overflow, reading order and 200% zoom, keeping observed measurements separate from derived predictions.
