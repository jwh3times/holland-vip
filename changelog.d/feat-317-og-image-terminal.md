### Changed

- A shared link's preview matches the Terminal design (#317). Instead of a white "JH" on a purple
  gradient with tech pills, the Open Graph and Twitter image shows the site's terminal window mark,
  the name with its green `_`, the role, and a terminal panel running `$ whoami`, in the dark
  palette. Everything sits inside a 60 px margin, so preview crops cut nothing. The image's alt text
  describes the new content.
- `scripts/generate-icons.mjs` now draws the preview, `og-image.png`, alongside the icons. It uses
  the same mark, colours and Chromium rasteriser, and sets the text in the `geist` package's own
  fonts. It fails if a font lacks a glyph or anything enters the margin, and a unit test fails when
  the image's name or `whoami` lines drift from the hero copy.

### Removed

- The hand-made Inkscape `og-image.svg`, which only fed the old preview.
