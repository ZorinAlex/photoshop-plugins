# PSD → Pixi TextStyle (UXP plugin for Photoshop)

A panel with a button that extracts styles from the active text layer of a PSD and
produces a ready-to-use JSON options object for PixiJS v8 `TextStyle`: font, size,
weight/italic, alignment, letterSpacing, lineHeight, wordWrap, fill (color / gradient),
stroke, drop shadow. Anything Pixi cannot reproduce is shown as warnings in the panel.

Requirements: Photoshop 2022 (v23) or newer, Windows. Creative Cloud is NOT required.

## Installation (copy into a folder)

1. Close Photoshop.
2. Copy the **entire folder** `psd2pixi-plugin` into the Photoshop plugins folder:

   ```text
   C:\Program Files\Adobe\Adobe Photoshop 2026\Plug-ins\
   ```

   (for another PS version — `...\Adobe Photoshop 20XX\Plug-ins\` accordingly).
   Windows will ask for administrator confirmation — click **Continue**.
3. Start Photoshop. The panel appears in the menu **Plugins → PSD → Pixi TextStyle**.

Important: copy the **unpacked folder** with `manifest.json` inside —
not a `.zip` and not a `.ccx`.

### Updating the plugin

Same process: close Photoshop → re-copy the folder **replacing the files** →
start Photoshop. New files are picked up only after a full PS restart.

### Uninstalling

Delete the folder `C:\Program Files\Adobe\Adobe Photoshop 2026\Plug-ins\psd2pixi-plugin`
(administrator rights required) and restart Photoshop.

## How to use

1. Open a PSD and click a **text layer** in the **Layers** panel (a live text layer,
   not rasterized and not a group).
2. If the panel is not visible — menu **Plugins → PSD → Pixi TextStyle**.
3. Click **Dump layer style** — the JSON appears in the output field.
4. The yellow block above the field shows warnings: everything present on the layer
   in PS that will not be reproduced in Pixi (Bevel, Glow, Satin, blend modes,
   shadow Spread, etc.).
5. Then:
   - **Copy** — copy the JSON to the clipboard;
   - **Save** — save it to a file `<layer name>.pixistyle.json`.

The panel can be resized by dragging its edge/corner — Photoshop remembers the size.

## Output format

The JSON is a ready-made PixiJS v8 `TextStyle` options object: all standard fields
with defaults (`fontFamily`, `fontSize`, `fontStyle`, `fontWeight`, `align`,
`letterSpacing`, `lineHeight`, `wordWrap`, `wordWrapWidth`, ...) plus
`fill` / `stroke` / `dropShadow` taken from the layer effects.
Gradients are `{ type: "linear"|"radial", ..., colorStops: [{offset, color}] }`,
alpha is baked into the rgba colors of the stops. Warnings are not written into
the JSON — they are shown only in the panel.

## Applying the JSON in PixiJS v8

```js
import { Text, TextStyle, FillGradient } from "pixi.js";

function pixiStyleFromDump(dump) {
    const style = { ...dump };
    // gradients in the dump are plain objects, Pixi needs FillGradient instances
    if (style.fill && style.fill.colorStops) {
        style.fill = new FillGradient({ ...style.fill, textureSpace: "local" });
    }
    if (style.stroke && style.stroke.fill && style.stroke.fill.colorStops) {
        style.stroke = {
            ...style.stroke,
            fill: new FillGradient({ ...style.stroke.fill, textureSpace: "local" }),
        };
    }
    return new TextStyle(style);
}

// usage:
import dump from "./MyLayer.pixistyle.json";
const text = new Text({ text: "SUPER WIN", style: pixiStyleFromDump(dump) });
```

The font must be loaded in the game beforehand (Assets.load a font with the same
family/weight), otherwise the browser will substitute a system font.

## What it can / cannot do (verified against Pixi v8 docs)

- Gradient Overlay → `fill`: linear and radial, stops, angle, reverse; alpha
  (transparency stops + effect opacity) is baked into the rgba colors of the stops
- Color Overlay → solid `fill`; with no overlay effects → `fill` from the text color
- Stroke → `stroke`: solid color or gradient (`stroke.fill`). Width ×2 for the
  Outside position: `alignment` does not work for text in Pixi, the stroke is always
  centered; `join: "round"` — prevents "spikes" on sharp letter corners
- Drop Shadow → `dropShadow` (`color`, `alpha`, `angle` in radians "where the shadow
  falls", `blur`, `distance`)
- Font: family + `fontWeight`/`fontStyle` from the style name (Bold, SemiBold,
  Italic...), small caps → `fontVariant`
- Size in px (accounting for document PPI and layer transform), letterSpacing,
  fixed line spacing → `lineHeight`
- Paragraph alignment → `align`; paragraph text in a box → `wordWrap: true` +
  `wordWrapWidth` from the box width

Warnings honestly list what Pixi TextStyle does not have:
Bevel & Emboss, Inner/Outer Glow, Inner Shadow, Satin, Pattern Overlay,
non-linear/radial gradients (diamond, angle, reflected), stroke with a pattern,
effect blend modes ≠ normal (multiply on the shadow is tolerated — it is the PS
default), Drop Shadow Spread, Stroke position = Inside.

Pixi quirk: a vertical linear gradient is applied to each line of text separately,
any other angle spans the whole text block.
