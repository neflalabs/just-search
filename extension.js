/*
 * Small loader with cache-busting.
 *
 * GNOME Shell caches ESM modules by URL, so editing main.js alone would not be
 * picked up until the Shell restarts. The VERSION file is part of the import
 * URL: bump it, then disable/enable the extension to load the new code.
 */
import GLib from 'gi://GLib';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

export default class JustSearchLoader extends Extension {
    enable() {
        this._enabled = true;

        let version = '1';
        try {
            const [ok, data] = this.dir.get_child('VERSION').load_contents(null);
            if (ok)
                version = new TextDecoder().decode(data).trim() || '1';
        } catch (error) {
            console.error(`${this.uuid}: ${error.message}`);
        }

        const query = encodeURIComponent(version);
        this._loadId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._loadId = 0;
            Promise.all([
                import(`./main.js?v=${query}`),
                import(`./calculator.js?v=${query}`),
                import(`./engines.js?v=${query}`),
                import(`./dialog.js?v=${query}`),
                import(`./search.js?v=${query}`),
            ]).then(([module, calculator, engines, dialog, search]) => {
                if (!this._enabled)
                    return;
                this._impl = new module.default(
                    this.metadata, calculator.evaluate, engines.WEB_ENGINES,
                    dialog.default, search.default);
                this._impl.enable();
            }).catch(error => {
                console.error(`${this.uuid}: ${error.message}`);
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    disable() {
        this._enabled = false;
        if (this._loadId) {
            GLib.Source.remove(this._loadId);
            this._loadId = 0;
        }
        this._impl?.disable();
        this._impl = null;
    }
}
