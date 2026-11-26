import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';

// ponytail: unversioned fallbacks keep a session with a cached extension.js
// working; remove once the Shell is always restarted after loader changes.
import {evaluate as fallbackEvaluate} from './calculator.js';
import {WEB_ENGINES as FALLBACK_WEB_ENGINES} from './engines.js';

const EXCLUDED_DIRS = new Set([
    '.cache',
    '.config',
    '.local',
    '.mozilla',
    '.npm',
    '.cargo',
    '.rustup',
    '.git',
    'node_modules',
    '__pycache__',
    'venv',
    '.venv',
]);
const EXCLUDED_DIR_LIST = [...EXCLUDED_DIRS];

const DEFAULT_FOLDERS = ['Desktop', 'Documents', 'Downloads', 'Music', 'Pictures', 'Videos'];

export default class JustSearchExtension extends Extension {
    constructor(metadata, evaluate, webEngines) {
        super(metadata);
        this._evaluate = evaluate ?? fallbackEvaluate;
        this._webEngines = webEngines ?? FALLBACK_WEB_ENGINES;
        this._noOverviewId = 0;
        this._noOverviewChangedId = 0;
    }

    // Based on fthx/no-overview (GPL-3.0).
    _syncNoOverview() {
        if (this._settings.get_boolean('no-overview-at-startup')) {
            if (!this._noOverviewId) {
                this._noOverviewId = Main.layoutManager.connect(
                    'startup-complete', () => Main.overview.hide());
            }
        } else {
            this._disconnectNoOverview();
        }
    }

    _disconnectNoOverview() {
        if (this._noOverviewId) {
            Main.layoutManager.disconnect(this._noOverviewId);
            this._noOverviewId = 0;
        }
    }

    enable() {
        this._settings = this.getSettings();
        this._dialog = new JustSearchDialog(
            this._settings,
            () => this.openPreferences(),
            this._evaluate,
            this._webEngines);

        Main.wm.addKeybinding(
            'shortcut',
            this._settings,
            Meta.KeyBindingFlags.NONE,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
            () => this._dialog.toggle()
        );

        this._noOverviewChangedId = this._settings.connect(
            'changed::no-overview-at-startup', () => this._syncNoOverview());
        this._syncNoOverview();
    }

    disable() {
        Main.wm.removeKeybinding('shortcut');
        if (this._noOverviewChangedId) {
            this._settings.disconnect(this._noOverviewChangedId);
            this._noOverviewChangedId = 0;
        }
        this._disconnectNoOverview();
        this._dialog.destroy();
        this._dialog = null;
        this._settings = null;
    }
}

class JustSearchDialog {
    constructor(settings, openPreferences, evaluate, webEngines) {
        this._settings = settings;
        this._openPreferences = openPreferences;
        this._evaluate = evaluate;
        this._webEngines = webEngines;
        this._query = '';
        this._isOpen = false;
        this._sections = {settings: [], apps: [], files: [], calc: [], web: []};
        this._results = [];
        this._rows = [];
        this._selected = 0;
        this._debounceId = 0;
        this._fileDebounceId = 0;
        this._fileSearchId = 0;
        this._fileSearchToken = 0;
        this._fileSearchCleanup = null;
        this._appCache = null;
        this._appMonitorId = 0;
        this._recentCache = null;
        this._rowPool = [];
        this._sectionLabelPool = [];
        this._emptyLabel = null;

        this._dialog = new ModalDialog.ModalDialog({
            destroyOnClose: false,
            actionMode: Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
            styleClass: 'just-search-dialog',
            shouldFadeIn: false,
            shouldFadeOut: false,
        });
        this._dialog.connect('opened', () => {
            this._isOpen = true;
        });
        this._dialog.connect('closed', () => {
            this._isOpen = false;
            this._cancelSearch();
        });

        this._shellSettings = St.Settings.get();
        this._buildUi();
        this._installOutsideClick();
        this._applyTheme();

        this._themeChangedId = this._settings.connect('changed::theme', () =>
            this._applyTheme());
        this._shellThemeId = this._shellSettings.connect('notify::color-scheme', () => {
            if (this._settings.get_string('theme') === 'auto')
                this._applyTheme();
        });
        this._appMonitorId = Gio.AppInfoMonitor.get().connect('changed', () => {
            this._appCache = null;
        });

        // The real key focus actor is St.Entry's internal ClutterText, so focus
        // that directly. ModalDialog centers its content by default.
        this._dialog.setInitialKeyFocus(this._entry.clutter_text);
    }

