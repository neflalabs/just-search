import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';

// ponytail: unversioned fallback for sessions with a cached extension.js.
import SearchService from './search.js';

export default class JustSearchDialog {
    constructor(settings, openPreferences, evaluate, webEngines, searchClass) {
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
        this._rowPool = [];
        this._sectionLabelPool = [];
        this._emptyLabel = null;
        const SearchClass = searchClass ?? SearchService;
        this._search = new SearchClass(
            settings, evaluate, webEngines, openPreferences);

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
            this._search.cancel();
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
        this._scroll = new St.ScrollView({
            style_class: 'just-search-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            x_expand: true,
            child: this._resultsList,
        });
        this._panel.add_child(this._scroll);

        const footer = new St.BoxLayout({style_class: 'just-search-footer'});
        footer.add_child(new St.Label({
            text: _('↑↓ navigate   ↵ open   ctrl+↵ more   ctrl+1…9 quick   esc close'),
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

            if (symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter) {
                this._activateSelected(true);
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
        this._search.cancel();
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
        this._search.destroy();
        this._search = null;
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

    _refresh() {
        this._query = this._entry.get_text().trim();
        this._selected = 0;
        this._sections = {settings: [], apps: [], files: [], calc: [], web: []};
        this._search.cancel();

        if (!this._query) {
            if (this._settings.get_boolean('show-suggestions')) {
                this._sections.apps = this._search.suggestedApps();
                this._search.recentFiles(recent => {
                    if (this._query)
                        return;
                    this._sections.files = recent;
                    this._render();
                });
            }
            this._render();
            return;
        }

        const query = this._query;
        const lower = query.toLowerCase();

        // "!g term" (or any known engine alias) narrows to one web search.
        const bang = this._parseBang(query);
        if (bang) {
            const web = this._search.makeWebResult(bang.term, bang.engine);
            if (web)
                this._sections.web = [web];
            this._render();
            return;
        }

        this._sections.settings = this._search.searchSettings(lower);
        this._sections.apps = this._search.searchApps(lower);

        const calculation = this._search.calculate(query);
        if (calculation)
            this._sections.calc = [calculation];

        const web = this._search.makeWebResult(query);
        if (web)
            this._sections.web = [web];

        this._render();

        // File scanning is much heavier than app/calc/web matching. Delay it
        // separately so fast typing cannot cancel and restart it mid-flight.
        if (this._settings.get_boolean('enable-files') && query.length >= 2) {
            this._search.scheduleFileSearch(lower, results => {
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
        }
    }

    _parseBang(text) {
        const match = /^!(\w+)\s+(\S.*)$/s.exec(text);
        if (!match)
            return null;

        const engines = {
            g: 'google', google: 'google',
            d: 'duckduckgo', ddg: 'duckduckgo', duckduckgo: 'duckduckgo',
            b: 'bing', bing: 'bing',
            br: 'brave', brave: 'brave',
        };
        const engine = engines[match[1].toLowerCase()];
        return engine ? {engine, term: match[2].trim()} : null;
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
            ['apps', _('Applications')],
            ['files', _('Files')],
            ['settings', _('Settings')],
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
        row._title.clutter_text.set_markup(this._titleMarkup(item.title));
        if (item.subtitle) {
            row._subtitle.set_text(item.subtitle);
            row._subtitle.show();
        } else {
            row._subtitle.set_text('');
            row._subtitle.hide();
        }
    }

    _titleMarkup(title) {
        const query = this._query.toLowerCase();
        const index = query.length >= 2 ? title.toLowerCase().indexOf(query) : -1;
        const escape = text => GLib.markup_escape_text(text, -1);

        if (index < 0)
            return escape(title);

        return escape(title.slice(0, index)) +
            `<b>${escape(title.slice(index, index + query.length))}</b>` +
            escape(title.slice(index + query.length));
    }

    _updateSelection() {
        let activeRow = null;
        this._rows.forEach((row, index) => {
            if (index === this._selected) {
                row.add_style_class_name('selected');
                activeRow = row;
            } else {
                row.remove_style_class_name('selected');
            }
        });
        if (activeRow && this._scroll) {
            // St.ScrollView lost get_vscroll_bar()/vscroll in newer Shells.
            const adjustment = this._scroll.get_vadjustment?.();
            if (adjustment) {
                const [, y] = activeRow.get_transformed_position();
                const [, scrollY] = this._scroll.get_transformed_position();
                const rowTop = y - scrollY + adjustment.value;
                const rowBottom = rowTop + activeRow.get_height();
                const viewHeight = this._scroll.get_height();

                if (rowTop < adjustment.value)
                    adjustment.value = rowTop;
                else if (rowBottom > adjustment.value + viewHeight)
                    adjustment.value = rowBottom - viewHeight;
            }
        }
    }

    _moveSelection(delta) {
        if (this._results.length === 0)
            return;
        this._selected =
            (this._selected + delta + this._results.length) % this._results.length;
        this._updateSelection();
    }

    _activateSelected(alternate = false) {
        const item = this._results[this._selected];
        if (!item)
            return;

        this.close();
        if (alternate && item.altActivate)
            item.altActivate();
        else if (item.activate)
            item.activate();
    }
}
