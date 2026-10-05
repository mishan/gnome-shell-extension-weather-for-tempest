// SPDX-License-Identifier: GPL-2.0-or-later

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import Soup from 'gi://Soup?version=3.0';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {formatTime as formatShellTime} from 'resource:///org/gnome/shell/misc/dateUtils.js';

Gio._promisify(Soup.Session.prototype, 'send_and_read_async');

const API_URL = 'https://swd.weatherflow.com/swd/rest/better_forecast';
const HOURS_SHOWN = 6;
const DATE_MENU_HOURS_SHOWN = 5;
const DAYS_SHOWN = 7;

const UNIT_PARAMS = {
    imperial: {units_temp: 'f', units_wind: 'mph', units_pressure: 'inhg', units_precip: 'in', units_distance: 'mi'},
    metric: {units_temp: 'c', units_wind: 'kph', units_pressure: 'hpa', units_precip: 'mm', units_distance: 'km'},
};

const UNIT_LABELS = {inhg: 'inHg', hpa: 'hPa', mb: 'mb', mmhg: 'mmHg'};

// Tempest icon names → Adwaita symbolic weather icons.
const ICONS = {
    'clear-day': 'weather-clear',
    'clear-night': 'weather-clear-night',
    'cloudy': 'weather-overcast',
    'foggy': 'weather-fog',
    'partly-cloudy-day': 'weather-few-clouds',
    'partly-cloudy-night': 'weather-few-clouds-night',
    'possibly-rainy-day': 'weather-showers-scattered',
    'possibly-rainy-night': 'weather-showers-scattered',
    'possibly-sleet-day': 'weather-showers-scattered',
    'possibly-sleet-night': 'weather-showers-scattered',
    'possibly-snow-day': 'weather-snow',
    'possibly-snow-night': 'weather-snow',
    'possibly-thunderstorm-day': 'weather-storm',
    'possibly-thunderstorm-night': 'weather-storm',
    'rainy': 'weather-showers',
    'sleet': 'weather-showers',
    'snow': 'weather-snow',
    'thunderstorm': 'weather-storm',
    'windy': 'weather-windy',
};

const iconName = icon => `${ICONS[icon] ?? 'weather-severe-alert'}-symbolic`;
const temp = value => `${Math.round(value)}°`;
const formatHour = unix => formatShellTime(new Date(unix * 1000), {timeOnly: true, ampm: false});

class TempestClient extends GObject.Object {
    static {
        GObject.registerClass({Signals: {'changed': {}}}, this);
    }

    constructor(settings) {
        super();

        this.data = null;
        this.error = null;
        this._settings = settings;
        this._session = new Soup.Session();
        this._cancellable = null;
        this._timeoutId = 0;

        const schedule = () => this._schedule();
        settings.connectObject(
            'changed::station-id', schedule,
            'changed::token', schedule,
            'changed::units', schedule,
            'changed::refresh-interval', schedule,
            this);
        this._schedule();
    }

    get stationId() {
        return this._settings.get_string('station-id');
    }

    _schedule() {
        if (this._timeoutId)
            GLib.source_remove(this._timeoutId);
        this._timeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT,
            this._settings.get_uint('refresh-interval') * 60,
            () => {
                this.refresh();
                return GLib.SOURCE_CONTINUE;
            });
        this.refresh();
    }

    async refresh() {
        const token = this._settings.get_string('token');
        if (!this.stationId || !token) {
            this._setResult(null, 'Set your station ID and access token in the preferences.');
            return;
        }

        this._cancellable?.cancel();
        const cancellable = this._cancellable = new Gio.Cancellable();

        const message = Soup.Message.new_from_encoded_form('GET', API_URL, Soup.form_encode_hash({
            station_id: this.stationId,
            token,
            ...UNIT_PARAMS[this._settings.get_string('units')],
        }));

        try {
            const bytes = await this._session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, cancellable);
            if (message.get_status() !== Soup.Status.OK)
                throw new Error(`HTTP ${message.get_status()} ${message.get_reason_phrase()}`);

            const data = JSON.parse(new TextDecoder().decode(bytes.get_data()));
            if (!data.current_conditions)
                throw new Error(data.status?.status_message ?? 'No current conditions in response');
            this._setResult(data, null);
        } catch (e) {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                this._setResult(null, e.message);
        }
    }

    _setResult(data, error) {
        this.data = data;
        this.error = error;
        this.emit('changed');
    }

    destroy() {
        this._settings.disconnectObject(this);
        this._cancellable?.cancel();
        if (this._timeoutId)
            GLib.source_remove(this._timeoutId);
        this._timeoutId = 0;
    }
}