    _applyTheme() {
        const preference = this._settings.get_string('theme');
        // DEFAULT (0) is the standard light theme; only explicit PREFER_DARK is dark.
        const shellLight =
            this._shellSettings.colorScheme !== St.SystemColorScheme.PREFER_DARK;
        const theme = preference === 'auto'
            ? (shellLight ? 'light' : 'dark')
            : preference;

        if (this._themeClass)
            this._panel.remove_style_class_name(this._themeClass);
        this._themeClass = `theme-${theme}`;
        this._panel.add_style_class_name(this._themeClass);
    }

    _buildUi() {
        this._panel = new St.BoxLayout({
            style_class: 'just-search-panel',
            orientation: Clutter.Orientation.VERTICAL,
            width: 560,
        });

        const searchBox = new St.BoxLayout({
            style_class: 'just-search-searchbox',
        });
        const searchIcon = new St.Icon({
            icon_name: 'system-search-symbolic',
            icon_size: 18,
            style_class: 'just-search-search-icon',
        });
        this._entry = new St.Entry({
            hint_text: _('Search apps, files, web, math…'),
            style_class: 'just-search-entry',
            x_expand: true,
            can_focus: true,
        });
        searchBox.add_child(searchIcon);
        searchBox.add_child(this._entry);
        this._panel.add_child(searchBox);

        this._resultsList = new St.BoxLayout({
            style_class: 'just-search-results',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        const scroll = new St.ScrollView({
            style_class: 'just-search-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            x_expand: true,
            child: this._resultsList,
        });
        this._panel.add_child(scroll);

        const footer = new St.BoxLayout({style_class: 'just-search-footer'});
        footer.add_child(new St.Label({
            text: _('↑↓ navigate   ↵ open   ctrl+1…9 quick   esc close'),
            style_class: 'just-search-hint',
        }));
        this._panel.add_child(footer);

        this._dialog.contentLayout.add_child(this._panel);

        // Refresh with a small delay so typing stays responsive.
        // St.Entry itself has no 'changed' signal; its ClutterText does.
        this._entry.clutter_text.connect('text-changed', () => {
            if (this._debounceId)
                GLib.Source.remove(this._debounceId);
            const delay = this._settings.get_int('search-delay');
            this._debounceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
                this._debounceId = 0;
                this._refresh();
                return GLib.SOURCE_REMOVE;
            });
        });

        this._installKeyHandler();
    }

    _installKeyHandler() {
        // Key focus lives on St.Entry's internal ClutterText, so listen there.
        // The signal form still works on GNOME 51 (though deprecated in favour
        // of Clutter.KeyController) and is available on GNOME 45 too.
        this._entry.clutter_text.connect('key-press-event', (actor, event) =>
            this._handleKey(event.get_key_symbol(), event));

        // Plain Enter is consumed by ClutterText to emit 'activate'; use that
        // instead of relying on the key-press signal (which only saw Ctrl+Enter).
        this._entry.clutter_text.connect('activate', () =>
            this._activateSelected());
    }

