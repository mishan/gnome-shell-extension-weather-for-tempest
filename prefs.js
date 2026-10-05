// SPDX-License-Identifier: GPL-2.0-or-later

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const UNIT_SYSTEMS = ['imperial', 'metric'];

export default class WeatherForTempestPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();

        const group = new Adw.PreferencesGroup({
            title: 'Station',
            description: 'Create a personal access token at tempestwx.com under Settings → Data Authorizations.',
        });

        // Apply on confirm so the extension doesn't refetch on every keystroke.
        const addEntry = (row, key) => {
            row.text = settings.get_string(key);
            row.connect('apply', () => settings.set_string(key, row.text.trim()));
            group.add(row);
        };
        addEntry(new Adw.EntryRow({title: 'Station ID', show_apply_button: true}), 'station-id');
        addEntry(new Adw.PasswordEntryRow({title: 'Access token', show_apply_button: true}), 'token');

        const units = new Adw.ComboRow({
            title: 'Units',
            model: Gtk.StringList.new(['Imperial', 'Metric']),
            selected: UNIT_SYSTEMS.indexOf(settings.get_string('units')),
        });
        units.connect('notify::selected', () => settings.set_string('units', UNIT_SYSTEMS[units.selected]));
        group.add(units);

        const interval = new Adw.SpinRow({
            title: 'Refresh interval',
            subtitle: 'Minutes',
            adjustment: new Gtk.Adjustment({lower: 1, upper: 60, step_increment: 1}),
        });
        settings.bind('refresh-interval', interval, 'value', Gio.SettingsBindFlags.DEFAULT);
        group.add(interval);

        const indicator = new Adw.SwitchRow({
            title: 'Show in top bar',
            subtitle: 'The clock menu shows the Tempest forecast either way',
        });
        settings.bind('show-indicator', indicator, 'active', Gio.SettingsBindFlags.DEFAULT);
        group.add(indicator);

        const page = new Adw.PreferencesPage();
        page.add(group);
        window.add(page);
    }
}
