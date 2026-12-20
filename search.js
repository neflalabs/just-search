import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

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

// gnome-control-center panel ids. Network/Bluetooth live in NM schemas, not
// org.gnome.*, so panels are matched directly instead of via schema keys.
const CONTROL_CENTER_PANELS = [
    ['applications', 'Applications'],
    ['background', 'Background'],
    ['bluetooth', 'Bluetooth'],
    ['color', 'Color'],
    ['datetime', 'Date & Time'],
    ['display', 'Display'],
    ['keyboard', 'Keyboard'],
    ['mouse', 'Mouse & Touchpad'],
    ['multitasking', 'Multitasking'],
    ['network', 'Network'],
    ['notifications', 'Notifications'],
    ['online-accounts', 'Online Accounts'],
    ['power', 'Power'],
    ['printers', 'Printers'],
    ['privacy', 'Privacy'],
    ['region', 'Region & Language'],
    ['search', 'Search'],
    ['sharing', 'Sharing'],
    ['sound', 'Sound'],
    ['universal-access', 'Accessibility'],
    ['users', 'Users'],
    ['wacom', 'Wacom Tablet'],
    ['wellbeing', 'Wellbeing'],
    ['wifi', 'Wi-Fi'],
    ['wwan', 'Mobile Network'],
];

const USER_DIRS = [
    GLib.UserDirectory.DIRECTORY_DESKTOP,
    GLib.UserDirectory.DIRECTORY_DOCUMENTS,
    GLib.UserDirectory.DIRECTORY_DOWNLOAD,
    GLib.UserDirectory.DIRECTORY_MUSIC,
    GLib.UserDirectory.DIRECTORY_PICTURES,
    GLib.UserDirectory.DIRECTORY_VIDEOS,
];

function getDefaultSearchRoots(maxDepth) {
    const home = GLib.get_home_dir();
    const paths = new Set();
    const roots = [{path: home, maxDepth: 0}];

    for (const dirType of USER_DIRS) {
        const dir = GLib.get_user_special_dir(dirType);
        if (dir && !paths.has(dir)) {
            paths.add(dir);
            roots.push({path: dir, maxDepth});
        }
    }
    return roots;
}

