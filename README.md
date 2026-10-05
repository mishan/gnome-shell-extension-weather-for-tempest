# Weather for Tempest

[![CI](https://github.com/mishan/gnome-shell-extension-weather-for-tempest/actions/workflows/ci.yml/badge.svg)](https://github.com/mishan/gnome-shell-extension-weather-for-tempest/actions/workflows/ci.yml)

A GNOME Shell extension that shows current conditions and the forecast from
your own [Tempest](https://tempest.earth/) weather station.

- **Clock menu:** replaces the built-in weather section with your station's
  current temperature and conditions plus the hourly forecast. Clicking it
  opens your station page on tempestwx.com.
- **Top bar (optional):** current temperature with a menu showing wind,
  humidity, pressure trend, rain today, UV, lightning, the next six hours, and
  a seven-day forecast.

Requires GNOME Shell 51.

## Install

```sh
gnome-extensions pack --force --extra-source=tempest.js .
gnome-extensions install --force weather-for-tempest@nasledov.com.shell-extension.zip
```

On Wayland, log out and back in so the Shell picks up the new extension, then:

```sh
gnome-extensions enable weather-for-tempest@nasledov.com
gnome-extensions prefs weather-for-tempest@nasledov.com
```

## Configure

In the preferences, enter your station ID and a personal access token, created
at [tempestwx.com](https://tempestwx.com/) under Settings → Data
Authorizations. Press Enter after each to save it.

The token is stored in dconf, readable by any program running as your user.

## Development

The Shell caches extension code once loaded, so test changes in a nested
session instead of logging out:

```sh
dbus-run-session gnome-shell --devkit
```

To follow errors: `journalctl --user -f /usr/bin/gnome-shell`

`tempest.js` holds the code that doesn't depend on GNOME Shell so it can be
tested with plain gjs. Run the tests and linter with:

```sh
npm install
npm test
npm run lint
```

## License

GPL-2.0-or-later. Not affiliated with or endorsed by WeatherFlow-Tempest, Inc.
Tempest is a trademark of its owner.