// Mirrors the structure and style classes of the Shell's own WeatherSection
// in dateMenu.js so it is themed identically.
class TempestWeatherSection extends St.Button {
    static {
        GObject.registerClass(this);
    }

    constructor(client) {
        super({style_class: 'weather-button', can_focus: true, x_expand: true});

        this._client = client;

        const box = new St.BoxLayout({
            style_class: 'weather-box',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        this.child = box;

        const titleBox = new St.BoxLayout({style_class: 'weather-header-box'});
        const title = new St.Label({
            style_class: 'weather-header',
            text: 'Weather',
            x_align: Clutter.ActorAlign.START,
            x_expand: true,
            y_align: Clutter.ActorAlign.END,
        });
        titleBox.add_child(title);
        this.labelActor = title;

        this._current = new St.Label({
            style_class: 'weather-header location',
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.END,
        });
        titleBox.add_child(this._current);
        box.add_child(titleBox);

        const layout = new Clutter.GridLayout({orientation: Clutter.Orientation.VERTICAL});
        this._grid = new St.Widget({style_class: 'weather-grid', layout_manager: layout});
        layout.hookup_style(this._grid);
        box.add_child(this._grid);

        client.connectObject('changed', () => this._sync(), this);
        this._sync();
    }

    vfunc_clicked() {
        if (this._client.stationId)
            Gio.AppInfo.launch_default_for_uri(`https://tempestwx.com/station/${this._client.stationId}`, null);
        Main.overview.hide();
        Main.panel.closeCalendar();
    }

    _sync() {
        const layout = this._grid.layout_manager;
        this._grid.destroy_all_children();

        const {data, error} = this._client;
        if (!data) {
            this._current.text = '';
            layout.attach(new St.Label({text: error ?? 'Loading…'}), 0, 0, 1, 1);
            return;
        }

        const now = data.current_conditions;
        this._current.text = `${temp(now.air_temperature)} ${now.conditions}`;

        const hours = data.forecast.hourly.slice(0, DATE_MENU_HOURS_SHOWN);
        if (this._grid.text_direction === Clutter.TextDirection.RTL)
            hours.reverse();

        for (const [col, hour] of hours.entries()) {
            const time = new St.Label({
                style_class: 'weather-forecast-time',
                text: formatHour(hour.time),
                x_align: Clutter.ActorAlign.CENTER,
            });
            const icon = new St.Icon({
                style_class: 'weather-forecast-icon',
                icon_name: iconName(hour.icon),
                x_align: Clutter.ActorAlign.CENTER,
                x_expand: true,
            });
            // Leading space keeps columns aligned with negative temperatures.
            const prefix = Math.round(hour.air_temperature) >= 0 ? ' ' : '';
            const tempLabel = new St.Label({
                style_class: 'weather-forecast-temp',
                text: `${prefix}${temp(hour.air_temperature)}`,
                x_align: Clutter.ActorAlign.CENTER,
            });
            time.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            tempLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;

            layout.attach(time, col, 0, 1, 1);
            layout.attach(icon, col, 1, 1, 1);
            layout.attach(tempLabel, col, 2, 1, 1);
        }
    }
}

class TempestIndicator extends PanelMenu.Button {
    static {
        GObject.registerClass(this);
    }

    constructor(extension, client) {
        super(0.5, 'Weather for Tempest');

        this._extension = extension;
        this._client = client;

        const box = new St.BoxLayout();
        this._icon = new St.Icon({style_class: 'system-status-icon'});
        this._label = new St.Label({y_align: Clutter.ActorAlign.CENTER});
        box.add_child(this._icon);
        box.add_child(this._label);
        this.add_child(box);

        client.connectObject('changed', () => this._sync(), this);
        this._sync();
    }

    _sync() {
        const {data, error} = this._client;
        this.menu.removeAll();

        if (!data) {
            this._icon.icon_name = 'weather-severe-alert-symbolic';
            this._label.text = error ? '--' : '…';
            this.menu.addMenuItem(new PopupMenu.PopupMenuItem(error ?? 'Loading…', {reactive: false}));
            this._addFooter(null);
            return;
        }

        const {current_conditions: now, forecast, units} = data;
        this._icon.icon_name = iconName(now.icon);
        this._label.text = temp(now.air_temperature);

        this._addCurrent(now, units);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._addHourly(forecast.hourly.slice(0, HOURS_SHOWN));
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        for (const [i, day] of forecast.daily.slice(0, DAYS_SHOWN).entries()) {
            const name = i === 0 ? 'Today' : GLib.DateTime.new_from_unix_local(day.day_start_local).format('%a');
            this._addDay(day, name);
        }
        this._addFooter(now.time);
    }

    _addCurrent(now, units) {
        const item = new PopupMenu.PopupBaseMenuItem({reactive: false});
        item.add_child(new St.Icon({icon_name: iconName(now.icon), style_class: 'tempest-current-icon'}));

        const pressure = UNIT_LABELS[units.units_pressure] ?? units.units_pressure;
        const lines = [
            `${now.conditions}, feels like ${temp(now.feels_like)}`,
            `Wind ${Math.round(now.wind_avg)} ${units.units_wind} ${now.wind_direction_cardinal}, gusts ${Math.round(now.wind_gust)}`,
            `Humidity ${now.relative_humidity}%, dew point ${temp(now.dew_point)}`,
            `Pressure ${now.sea_level_pressure} ${pressure}, ${now.pressure_trend}`,
            `Rain today ${now.precip_accum_local_day} ${units.units_precip}, UV ${now.uv}`,
        ];
        if (now.lightning_strike_count_last_3hr > 0)
            lines.push(`Lightning: ${now.lightning_strike_count_last_3hr} strikes in 3 h, last ${now.lightning_strike_last_distance_msg}`);

        const text = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        text.add_child(new St.Label({text: temp(now.air_temperature), style_class: 'tempest-current-temp'}));
        text.add_child(new St.Label({text: lines.join('\n'), style_class: 'tempest-secondary'}));
        item.add_child(text);
        this.menu.addMenuItem(item);
    }

    _addHourly(hours) {
        const item = new PopupMenu.PopupBaseMenuItem({reactive: false});
        for (const hour of hours) {
            const column = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                style_class: 'tempest-hour',
                x_expand: true,
            });
            for (const child of [
                new St.Label({text: formatHour(hour.time), style_class: 'tempest-secondary'}),
                new St.Icon({icon_name: iconName(hour.icon), icon_size: 24}),
                new St.Label({text: temp(hour.air_temperature)}),
            ]) {
                child.x_align = Clutter.ActorAlign.CENTER;
                column.add_child(child);
            }
            item.add_child(column);
        }
        this.menu.addMenuItem(item);
    }

