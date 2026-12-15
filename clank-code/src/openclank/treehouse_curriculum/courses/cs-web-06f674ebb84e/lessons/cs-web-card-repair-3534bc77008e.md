# Repair a native navigation link

A link with an href gives the browser a built-in destination and keyboard behavior. For example, a link to about.html lets a keyboard user focus it with Tab and open its destination with Enter.

- An anchor is a native hyperlink when it has `href`; its fragment destination must exist.
- Start from the complete two-file card page in “Complete local starter” below. Replace only its Observe article with this defect:

```html
<article class="card"><h3>Observe</h3><p>Record what actually happened.</p><a>Read about this page</a></article>
```

The page has `<section id="about">` after the cards. Earlier controls are two navigation links, then the Name input. CSS styles `a:focus-visible`; cards stay in source order.

**Try:** Predict the missing behavior. Give the smallest native navigation repair, then predict Tab/Shift+Tab order and Enter behavior. State rechecks at viewport widths of 320 and 1024 CSS pixels and at 200% zoom for clipping, source order and focus. Keep predicted checks distinct from actual browser observations.
