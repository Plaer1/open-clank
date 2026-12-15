# Inspect a page with more than sight

Keyboard focus marks the control that will receive the next keyboard action. A visible focus outline helps someone follow Tab through a page. A label connected to an input also gives that field a name that assistive technology can use.

- Tab/Shift+Tab move among native controls; Enter activates links. Focus must be visible and order meaningful.
- The complete starter below has two nav links, then a Name input. Cards are articles, not clickable controls. `a:focus-visible` and `input:focus-visible` draw an outline when that state matches.
- Supplied defect: change only `label for="name"` to `for="nickname"` while the input remains `id="name"`. Preserve a baseline copy.

**Try:** Audit this supplied page: record an observed or explicitly predicted keyboard path, explain the label barrier and give a concrete repair. Name a check you have not performed. Include narrow/wide/zoom, names and headings in an audit plan; an actual browser run is separate optional work.