    _installOutsideClick() {
        const background = this._dialog._background;
        if (background) {
            background.connect('button-press-event', () => {
                this.close();
                return Clutter.EVENT_STOP;
            });
            return;
        }

        this._dialog.connect('button-press-event', (actor, event) => {
            const [stageX, stageY] = event.get_coords();
            const [ok, x, y] = this._panel.transform_stage_point(stageX, stageY);
            if (!ok || x < 0 || y < 0 ||
                x > this._panel.get_width() || y > this._panel.get_height()) {
                this.close();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
    }

    _handleKey(symbol, event) {
        if (event.has_control_modifier()) {
            const index = symbol >= Clutter.KEY_1 && symbol <= Clutter.KEY_9
                ? symbol - Clutter.KEY_1
                : (symbol >= Clutter.KEY_KP_1 && symbol <= Clutter.KEY_KP_9
                    ? symbol - Clutter.KEY_KP_1
                    : -1);
            if (index >= 0) {
                this._selected = index;
                this._activateSelected();
                return Clutter.EVENT_STOP;
            }
        }

        switch (symbol) {
        case Clutter.KEY_Escape:
            this.close();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Up:
            this._moveSelection(-1);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Down:
            this._moveSelection(1);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Tab:
            this._moveSelection(1);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Home:
            this._selected = 0;
            this._updateSelection();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_End:
            this._selected = Math.max(0, this._results.length - 1);
            this._updateSelection();
            return Clutter.EVENT_STOP;
        default:
            return Clutter.EVENT_PROPAGATE;
        }
    }

    toggle() {
        if (this._isOpen)
            this.close();
        else
            this.open();
    }

    open() {
        if (this._isOpen)
            return;

        this._entry.set_text('');
        // set_text() schedules its own debounced refresh; drop it so open()
        // rebuilds the result list exactly once.
        if (this._debounceId) {
            GLib.Source.remove(this._debounceId);
            this._debounceId = 0;
        }
        this._refresh();
        this._dialog.open();
        // Make sure typing/navigation keys land in the search field.
        this._entry.clutter_text.grab_key_focus();
    }

    close() {
        if (this._debounceId) {
            GLib.Source.remove(this._debounceId);
            this._debounceId = 0;
        }
        if (this._fileDebounceId) {
            GLib.Source.remove(this._fileDebounceId);
            this._fileDebounceId = 0;
        }
        if (this._dialog)
            this._dialog.close();
    }

    destroy() {
        if (this._themeChangedId) {
            this._settings.disconnect(this._themeChangedId);
            this._themeChangedId = 0;
        }
        if (this._shellThemeId) {
            this._shellSettings.disconnect(this._shellThemeId);
            this._shellThemeId = 0;
        }
        if (this._appMonitorId) {
            Gio.AppInfoMonitor.get().disconnect(this._appMonitorId);
            this._appMonitorId = 0;
        }
        this._appCache = null;
        this._recentCache = null;
        this._cancelSearch();
        if (this._debounceId) {
            GLib.Source.remove(this._debounceId);
            this._debounceId = 0;
        }
        if (this._dialog) {
            this._dialog.close();
            this._dialog.destroy();
            this._dialog = null;
        }
    }

    _cancelSearch() {
        this._fileSearchToken++;
        if (this._fileDebounceId) {
            GLib.Source.remove(this._fileDebounceId);
            this._fileDebounceId = 0;
        }
        if (this._fileSearchCleanup) {
            this._fileSearchCleanup();
            this._fileSearchCleanup = null;
        }
        if (this._fileSearchId) {
            GLib.Source.remove(this._fileSearchId);
            this._fileSearchId = 0;
        }
    }

    _launchUri(uri) {
        try {
            Gio.AppInfo.launch_default_for_uri(uri, null);
        } catch (error) {
            console.error(`${this.constructor.name}: ${error.message}`);
        }
    }

    _refresh() {
        this._query = this._entry.get_text().trim();
        this._selected = 0;
        this._sections = {settings: [], apps: [], files: [], calc: [], web: []};
        this._cancelSearch();

        if (!this._query) {
            if (this._settings.get_boolean('show-suggestions')) {
                this._sections.apps = this._suggestedApps();
                this._sections.files = this._recentFiles();
            }
            this._render();
            return;
        }

        const query = this._query;
        const lower = query.toLowerCase();

        this._sections.settings = this._searchSettings(lower);
        this._sections.apps = this._searchApps(lower);

        const calculation = this._calculate(query);
        if (calculation)
            this._sections.calc = [calculation];

        const web = this._makeWebResult(query);
        if (web)
            this._sections.web = [web];

        this._render();

        // File scanning is much heavier than app/calc/web matching. Delay it
        // separately so fast typing cannot cancel and restart it mid-flight.
        if (this._settings.get_boolean('enable-files') && query.length >= 2) {
            this._fileDebounceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 260, () => {
                this._fileDebounceId = 0;
                if (this._query !== query)
                    return GLib.SOURCE_REMOVE;

                this._searchFiles(lower, results => {
                    if (this._query !== query)
                        return;
                    const selected = this._results[this._selected];
                    this._sections.files = results;
                    this._render();
                    const index = selected ? this._results.indexOf(selected) : -1;
                    if (index >= 0) {
                        this._selected = index;
                        this._updateSelection();
                    }
                });
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _score(haystack, primary, query) {
        if (primary.startsWith(query))
            return 100;
        if (primary.includes(query))
            return 80;
        if (haystack.includes(query))
            return 40;

        // Simple subsequence match, e.g. "f m" matches "File Manager".
        let index = 0;
        for (const char of primary) {
            if (char === query[index])
                index++;
            if (index === query.length)
                return 20;
        }
        return 0;
    }

    _suggestedApps() {
        if (!this._settings.get_boolean('enable-apps'))
            return [];

        const limit = this._settings.get_int('max-results');
        const results = [];

        try {
            for (const app of Shell.AppUsage.get_default().get_most_used() || []) {
                if (results.length >= limit)
                    break;

                const info = app.get_app_info();
                if (!info || !info.should_show())
                    continue;

                const name = info.get_display_name() || info.get_name();
                if (name)
                    results.push(this._makeAppResult(info, name));
            }
        } catch (error) {
            // Usage data may be unavailable early in the session.
        }

        return results;
    }

    _recentFiles() {
        if (!this._settings.get_boolean('enable-files'))
            return [];

        const limit = this._settings.get_int('max-results');
        const path = GLib.build_filenamev([
            GLib.get_home_dir(), '.local', 'share', 'recently-used.xbel',
        ]);
        const file = Gio.File.new_for_path(path);

        let mtime = 0;
        try {
            const info = file.query_info(
                'time::modified', Gio.FileQueryInfoFlags.NONE, null);
            mtime = info.get_attribute_uint64('time::modified');
        } catch (error) {
            return [];
        }

        let items = this._recentCache?.mtime === mtime
            ? this._recentCache.items
            : null;

        if (!items) {
            let text;
            try {
                const [ok, contents] = file.load_contents(null);
                if (!ok)
                    return [];
                text = new TextDecoder().decode(contents);
            } catch (error) {
                return [];
            }

            items = [];
            const pattern = /<bookmark\b([^>]*)>/g;
            let match;
            while ((match = pattern.exec(text)) !== null) {
                const attrs = match[1];
                const href = attrs.match(/\bhref="([^"]+)"/)?.[1];
                if (!href || !href.startsWith('file://'))
                    continue;
                items.push({
                    href,
                    visited: attrs.match(/\bvisited="([^"]+)"/)?.[1] || '',
                });
            }

            items.sort((a, b) => b.visited.localeCompare(a.visited));
            this._recentCache = {mtime, items};
        }

        const results = [];
        for (const item of items) {
            if (results.length >= limit)
                break;

            try {
                const uri = this._decodeXml(item.href);
                if (/\/\.[^/]+/.test(uri) ||
                    EXCLUDED_DIR_LIST.some(dir => uri.includes(`/${dir}/`)))
                    continue;

                const file = Gio.File.new_for_uri(uri);
                if (!file.query_exists(null))
                    continue;

                const name = file.get_basename();
                if (!name)
                    continue;

                const info = file.query_info(
                    'standard::content-type', Gio.FileQueryInfoFlags.NONE, null);
                const contentType = info.get_content_type();
                const icon = contentType
                    ? Gio.content_type_get_icon(contentType)
                    : new Gio.ThemedIcon({name: 'text-x-generic-symbolic'});

                results.push({
                    title: name,
                    subtitle: file.get_path() || uri,
                    icon,
                    activate: () => this._launchUri(uri),
                });
            } catch (error) {
                // Stale recently-used entry; skip it.
            }
        }

        return results;
    }

    _decodeXml(text) {
        return text
            .replace(/&quot;/g, '"')
            .replace(/&apos;/g, "'")
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&amp;/g, '&');
    }

    _keywordScore(keywords, query) {
        let score = 0;

        for (const keyword of keywords) {
            const lower = keyword.toLowerCase();
            if (lower === query)
                score = Math.max(score, 100);
            else if (lower.startsWith(query))
                score = Math.max(score, 90);
            else if (lower.includes(query))
                score = Math.max(score, 60);
        }

        return score;
    }

    _getAppCache() {
        if (this._appCache)
            return this._appCache;

        const entries = [];
        for (const app of Gio.AppInfo.get_all()) {
            try {
                if (!app.should_show())
                    continue;

                const name = app.get_display_name() || app.get_name();
                if (!name)
                    continue;

                const keywordList = app.get_keywords() || [];
                const haystack = [
                    name,
                    app.get_name(),
                    app.get_executable() || '',
                    (app.get_description() || ''),
                    keywordList.join(' '),
                ].join(' ').toLowerCase();

                entries.push({
                    app,
                    name,
                    lowerName: name.toLowerCase(),
                    keywords: keywordList.map(keyword => keyword.toLowerCase()),
                    haystack,
                });
            } catch (error) {
                // Some AppInfo implementations can be incomplete; skip them.
            }
        }

        this._appCache = entries;
        return entries;
    }

    _searchApps(query) {
        if (!this._settings.get_boolean('enable-apps'))
            return [];

        const limit = this._settings.get_int('max-results');
        const matches = [];

        for (const entry of this._getAppCache()) {
            const score = Math.max(
                this._score(entry.haystack, entry.lowerName, query),
                this._keywordScore(entry.keywords, query));
            if (score > 0)
                matches.push({score, app: entry.app, name: entry.name});
        }

        matches.sort((a, b) => b.score - a.score);
        return matches.slice(0, limit)
            .map(match => this._makeAppResult(match.app, match.name));
    }

    _makeAppResult(app, name) {
        return {
            title: name,
            subtitle: _('Application'),
            icon: app.get_icon() || new Gio.ThemedIcon({
                name: 'application-x-executable-symbolic',
            }),
            activate: () => {
                try {
                    app.launch([], null);
                } catch (error) {
                    console.error(`${this.constructor.name}: ${error.message}`);
                }
            },
        };
    }

    _searchFiles(query, callback) {
        const token = ++this._fileSearchToken;
        const limit = this._settings.get_int('max-results');
        const configured = this._settings.get_strv('search-paths')
            .map(path => path.trim())
            .filter(Boolean);

        const maxDepth = this._settings.get_int('file-search-depth');
        let roots;
        if (configured.length > 0) {
            roots = configured.map(path => ({path, maxDepth}));
        } else {
            const home = GLib.get_home_dir();
            // Home root is shallow: direct files only. Standard folders get
            // the full depth so the scan does not walk all of $HOME.
            roots = [
                {path: home, maxDepth: 0},
                ...DEFAULT_FOLDERS.map(name => ({
                    path: GLib.build_filenamev([home, name]),
                    maxDepth,
                })),
            ];
        }

        const seenDirs = new Set();
        const queue = roots
            .filter(root => GLib.file_test(root.path, GLib.FileTest.IS_DIR))
            .map(root => ({
                file: Gio.File.new_for_path(root.path),
                depth: 0,
                maxDepth: root.maxDepth,
            }))
            .filter(entry => {
                const path = entry.file.get_path();
                if (!path || seenDirs.has(path))
                    return false;
                seenDirs.add(path);
                return true;
            });

        const found = [];
        const seenResults = new Set();
        const batchSize = 200;
        let current = null;

        const closeCurrent = () => {
            if (!current)
                return;
            try {
                current.enumerator.close(null);
            } catch (error) {
                // Folder may have vanished mid-search.
            }
            current = null;
        };
        this._fileSearchCleanup = closeCurrent;

        const finish = results => {
            if (token !== this._fileSearchToken)
                return;
            closeCurrent();
            this._fileSearchCleanup = null;
            this._fileSearchId = 0;
            callback(results);
        };

        const step = () => {
            if (token !== this._fileSearchToken) {
                closeCurrent();
                return GLib.SOURCE_REMOVE;
            }

            let processed = 0;
            while (processed < batchSize) {
                if (!current) {
                    const entry = queue.shift();
                    if (!entry) {
                        finish(found);
                        return GLib.SOURCE_REMOVE;
                    }

                    try {
                        current = {
                            file: entry.file,
                            depth: entry.depth,
                            maxDepth: entry.maxDepth,
                            enumerator: entry.file.enumerate_children(
                                'standard::name,standard::type,standard::content-type',
                                Gio.FileQueryInfoFlags.NONE,
                                null
                            ),
                        };
                    } catch (error) {
                        // Ignore unreadable folders.
                    }
                    continue;
                }

                let info;
                try {
                    info = current.enumerator.next_file(null);
                } catch (error) {
                    info = null;
                }

                if (info === null) {
                    closeCurrent();
                    continue;
                }

                processed++;
                const name = info.get_name();
                if (name.startsWith('.') || EXCLUDED_DIRS.has(name))
                    continue;

                const isDirectory = info.get_file_type() === Gio.FileType.DIRECTORY;
                const canDescend = isDirectory && current.depth < current.maxDepth;
                const matches = name.toLowerCase().includes(query);
                if (!canDescend && !matches)
                    continue;

                const child = current.file.get_child(name);
                const childPath = child.get_path() || child.get_uri();

                if (canDescend && childPath && !seenDirs.has(childPath)) {
                    seenDirs.add(childPath);
                    queue.push({
                        file: child,
                        depth: current.depth + 1,
                        maxDepth: current.maxDepth,
                    });
                }

                if (matches && childPath && !seenResults.has(childPath)) {
                    seenResults.add(childPath);
                    const contentType = info.get_content_type();
                    const icon = contentType
                        ? Gio.content_type_get_icon(contentType)
                        : new Gio.ThemedIcon({name: 'text-x-generic-symbolic'});

                    found.push({
                        title: name,
                        subtitle: childPath,
                        icon,
                        activate: () => this._launchUri(child.get_uri()),
                    });

                    if (found.length >= limit) {
                        finish(found);
                        return GLib.SOURCE_REMOVE;
                    }
                }
            }

            return GLib.SOURCE_CONTINUE;
        };

        this._fileSearchId = GLib.idle_add(GLib.PRIORITY_LOW, step);
    }

    _calculate(expression) {
        if (!this._settings.get_boolean('enable-calculator'))
            return null;

        const value = this._evaluate(expression);
        if (value === null)
            return null;

        return {
            title: value,
            subtitle: _('Result · click to copy'),
            icon: new Gio.ThemedIcon({name: 'accessories-calculator-symbolic'}),
            activate: () => {
                try {
                    St.Clipboard.get_default().set_text(
                        St.ClipboardType.CLIPBOARD, value);
                    Main.notify(_('Copied to clipboard'), value);
                } catch (error) {
                    console.error(`${this.constructor.name}: ${error.message}`);
                }
            },
        };
    }

    _searchSettings(query) {
        if (!this._settings.get_boolean('enable-settings'))
            return [];

        const terms = [
            'just search settings',
            'settings',
            'preferences',
            'prefs',
            'pengaturan',
            'preferensi',
        ];

        if (query.length < 2 || !terms.some(term => term.includes(query)))
            return [];

        return [{
            title: _('Just Search Settings'),
            subtitle: _('Open extension preferences'),
            icon: new Gio.ThemedIcon({name: 'emblem-system-symbolic'}),
            activate: () => this._openPreferences(),
        }];
    }

    _makeWebResult(query) {
        if (!this._settings.get_boolean('enable-web'))
            return null;

        const engines = this._webEngines;
        const engine = this._settings.get_string('web-engine');
        const template = engines[engine] || engines.duckduckgo;
        const url = template.replace('%s', encodeURIComponent(query));

        return {
            title: _('Search the web for “%s”').replace('%s', query),
            subtitle: engine in engines ? engine : 'duckduckgo',
            icon: new Gio.ThemedIcon({name: 'web-browser-symbolic'}),
            activate: () => this._launchUri(url),
        };
    }

    _render() {
        for (const row of this._rows)
            this._rowPool.push(row);
        this._results = [];
        this._rows = [];

        let child = this._resultsList.get_first_child();
        while (child) {
            const next = child.get_next_sibling();
            this._resultsList.remove_child(child);
            child = next;
        }

        const sections = [
            ['settings', _('Settings')],
            ['apps', _('Applications')],
            ['files', _('Files')],
            ['calc', _('Calculator')],
            ['web', _('Web')],
        ];

        for (const [sectionIndex, [key, label]] of sections.entries()) {
            const items = this._sections[key] || [];
            if (items.length === 0)
                continue;

            const sectionLabel = this._sectionLabelPool[sectionIndex] ||
                new St.Label({style_class: 'just-search-section'});
            this._sectionLabelPool[sectionIndex] = sectionLabel;
            sectionLabel.set_text(label);
            this._resultsList.add_child(sectionLabel);

            for (const item of items) {
                const index = this._results.length;
                this._results.push(item);

                const row = this._rowPool.pop() || this._createRow();
                this._bindRow(row, item, index);
                this._rows.push(row);
                this._resultsList.add_child(row);
            }
        }

        if (this._results.length === 0) {
            if (!this._emptyLabel)
                this._emptyLabel = new St.Label({style_class: 'just-search-empty'});
            this._emptyLabel.set_text(
                this._query ? _('No results') : _('Type to search…'));
            this._resultsList.add_child(this._emptyLabel);
        }

        this._selected = Math.min(this._selected, Math.max(0, this._results.length - 1));
        this._updateSelection();
    }

    _createRow() {
        const row = new St.BoxLayout({
            style_class: 'just-search-row',
            x_expand: true,
            reactive: true,
        });

        const icon = new St.Icon({
            icon_size: 20,
            style_class: 'just-search-row-icon',
        });

        const textBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'just-search-row-text',
            x_expand: true,
        });
        const title = new St.Label({
            style_class: 'just-search-row-title',
            x_expand: true,
        });
        const subtitle = new St.Label({
            style_class: 'just-search-row-subtitle',
            x_expand: true,
        });
        subtitle.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        subtitle.hide();

        textBox.add_child(title);
        textBox.add_child(subtitle);
        row.add_child(icon);
        row.add_child(textBox);

        row._icon = icon;
        row._title = title;
        row._subtitle = subtitle;
        row._index = 0;

        row.connect('notify::hover', widget => {
            if (!widget.hover)
                return;
            this._selected = widget._index;
            this._updateSelection();
        });

        row.connect('button-release-event', (actor, event) => {
            if (event.get_button() === Clutter.BUTTON_PRIMARY) {
                this._selected = actor._index;
                this._updateSelection();
                this._activateSelected();
            }
            return Clutter.EVENT_PROPAGATE;
        });

        return row;
    }

    _bindRow(row, item, index) {
        row._index = index;
        row._icon.set_gicon(item.icon);
        row._title.set_text(item.title);
        if (item.subtitle) {
            row._subtitle.set_text(item.subtitle);
            row._subtitle.show();
        } else {
            row._subtitle.set_text('');
            row._subtitle.hide();
        }
    }

    _updateSelection() {
        this._rows.forEach((row, index) => {
            if (index === this._selected)
                row.add_style_class_name('selected');
            else
                row.remove_style_class_name('selected');
        });
    }

    _moveSelection(delta) {
        if (this._results.length === 0)
            return;
        this._selected =
            (this._selected + delta + this._results.length) % this._results.length;
        this._updateSelection();
    }

    _activateSelected() {
        const item = this._results[this._selected];
        if (!item)
            return;

        this.close();
        item.activate();
    }
}
