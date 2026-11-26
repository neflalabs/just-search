import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// ponytail: unversioned fallbacks keep a session with a cached extension.js
// working; remove once the Shell is always restarted after loader changes.
import {evaluate as fallbackEvaluate} from './calculator.js';
import {WEB_ENGINES as FALLBACK_WEB_ENGINES} from './engines.js';
import JustSearchDialog from './dialog.js';

export default class JustSearchExtension extends Extension {
    constructor(metadata, evaluate, webEngines, dialogClass, searchClass) {
        super(metadata);
        this._evaluate = evaluate ?? fallbackEvaluate;
        this._webEngines = webEngines ?? FALLBACK_WEB_ENGINES;
        this._dialogClass = dialogClass ?? JustSearchDialog;
        this._searchClass = searchClass;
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
        this._dialog = new this._dialogClass(
            this._settings,
            () => this.openPreferences(),
            this._evaluate,
            this._webEngines,
            this._searchClass);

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
