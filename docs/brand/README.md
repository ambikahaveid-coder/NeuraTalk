# NeuraTalk brand assets

The mark: a blue ribbon "N" over two silver pills, with voice bars. Redrawn as a vector from the approved reference design (Dec 2026).

| File | Use |
|---|---|
| `mark-color.svg` | Main logo mark (vector, transparent). Works on light and dark backgrounds. |
| `mark-mono-white.svg` / `mark-mono-dark.svg` | One-colour versions (white on blue, slate on light). |
| `neuratalk-mark-1024.png`, `neuratalk-mark-white-1024.png` | Transparent PNG marks. |
| `neuratalk-logo-light.svg/.png` | Mark + wordmark for light backgrounds ("Neura" #26364B, "Talk" #2788F5). |
| `neuratalk-logo-dark.svg/.png` | Mark + wordmark for dark backgrounds. SVG lockups use the Inter font; use the PNG where Inter isn't installed. |
| `neuratalk-app-icon-1024.png` | App icon tile. |
| `main-play-icon-512.png`, `business-play-icon-512.png` | Play Store listing icons (NeuraTalk and NeuraTalk Business). |

## Colours

Primary Blue `#2788F5` · Light Blue `#B9E0FF` · Ice Blue `#EAF5FF` · Surface Gray `#F3F6FA` · Slate Gray `#7B8CA3` · Primary Text `#26364B` · White `#FFFFFF`.

Primary Blue on white is 3.5:1 contrast: use it for buttons, icons and large text. Small blue text uses `#1A6FDB` (4.8:1).

## Regenerating

`source/gen.mjs` draws the mark; `source/build-brand.mjs` renders every size (Android icons for both app flavours, splash, web icons, store icons) with Playwright's Chromium. Paths inside `build-brand.mjs` point at this repo; run from the folder that holds `gen.mjs`, then copy `out/` into place.
