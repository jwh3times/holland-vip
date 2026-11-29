### Changed

- The site's icon matches the Terminal design (#315). Instead of a white "JH" on a purple
  gradient, the browser tab, bookmarks, the iOS home screen and installed apps show a dark
  terminal window: three title-bar dots over a divider and the prompt `$_` with a green `$`. In
  the 16px tab icon the title bar drops out, so `$_` stays legible. The Apple touch and maskable
  icons are opaque and full-bleed, with the maskable mark inside the safe zone that platform
  masks keep.
- An installed app's theme and splash colours are the site's dark background (`#0b0c0e`) instead
  of a stray blue and white.
- The icons are generated from one design by `scripts/generate-icons.mjs`, which takes the `$`
  outline from Geist Mono Bold so no icon depends on a font. Run it after changing the mark and
  commit what it writes.