    _addDay(day, name) {
        const item = new PopupMenu.PopupBaseMenuItem({reactive: false});
        item.add_child(new St.Label({text: name, style_class: 'tempest-day-name'}));
        item.add_child(new St.Icon({icon_name: iconName(day.icon), style_class: 'popup-menu-icon'}));
        item.add_child(new St.Label({text: day.conditions, x_expand: true}));
        item.add_child(new St.Label({
            text: day.precip_probability ? `${day.precip_probability}%` : '',
            style_class: 'tempest-precip',
        }));
        item.add_child(new St.Label({
            text: `${temp(day.air_temp_high)} / ${temp(day.air_temp_low)}`,
            style_class: 'tempest-high-low',
        }));
        this.menu.addMenuItem(item);
    }

    _addFooter(observedAt) {
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem(
            observedAt ? `Observed ${formatHour(observedAt)}` : ''));
        this.menu.addAction('Refresh', () => this._client.refresh());
        this.menu.addAction('Preferences', () => this._extension.openPreferences());
    }
}

export default class WeatherForTempestExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._client = new TempestClient(this._settings);

        // Swap the Shell's GWeather-backed section in the clock menu for ours.
        const original = Main.panel.statusArea.dateMenu._weatherItem;
        this._weatherSection = new TempestWeatherSection(this._client);
        original.get_parent().replace_child(original, this._weatherSection);

        this._settings.connectObject('changed::show-indicator', () => this._syncIndicator(), this);
        this._syncIndicator();
    }

    _syncIndicator() {
        const show = this._settings.get_boolean('show-indicator');
        if (show && !this._indicator) {
            this._indicator = new TempestIndicator(this, this._client);
            Main.panel.addToStatusArea(this.uuid, this._indicator);
        } else if (!show) {
            this._indicator?.destroy();
            this._indicator = null;
        }
    }

    disable() {
        this._settings.disconnectObject(this);
        this._indicator?.destroy();
        this._indicator = null;

        const original = Main.panel.statusArea.dateMenu._weatherItem;
        this._weatherSection.get_parent().replace_child(this._weatherSection, original);
        this._weatherSection.destroy();
        this._weatherSection = null;

        this._client.destroy();
        this._client = null;
        this._settings = null;
    }
}
