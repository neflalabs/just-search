import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {WEB_ENGINE_NAMES} from './engines.js';

// Keep raw strings here: gettext may only be called after the module has
// been loaded by an extension, not at module top level.
const THEMES = [
    {id: 'auto', name: 'Auto'},
    {id: 'light', name: 'Light'},
    {id: 'dark', name: 'Dark'},
];

// Brand names stay raw; IDs come from the shared engine table.
const ENGINES = Object.entries(WEB_ENGINE_NAMES).map(([id, name]) => ({id, name}));

export default class JustSearchPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings;
        window.set_default_size(620, 640);

        const page = new Adw.PreferencesPage();
        window.add(page);

        this._addGeneralGroup(page, settings);
        this._addSourcesGroup(page, settings);
        this._addSearchGroup(page, settings);
        this._addAboutGroup(page);
    }

    _addGeneralGroup(page, settings) {
        const group = new Adw.PreferencesGroup({
            title: _('General'),
            description: _('How the search dialog is opened.'),
        });
        page.add(group);

        const current = settings.get_strv('shortcut')[0] || '';
        const hint = _('Click “Change”, then press your key combination');

        const row = new Adw.ActionRow({
            title: _('Open shortcut'),
            subtitle: hint,
        });
        const label = new Gtk.ShortcutLabel({
            accelerator: current,
            valign: Gtk.Align.CENTER,
        });
        const button = new Gtk.Button({
            label: _('Change…'),
            valign: Gtk.Align.CENTER,
        });
        row.add_suffix(label);
        row.add_suffix(button);
        group.add(row);

        const modifierMask =
            Gdk.ModifierType.CONTROL_MASK |
            Gdk.ModifierType.SHIFT_MASK |
            Gdk.ModifierType.ALT_MASK |
            Gdk.ModifierType.SUPER_MASK |
            Gdk.ModifierType.HYPER_MASK |
            Gdk.ModifierType.META_MASK;

        let capturing = false;
        const reset = subtitle => {
            capturing = false;
            button.set_label(_('Change…'));
            button.remove_css_class('suggested-action');
            if (subtitle)
                row.set_subtitle(subtitle);
        };
        const save = accelerator => {
            settings.set_strv('shortcut', [accelerator]);
            label.set_accelerator(accelerator);
            manualEntry.set_text(accelerator);
            row.set_subtitle(_('Saved: %s').replace('%s', accelerator));
            reset();
        };

        const controller = new Gtk.EventControllerKey();
        controller.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
        controller.connect('key-pressed', (c, keyval, keycode, state) => {
            if (!capturing)
                return false;

            if (keyval === Gdk.KEY_Escape) {
                reset(hint);
                return true;
            }

            const name = Gdk.keyval_name(keyval) || '';
            if (/^(Control|Shift|Alt|Super|Hyper|Meta|Lock|Caps|ISO_)/.test(name)) {
                row.set_subtitle(_('Now press the main key…'));
                return true;
            }

            const modifiers = state & modifierMask;
            if (modifiers === 0) {
                row.set_subtitle(_('Use at least one modifier: Ctrl, Alt or Super.'));
                return true;
            }

            const accelerator = Gtk.accelerator_name(keyval, modifiers);
            const [valid] = Gtk.accelerator_parse(accelerator || '');
            if (valid && accelerator)
                save(accelerator);
            else
                row.set_subtitle(_('That combination is not valid. Try again.'));
            return true;
        });
        button.add_controller(controller);
        button.connect('clicked', () => {
            capturing = true;
            button.set_label(_('Press keys…'));
            button.add_css_class('suggested-action');
            row.set_subtitle(_('Press Ctrl, Alt or Super, then the key…'));
            button.grab_focus();
        });
        button.connect('notify::has-focus', () => {
            if (capturing && !button.has_focus)
                reset(hint);
        });

        // Manual fallback for combinations that cannot be captured reliably.
        const manualRow = new Adw.ActionRow({
            title: _('Or type an accelerator'),
            subtitle: _('Example: &lt;Ctrl&gt;&lt;Alt&gt;s'),
        });
        const manualEntry = new Gtk.Entry({
            text: current,
            width_chars: 24,
            valign: Gtk.Align.CENTER,
        });
        const apply = new Gtk.Button({
            label: _('Apply'),
            valign: Gtk.Align.CENTER,
        });
        apply.connect('clicked', () => {
            const text = manualEntry.get_text().trim();
            const [valid] = Gtk.accelerator_parse(text);
            if (valid && text)
                save(text);
            else
                row.set_subtitle(_('Invalid accelerator. Use a form like &lt;Ctrl&gt;&lt;Alt&gt;s.'));
        });
        manualRow.add_suffix(manualEntry);
        manualRow.add_suffix(apply);
        group.add(manualRow);

        const themeRow = new Adw.ComboRow({
            title: _('Appearance'),
            subtitle: _('Follow the Shell theme, or force light or dark'),
        });
        const themeModel = new Gtk.StringList();
        THEMES.forEach(theme => themeModel.append(_(theme.name)));
        themeRow.set_model(themeModel);
        const savedTheme = settings.get_string('theme');
        const themeIndex = THEMES.findIndex(theme => theme.id === savedTheme);
        themeRow.set_selected(themeIndex >= 0 ? themeIndex : 0);
        themeRow.connect('notify::selected', () => {
            const index = themeRow.get_selected();
            if (index >= 0 && index < THEMES.length)
                settings.set_string('theme', THEMES[index].id);
        });
        group.add(themeRow);

        this._addSwitch(group, settings, 'no-overview-at-startup',
            _('No overview at start-up'),
            _('Hide the Activities overview after login'));
    }

    _addSourcesGroup(page, settings) {
        const group = new Adw.PreferencesGroup({
            title: _('Result sources'),
            description: _('Choose what the search looks for.'),
        });
        page.add(group);

        this._addSwitch(group, settings, 'enable-apps',
            _('Applications'), _('Search installed applications'));
        this._addSwitch(group, settings, 'enable-files',
            _('Files'), _('Search files in your folders'));
        this._addSwitch(group, settings, 'enable-calculator',
            _('Calculator'), _('Evaluate arithmetic expressions'));
        this._addSwitch(group, settings, 'enable-web',
            _('Web search'), _('Search the internet with your browser'));
        this._addSwitch(group, settings, 'enable-settings',
            _('Settings result'), _('Offer a result that opens these preferences'));
        this._addSwitch(group, settings, 'show-suggestions',
            _('Empty-query suggestions'),
            _('Show most-used apps and recent files when the query is empty'));
    }

    _addSearchGroup(page, settings) {
        const group = new Adw.PreferencesGroup({
            title: _('Search behaviour'),
        });
        page.add(group);

        this._addSpinRow(group, settings, 'max-results',
            _('Maximum results'), _('Per result source'), 3, 20, 1, 1);
        this._addSpinRow(group, settings, 'search-delay',
            _('Typing delay'),
            _('Milliseconds to wait before refreshing results'), 0, 500, 10, 50);
        this._addSpinRow(group, settings, 'file-search-depth',
            _('File search depth'),
            _('Folder levels below each search root'), 1, 5, 1, 1);

        const engineRow = new Adw.ComboRow({
            title: _('Web search engine'),
            subtitle: _('Used by the web search result'),
        });
        const model = new Gtk.StringList();
        ENGINES.forEach(engine => model.append(engine.name));
        engineRow.set_model(model);

        const currentIndex = ENGINES.findIndex(
            engine => engine.id === settings.get_string('web-engine'));
        engineRow.set_selected(currentIndex >= 0 ? currentIndex : 0);
        engineRow.connect('notify::selected', () => {
            const index = engineRow.get_selected();
            if (index >= 0 && index < ENGINES.length)
                settings.set_string('web-engine', ENGINES[index].id);
        });
        group.add(engineRow);

        const pathsRow = new Adw.ActionRow({
            title: _('Additional search folders'),
            subtitle: _('Comma-separated. Empty uses Home and standard user folders (XDG).'),
        });
        const pathsEntry = new Gtk.Entry({
            text: settings.get_strv('search-paths').join(', '),
            hexpand: true,
            valign: Gtk.Align.CENTER,
            placeholder_text: _('/home/user/Projects, /srv/notes'),
        });
        const browseBtn = new Gtk.Button({
            icon_name: 'folder-open-symbolic',
            valign: Gtk.Align.CENTER,
            tooltip_text: _('Add folder…'),
        });
        browseBtn.connect('clicked', () => {
            const root = browseBtn.get_root();
            if (Gtk.FileDialog) {
                const dialog = new Gtk.FileDialog({
                    title: _('Select Search Folder'),
                });
                dialog.select_folder(root instanceof Gtk.Window ? root : null, null, (source, res) => {
                    try {
                        const folder = source.select_folder_finish(res);
                        const path = folder?.get_path();
                        if (path) {
                            const list = settings.get_strv('search-paths');
                            if (!list.includes(path)) {
                                list.push(path);
                                settings.set_strv('search-paths', list);
                                pathsEntry.set_text(list.join(', '));
                            }
                        }
                    } catch (e) {
                        // User cancelled
                    }
                });
            }
        });
        let pathsTimeoutId = 0;
        const savePaths = () => {
            const paths = pathsEntry.get_text()
                .split(',')
                .map(path => path.trim())
                .filter(Boolean);
            settings.set_strv('search-paths', paths);
        };
        const cancelPathsSave = () => {
            if (pathsTimeoutId) {
                GLib.Source.remove(pathsTimeoutId);
                pathsTimeoutId = 0;
            }
        };
        pathsEntry.connect('changed', () => {
            cancelPathsSave();
            pathsTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
                pathsTimeoutId = 0;
                savePaths();
                return GLib.SOURCE_REMOVE;
            });
        });
        pathsEntry.connect('activate', () => {
            cancelPathsSave();
            savePaths();
        });
        pathsEntry.connect('destroy', cancelPathsSave);
        pathsRow.add_suffix(pathsEntry);
        pathsRow.add_suffix(browseBtn);
        group.add(pathsRow);
    }

    _addAboutGroup(page) {
        const group = new Adw.PreferencesGroup({
            title: _('About'),
        });
        page.add(group);

        group.add(new Adw.ActionRow({
            title: _('Author'),
            subtitle: 'Nefla',
        }));

        const repoRow = new Adw.ActionRow({
            title: _('GitHub repository'),
            subtitle: 'github.com/neflalabs/just-search',
        });
        repoRow.add_suffix(new Gtk.LinkButton({
            uri: 'https://github.com/neflalabs/just-search',
            label: _('Open'),
            valign: Gtk.Align.CENTER,
        }));
        group.add(repoRow);

        const supportRow = new Adw.ActionRow({
            title: _('Support on Trakteer'),
            subtitle: 'trakteer.id/neflalabs',
        });
        supportRow.add_suffix(new Gtk.LinkButton({
            uri: 'https://trakteer.id/neflalabs',
            label: _('Open'),
            valign: Gtk.Align.CENTER,
        }));
        group.add(supportRow);
    }

    _addSwitch(group, settings, key, title, subtitle) {
        const row = new Adw.SwitchRow({title, subtitle});
        settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
        group.add(row);
    }

    _addSpinRow(group, settings, key, title, subtitle, lower, upper, step, page) {
        const row = new Adw.SpinRow({
            title,
            subtitle,
            adjustment: new Gtk.Adjustment({
                lower,
                upper,
                step_increment: step,
                page_increment: page,
            }),
        });
        settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
        group.add(row);
    }
}