export default class SearchService {
    constructor(settings, evaluate, webEngines, openPreferences) {
        this._settings = settings;
        this._evaluate = evaluate;
        this._webEngines = webEngines;
        this._openPreferences = openPreferences;
        this._fileDebounceId = 0;
        this._fileSearchId = 0;
        this._fileSearchToken = 0;
        this._fileSearchCleanup = null;
        this._appCache = null;
        this._recentCache = null;
        this._settingsEntries = null;
        this._appMonitorId = Gio.AppInfoMonitor.get().connect('changed', () => {
            this._appCache = null;
        });

        // Enumerating schemas is only paid once; do it off the typing path.
        if (this._settings.get_boolean('enable-settings')) {
            GLib.idle_add(GLib.PRIORITY_LOW_IDLE, () => {
                this._getSettingsEntries();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    scheduleFileSearch(query, callback) {
        if (this._fileDebounceId)
            GLib.Source.remove(this._fileDebounceId);
        this._fileDebounceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 260, () => {
            this._fileDebounceId = 0;
            this.searchFiles(query, callback);
            return GLib.SOURCE_REMOVE;
        });
    }

    cancel() {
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

    _reveal(file) {
        const parent = file.get_parent();
        if (parent)
            this._launchUri(parent.get_uri());
    }

    suggestedApps() {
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

    recentFiles(callback) {
        if (!this._settings.get_boolean('enable-files')) {
            callback([]);
            return;
        }

        const limit = this._settings.get_int('max-results');
        const path = GLib.build_filenamev([
            GLib.get_home_dir(), '.local', 'share', 'recently-used.xbel',
        ]);
        const file = Gio.File.new_for_path(path);

        file.query_info_async(
            'time::modified',
            Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT,
            null,
            (src, res) => {
                let mtime = 0;
                try {
                    const info = src.query_info_finish(res);
                    mtime = info.get_attribute_uint64('time::modified');
                } catch (error) {
                    callback([]);
                    return;
                }

                if (this._recentCache?.mtime === mtime) {
                    callback(this._formatRecentFiles(this._recentCache.items, limit));
                    return;
                }

                file.load_contents_async(null, (fileSrc, fileRes) => {
                    let text;
                    try {
                        const [ok, contents] = fileSrc.load_contents_finish(fileRes);
                        if (!ok) {
                            callback([]);
                            return;
                        }
                        text = new TextDecoder().decode(contents);
                    } catch (error) {
                        callback([]);
                        return;
                    }

                    const items = [];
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
                    callback(this._formatRecentFiles(items, limit));
                });
            }
        );
    }

    _formatRecentFiles(items, limit) {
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
                    altActivate: () => this._reveal(file),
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

    searchApps(query) {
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
                    // Focus an existing window instead of starting a second copy.
                    const shellApp = app.get_id()
                        ? Shell.AppSystem.get_default().lookup_app(app.get_id())
                        : null;
                    const windows = shellApp?.get_windows() ?? [];
                    if (windows.length > 0)
                        Main.activateWindow(windows[0]);
                    else
                        app.launch([], null);
                } catch (error) {
                    console.error(`${this.constructor.name}: ${error.message}`);
                }
            },
            altActivate: () => {
                try {
                    app.launch([], null);
                } catch (error) {
                    console.error(`${this.constructor.name}: ${error.message}`);
                }
            },
        };
    }

    searchFiles(query, callback) {
        const token = ++this._fileSearchToken;
        const limit = this._settings.get_int('max-results');
        const configured = this._settings.get_strv('search-paths')
            .map(path => path.trim())
            .filter(Boolean);

        const maxDepth = this._settings.get_int('file-search-depth');
        const roots = configured.length > 0
            ? configured.map(path => ({path, maxDepth}))
            : getDefaultSearchRoots(maxDepth);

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
                        altActivate: () => this._reveal(child),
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

    calculate(expression) {
        if (!this._settings.get_boolean('enable-calculator'))
            return null;

        const value = this._evaluate(expression);
        if (value === null)
            return null;

        return {
            title: value,
            subtitle: _('Result'),
            icon: new Gio.ThemedIcon({name: 'accessories-calculator-symbolic'}),
        };
    }

    searchSettings(query) {
        if (!this._settings.get_boolean('enable-settings'))
            return [];

        const results = [];

        const terms = [
            _('Just Search Settings').toLowerCase(),
            _('Settings').toLowerCase(),
            _('Preferences').toLowerCase(),
            'just search',
            'settings',
            'prefs',
        ];

        if (query.length >= 2 && terms.some(term => term.includes(query))) {
            results.push({
                title: _('Just Search Settings'),
                subtitle: _('Open extension preferences'),
                icon: new Gio.ThemedIcon({name: 'emblem-system-symbolic'}),
                activate: () => this._openPreferences(),
            });
        }

        if (query.length >= 3) {
            // Keep this section short; it matches broad schema/key summaries.
            const limit = Math.min(3, this._settings.get_int('max-results'));
            const icon = new Gio.ThemedIcon({name: 'preferences-system-symbolic'});
            let added = 0;
            for (const entry of this._getSettingsEntries()) {
                if (!entry.haystack.includes(query))
                    continue;

                results.push({
                    title: entry.label,
                    subtitle: entry.panel ? 'gnome-control-center' : entry.id,
                    icon,
                    activate: () => this._openControlCenter(entry.panel),
                });

                if (++added >= limit)
                    break;
            }
        }

        return results;
    }

    _openControlCenter(panel = null) {
        try {
            const command = panel
                ? `gnome-control-center ${panel}`
                : 'gnome-control-center';
            GLib.spawn_command_line_async(command);
        } catch (error) {
            console.error(`${this.constructor.name}: ${error.message}`);
        }
    }

    _getSettingsEntries() {
        if (this._settingsEntries)
            return this._settingsEntries;

        const entries = CONTROL_CENTER_PANELS.map(([panel, label]) => ({
            id: `gnome-control-center ${panel}`,
            label,
            haystack: `${label} ${panel}`.toLowerCase(),
            panel,
        }));

        try {
            const source = Gio.SettingsSchemaSource.get_default();
            // list_schemas() returns two string arrays (non-relocatable, relocatable).
            for (const id of source.list_schemas(true).flat()) {
                if (!id.startsWith('org.gnome.'))
                    continue;

                const schema = source.lookup(id, true);
                if (!schema || !schema.get_path())
                    continue;

                const label = id.replace(/^org\.gnome\./, '').replace(/[.-]/g, ' ');
                const keys = schema.list_keys()
                    .map(key => schema.get_key(key).get_summary() || '')
                    .join(' ')
                    .toLowerCase();

                entries.push({id, label, haystack: `${label} ${keys}`, panel: null});
            }
        } catch (error) {
            console.error(`${this.constructor.name}: ${error.message}`);
        }

        this._settingsEntries = entries;
        return entries;
    }

    makeWebResult(query, engineOverride = null) {
        if (!this._settings.get_boolean('enable-web'))
            return null;

        const engines = this._webEngines;
        const engine = engineOverride || this._settings.get_string('web-engine');
        const template = engines[engine] || engines.duckduckgo;
        const url = template.replace('%s', encodeURIComponent(query));

        return {
            title: _('Search the web for “%s”').replace('%s', query),
            subtitle: engine in engines ? engine : 'duckduckgo',
            icon: new Gio.ThemedIcon({name: 'web-browser-symbolic'}),
            activate: () => this._launchUri(url),
        };
    }

    _score(haystack, primary, query) {
        if (primary.startsWith(query))
            return 100;

        // Higher weight if matching start of any word (e.g. "term" in "GNOME Terminal")
        const words = primary.split(/\s+/);
        if (words.some(word => word.startsWith(query)))
            return 90;

        if (primary.includes(query))
            return 70;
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

    destroy() {
        this.cancel();
        if (this._appMonitorId) {
            Gio.AppInfoMonitor.get().disconnect(this._appMonitorId);
            this._appMonitorId = 0;
        }
        this._appCache = null;
        this._recentCache = null;
    }
}
