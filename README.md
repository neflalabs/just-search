# Just Search

<img src="images/icon.svg" alt="Just Search icon" width="96" align="right">

![GNOME Shell: 45–51](https://img.shields.io/badge/GNOME%20Shell-45--51-blue)
![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-green)

A GNOME Shell extension in the spirit of Spotlight: one dialog to search
applications, files, arithmetic, and the web. Default shortcut: `<Super>f`.

- **UUID:** `just-search@npx.my.id`
- **Supported Shell versions:** 45, 46, 47, 48, 49, 50, 51
- **Status:** usable; bug reports and PRs welcome.

## Features

- Search installed applications by name, description, executable, and keywords.
- Opening a running app focuses its existing window; `Ctrl+Enter` starts a new
  instance instead.
- Search files in Home (top level) plus `Desktop`, `Documents`, `Downloads`,
  `Music`, `Pictures`, and `Videos`, or in custom folders from preferences.
  `Ctrl+Enter` opens the containing folder.
- Search GNOME settings schemas and keys; results open GNOME Settings.
- Safe calculator without `eval`: `+ - * / % ^ ( )`, decimals, unary signs, and
  a trailing `=`. Examples: `(12+8)*3`, `2^3^2`, `-2^2`, `2+2=`.
- Web results open the default browser with DuckDuckGo / Google / Bing / Brave.
  Bangs narrow to one engine: `!g query`, `!d query`, `!b query`, `!br query`.
- Matched text is highlighted in result titles.
- An empty query shows the most-used applications and recently opened files.
- Full keyboard navigation; click a row to activate it.
- Themes: `Auto` (follow Shell), `Light`, or `Dark`.
- Optional "no overview at start-up" behavior, following
  [fthx/no-overview](https://github.com/fthx/no-overview).

## Icon

| File | Purpose | Status |
| --- | --- | --- |
| `images/icon.svg` | Source icon (128×128 viewBox) | committed |
| `images/icon.png` | PNG source for the icon | committed |
| `icon.png` | Root copy used by extensions.gnome.org | committed |

## Requirements

- GNOME Shell 45 or newer.
- `glib-compile-schemas` (from `glib2`/`libglib2.0-bin`) to compile settings.
- `gnome-extensions` CLI to enable/disable and package the extension.
- Node.js 22+ only if you want to run the calculator tests.

## Installation

```bash
cd /path/to/just-search

EXT_DIR="$HOME/.local/share/gnome-shell/extensions/just-search@npx.my.id"
mkdir -p "$EXT_DIR"
cp metadata.json extension.js dialog.js search.js calculator.js \
   engines.js prefs.js stylesheet.css icon.png "$EXT_DIR/"
cp -r schemas locale "$EXT_DIR/"

# Required: compile the GSettings schema
glib-compile-schemas "$EXT_DIR/schemas"

gnome-extensions enable just-search@npx.my.id
```

If the extension is not active yet:

- Wayland: log out and back in.
- X11: `Alt+F2`, type `r`, press Enter.

`gschemas.compiled` is intentionally not stored in the repo; it is generated
during installation.

### Build a `.zip` package

```bash
gnome-extensions pack --force \
  --extra-source=dialog.js \
  --extra-source=search.js \
  --extra-source=calculator.js \
  --extra-source=engines.js \
  --extra-source=icon.png \
  --extra-source=images \
  --podir=po \
  -o . .
```

### Uninstall

```bash
gnome-extensions disable just-search@npx.my.id
rm -rf "$HOME/.local/share/gnome-shell/extensions/just-search@npx.my.id"
```

## Usage

| Action | Keys |
| --- | --- |
| Open / close dialog | `<Super>f` (default, configurable) |
| Move through results | `↑` / `↓` / `Tab` |
| Jump to first / last result | `Home` / `End` |
| Activate result | `Enter` |
| Activate Nth result | `Ctrl+1` … `Ctrl+9` |
| Cancel shortcut capture | `Esc` while **Change…** is active |
| Close dialog | `Esc`, or click outside the dialog |

Type `settings`, `prefs`, `preferences`, `pengaturan`, or `preferensi` to open
Just Search preferences directly from the dialog.

## Preferences

```bash
gnome-extensions prefs just-search@npx.my.id
```

- **Shortcut**: click **Change…** and press a key combination (`Esc` cancels),
  or enter it manually, e.g. `<Ctrl><Alt>s`, then click **Apply**.
- **Appearance**: `Auto`, `Light`, or `Dark`.
- **No overview at start-up**: hide the Activities overview after login.
- **Result sources**: enable/disable applications, files, calculator, web, the
  settings result, and empty-query suggestions.
- **Maximum results**: limit per source (3–20).
- **Typing delay**: wait time before refreshing results (0–500 ms).
- **File search depth**: folder levels below each search root (1–5).
- **Web search engine**: DuckDuckGo / Google / Bing / Brave.
- **Additional search folders**: comma-separated paths. Empty means the
  defaults listed above.

## How it works

- `extension.js` reads `VERSION` and imports `main.js`, `dialog.js`,
  `search.js`, `calculator.js`, and `engines.js` with a version query to bypass
  the Shell's ESM module cache.
- `main.js` owns the extension lifecycle and keybinding; `dialog.js` owns the
  dialog UI and key handling; `search.js` owns search sources, caches, and the
  90 ms input debounce wiring.
- File search waits 260 ms and at least 2 characters, then runs incrementally
  via `GLib.idle_add` (batches of 200, configurable depth, default 3) to avoid
  blocking Shell.
- Hidden files and directories such as `.git`, `.cache`, `node_modules`, and
  `venv` are skipped.
- `calculator.js` uses a recursive-descent parser, not `eval` or `Function`.

## Repository layout

```text
.
├── .github/         # CI workflow
├── extension.js     # loader + module cache-busting
├── main.js          # extension lifecycle + keybinding
├── dialog.js        # dialog UI, key handling, result rendering
├── search.js        # search sources, caches, file scanning
├── calculator.js    # arithmetic evaluator
├── engines.js       # shared web engine URLs and names
├── prefs.js         # Adwaita preferences panel
├── stylesheet.css   # light/dark theme styles
├── images/          # icon sources
├── icon.png         # root copy used by extensions.gnome.org
├── metadata.json    # UUID, Shell versions, settings schema
├── VERSION          # module cache-bust counter
├── schemas/         # GSettings schema
├── tests/           # calculator tests (Node.js)
├── LICENSE          # GPL-3.0
├── CONTRIBUTING.md
└── README.md
```

## Development

No build step. CI can be triggered manually from the Actions tab to run
JavaScript syntax checks and the calculator tests. Run the tests locally with:

```bash
node --test tests/calculator.test.mjs
```

GNOME Shell caches ESM modules. After changing `main.js`, `dialog.js`,
`search.js`, `calculator.js`, or `engines.js`, bump the number in `VERSION`,
then run:

```bash
gnome-extensions disable just-search@npx.my.id
gnome-extensions enable just-search@npx.my.id
```

Changes to `prefs.js` are picked up when Preferences is opened again.
See [CONTRIBUTING.md](CONTRIBUTING.md) for more.

## Troubleshooting

- **Dialog does not open**: check for shortcut conflicts in Keyboard Shortcuts
  and in the extension preferences.
- **Preferences do not update**: close and reopen the Preferences window.
- **New code is not loaded**: `VERSION` was not bumped, or the extension was
  not disabled and re-enabled.
- **File search returns nothing**: make sure the **Files** source is enabled
  and `search-paths` is correct. Hidden files and excluded directories are
  skipped.

## Contributing

Bug reports and pull requests are welcome at
<https://github.com/neflalabs/just-search/issues>. Read
[CONTRIBUTING.md](CONTRIBUTING.md) before opening a PR.

## Credits

The optional start-up overview suppression uses the approach from
[fthx/no-overview](https://github.com/fthx/no-overview) (GPL-3.0).

## Support

Support development on [Trakteer](https://trakteer.id/neflalabs).

## License

Copyright (C) 2026 Nefla <neflaprojekt@gmail.com>. GPL-3.0.
See [LICENSE](LICENSE). Repository:
<https://github.com/neflalabs/just-search>.
