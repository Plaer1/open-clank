# Importing an editable icon into a game

Optional practice.

An SVG describes shapes you can still move individually. Exporting makes a grid of colored pixels for the game. A transparent pixel lets the background show through. An off-center mark lets you spot a flipped icon.

- Save this original editable source as marker.svg:

```xml
<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
  <path d="M4 28 L16 4 L28 28 Z" fill="#ffd34e"/>
  <rect x="8" y="21" width="5" height="4" fill="#1b1e24"/>
</svg>
```

- Use Inkscape 1.4.2 to export a PNG for Godot 4.7.2. Record the versions you actually use. Open the SVG and export its page at 32×32 pixels with a transparent background. You can also use the command below.

```sh
inkscape marker.svg --export-area-page --export-type=png --export-filename=marker.png --export-width=32 --export-height=32
```

- Check that the resulting image is 32×32 with an alpha channel and that the corner pixel (0,0) is fully transparent (alpha 0). Copy it to art/marker.png in your Godot project. Add a Sprite2D, set Texture to that file, set its position to (320,180), and use lossless import. In the SVG change yellow to cyan, then export and import again. Check that the dark mark stays at the lower left. Keep the editable SVG.
- The instructions were checked against the source. For this practical exercise, record what you see when you export and import the icon yourself.

**Self-check:** Edit the original icon, export it, and bring it into Godot. Report the program versions, the exported size and transparency you observed, and how you checked the icon’s orientation. Why can the artwork change while collection still follows the same rule?
