# Contributing

Thanks for helping improve Just Search. Small, focused changes are easiest to
review.

## Development setup

1. Install the extension from the working tree:

   ```bash
   EXT_DIR="$HOME/.local/share/gnome-shell/extensions/just-search@npx.my.id"
   mkdir -p "$EXT_DIR"
   cp metadata.json extension.js main.js dialog.js search.js calculator.js \
      engines.js prefs.js stylesheet.css icon.png VERSION "$EXT_DIR/"
   cp -r schemas "$EXT_DIR/"
   glib-compile-schemas "$EXT_DIR/schemas"
   ```

2. Reload the extension after changing Shell-side modules:

   ```bash
   gnome-extensions disable just-search@npx.my.id
   gnome-extensions enable just-search@npx.my.id
   ```

   Changes to `prefs.js` are loaded when the Preferences window is reopened.

## Code layout

- `extension.js` — loader and ESM cache-busting.
- `main.js` — extension lifecycle and keybinding.
- `dialog.js` — dialog UI, key handling, and result rendering.
- `search.js` — search sources, caches, and file scanning.
- `calculator.js` — arithmetic parser; no `eval`.
- `engines.js` — shared web engine table used by the dialog and preferences.
- `prefs.js` — Adwaita preferences window.
- `stylesheet.css` — light and dark theme classes.
- `images/` — icon sources; `icon.png` at the root is the EGO copy.

Keep new user-facing strings inside `_()` so they can be translated.

## Tests

```bash
node --test tests/calculator.test.mjs
```

Add a case to `tests/calculator.test.mjs` when changing calculator behavior.
The Shell-side modules cannot run under plain Node; verify those by reloading
the extension in GNOME Shell.

## Version bump

GNOME Shell caches ESM modules by URL. After changing `main.js`, `dialog.js`,
`search.js`, `calculator.js`, or `engines.js`, bump `VERSION` and reload the
extension.
Do not bump it for `prefs.js`-only changes.

## Pull request checklist

- [ ] Change is focused and behavior is preserved unless the PR explains why.
- [ ] `node --test tests/calculator.test.mjs` passes.
- [ ] Shell-side changes were tested by disabling/enabling the extension.
- [ ] User-facing text uses `_()`.
- [ ] `VERSION` was bumped if a Shell-side module changed.
- [ ] README/CONTRIBUTING updated if setup, usage, or behavior changed.
