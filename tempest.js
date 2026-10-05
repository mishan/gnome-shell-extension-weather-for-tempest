// SPDX-License-Identifier: GPL-2.0-or-later

// Shell-independent so it can be tested with plain gjs.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Soup from 'gi://Soup?version=3.0';

Gio._promisify(Soup.Session.prototype, 'send_and_read_async');

const API_URL = 'https://swd.weatherflow.com/swd/rest/better_forecast';

const UNITS = {
    imperial: {
        params: {units_temp: 'f', units_wind: 'mph', units_pressure: 'inhg', units_precip: 'in', units_distance: 'mi'},
        wind: 'mph',
        pressure: 'inHg',
        precip: 'in',
    },
    metric: {
        params: {units_temp: 'c', units_wind: 'kph', units_pressure: 'hpa', units_precip: 'mm', units_distance: 'km'},
        wind: 'km/h',
        pressure: 'hPa',
        precip: 'mm',
    },
};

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

export const iconName = icon => `${ICONS[icon] ?? 'weather-severe-alert'}-symbolic`;
export const round = value => Number.isFinite(value) ? Math.round(value) : '--';
export const temp = value => `${round(value)}°`;
export const upcomingHours = (hourly, count) => hourly.filter(hour => hour.time * 1000 > Date.now()).slice(0, count);

// A day lasts until the next one starts, which also handles DST days.
export const upcomingDays = (daily, count) =>
    daily.filter((day, i) => (daily[i + 1]?.day_start_local ?? Infinity) * 1000 > Date.now()).slice(0, count);

export class TempestClient extends GObject.Object {
    static {
        GObject.registerClass({Signals: {'changed': {}}}, this);
    }

    constructor(settings, apiUrl = API_URL) {
        super();

        this.data = null;
        this.units = null;
        this.error = null;
        this._settings = settings;
        this._apiUrl = apiUrl;
        this._session = new Soup.Session();
        this._cancellable = null;
        this._timeoutId = 0;

        // Unlike a failed fetch, these make the current data wrong, so drop it.
        const reset = () => {
            this._setResult(null, null, null);
            this._restartTimer();
            this.refresh();
        };
        this._settingsIds = [
            ...['station-id', 'token', 'units'].map(key => settings.connect(`changed::${key}`, reset)),
            settings.connect('changed::refresh-interval', () => this._restartTimer()),
        ];
        this._restartTimer();
        this.refresh();
    }

    get stationId() {
        return this._settings.get_string('station-id');
    }

    _restartTimer() {
        if (this._timeoutId)
            GLib.source_remove(this._timeoutId);
        this._timeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT,
            this._settings.get_uint('refresh-interval') * 60,
            () => {
                this.refresh();
                return GLib.SOURCE_CONTINUE;
            });
    }

    async refresh() {
        this._cancellable?.cancel();

        const token = this._settings.get_string('token');
        if (!this.stationId || !token) {
            this._setResult(null, null, 'Set your station ID and access token in the preferences.');
            return;
        }

        const cancellable = this._cancellable = new Gio.Cancellable();
        const units = UNITS[this._settings.get_string('units')];

        const message = Soup.Message.new_from_encoded_form('GET', this._apiUrl, Soup.form_encode_hash({
            station_id: this.stationId,
            token,
            ...units.params,
        }));

        try {
            const bytes = await this._session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, cancellable);
            // A newer refresh may have started after the response arrived but before this ran.
            if (cancellable.is_cancelled())
                return;
            if (message.get_status() !== Soup.Status.OK)
                throw new Error(`HTTP ${message.get_status()} ${message.get_reason_phrase()}`);

            const data = JSON.parse(new TextDecoder().decode(bytes.get_data()));
            if (!data.current_conditions || !data.forecast?.hourly || !data.forecast?.daily)
                throw new Error((data.status?.status_code && data.status.status_message) || 'Incomplete forecast in response');
            this._setResult(data, units, null);
        } catch (e) {
            // Keep the last good data through transient failures such as resume from suspend.
            if (!cancellable.is_cancelled())
                this._setResult(this.data, this.units, e.message);
        }
    }

    _setResult(data, units, error) {
        this.data = data;
        this.units = units;
        this.error = error;
        this.emit('changed');
    }

    destroy() {
        this._settingsIds.forEach(id => this._settings.disconnect(id));
        this._cancellable?.cancel();
        if (this._timeoutId)
            GLib.source_remove(this._timeoutId);
        this._timeoutId = 0;
    }
}
