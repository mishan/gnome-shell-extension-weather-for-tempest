// SPDX-License-Identifier: GPL-2.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';
import System from 'system';

import {TempestClient, temp, upcomingDays, upcomingHours} from '../tempest.js';

const HOUR = 3600;
const now = Math.floor(Date.now() / 1000);
const tests = [];
const test = (name, fn) => tests.push({name, fn});

function assertEqual(actual, expected) {
    const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
    if (a !== e)
        throw new Error(`expected ${e}, got ${a}`);
}

const forecast = stationId => ({
    status: {status_code: 0, status_message: 'SUCCESS'},
    current_conditions: {air_temperature: 20, station: stationId},
    forecast: {hourly: [], daily: []},
});

// A local Soup server standing in for the Tempest API.
function startServer(handler) {
    const server = new Soup.Server();
    server.add_handler(null, (_server, msg) => {
        const respond = (status, body) => {
            msg.set_status(status, null);
            msg.set_response('application/json', Soup.MemoryUse.COPY,
                new TextEncoder().encode(JSON.stringify(body)));
        };
        handler(Soup.form_decode(msg.get_uri().get_query() ?? ''), respond, msg);
    });
    server.listen_local(0, Soup.ServerListenOptions.IPV4_ONLY);
    return {server, url: `${server.get_uris()[0].to_string()}better_forecast`};
}

function makeSettings(values) {
    const settings = new Gio.Settings({schema_id: 'org.gnome.shell.extensions.weather-for-tempest'});
    for (const key of settings.settings_schema.list_keys())
        settings.reset(key);
    for (const [key, value] of Object.entries(values))
        settings.set_string(key, value);
    return settings;
}

const nextChange = client => new Promise(resolve => {
    const id = client.connect('changed', () => {
        client.disconnect(id);
        resolve();
    });
});

async function withClient(values, handler, fn) {
    const {server, url} = startServer(handler);
    const client = new TempestClient(makeSettings(values), url);
    try {
        await fn(client);
    } finally {
        client.destroy();
        server.disconnect();
    }
}

const credentials = {'station-id': '1234', 'token': 'secret'};

test('temp rounds and marks missing values', () => {
    for (const [value, expected] of [[71.6, '72°'], [-3.5, '-3°'], [undefined, '--°'], [null, '--°']])
        assertEqual(temp(value), expected);
});

test('upcomingHours drops past hours and limits the count', () => {
    const hourly = [-2, -1, 1, 2, 3].map(h => ({time: now + h * HOUR}));
    assertEqual(upcomingHours(hourly, 2), hourly.slice(2, 4));
});

test('upcomingDays keeps a day until the next one starts', () => {
    for (const [name, starts, expectedFirst] of [
        ['drops yesterday', [-30, -6, 18], -6],
        ['keeps today on a 25-hour DST day', [-24.5, 0.5, 24.5], -24.5],
        ['keeps the last day', [-6], -6],
    ]) {
        const daily = starts.map(h => ({day_start_local: now + h * HOUR}));
        const first = upcomingDays(daily, 7)[0]?.day_start_local;
        if (first !== now + expectedFirst * HOUR)
            throw new Error(`${name}: wrong first day`);
    }
});

test('reports missing credentials without fetching', () => {
    let requests = 0;
    return withClient({}, () => requests++, client => {
        assertEqual([client.data, requests], [null, 0]);
        if (!client.error?.includes('station ID'))
            throw new Error(`unexpected error ${client.error}`);
    });
});

test('fetches with the configured station, token, and units', () => {
    let query;
    return withClient({...credentials, units: 'metric'}, (q, respond) => {
        query = q;
        respond(200, forecast(q.station_id));
    }, async client => {
        await nextChange(client);
        assertEqual([query.station_id, query.token, query.units_temp], ['1234', 'secret', 'c']);
        assertEqual([client.data.current_conditions.station, client.units.pressure, client.error], ['1234', 'hPa', null]);
    });
});

test('keeps the last good data when a later fetch fails', () => {
    let fail = false;
    return withClient(credentials, (q, respond) => respond(fail ? 503 : 200, forecast(q.station_id)), async client => {
        await nextChange(client);
        fail = true;
        client.refresh();
        await nextChange(client);
        assertEqual([client.data.current_conditions.station, client.error], ['1234', 'HTTP 503 Service Unavailable']);
    });
});

test('reports an incomplete response, using the API status message only for errors', async () => {
    for (const [status, expected] of [
        [{status_code: 0, status_message: 'SUCCESS'}, 'Incomplete forecast in response'],
        [{status_code: 401}, 'Incomplete forecast in response'],
        [{status_code: 404, status_message: 'NOT FOUND'}, 'NOT FOUND'],
    ]) {
        await withClient(credentials, (q, respond) => respond(200, {status}), async client => {
            await nextChange(client);
            assertEqual([client.data, client.error], [null, expected]);
        });
    }
});

test('changing the station drops old data and refetches', () => {
    return withClient(credentials, (q, respond) => respond(200, forecast(q.station_id)), async client => {
        await nextChange(client);
        const changes = [];
        client.connect('changed', () => changes.push(client.data?.current_conditions.station ?? null));
        const done = new Promise(resolve => client.connect('changed', () => changes.length === 2 && resolve()));
        client._settings.set_string('station-id', '999');
        await done;
        assertEqual(changes, [null, '999']);
    });
});

test('a newer refresh supersedes one still in flight', () => {
    let requests = 0;
    let releaseFirst;
    const held = new Promise(resolve => (releaseFirst = resolve));
    return withClient(credentials, (q, respond, msg) => {
        // Hold the first response so the second refresh overtakes it.
        if (++requests === 1) {
            msg.pause();
            respond(200, forecast('first'));
            releaseFirst(() => msg.unpause());
        } else {
            respond(200, forecast('second'));
        }
    }, async client => {
        const release = await held;
        const changes = [];
        client.connect('changed', () => changes.push([client.data?.current_conditions.station, client.error]));
        client.refresh();
        await nextChange(client);
        release();
        await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => resolve()));
        // Neither a cancellation error nor the late first response may surface.
        assertEqual([requests, changes], [2, [['second', null]]]);
    });
});

const loop = new GLib.MainLoop(null, false);
let failed = 0;
(async () => {
    for (const {name, fn} of tests) {
        try {
            await Promise.race([
                fn(),
                new Promise((_, reject) => GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 5,
                    () => reject(new Error('timed out')))),
            ]);
            print(`ok - ${name}`);
        } catch (e) {
            failed++;
            printerr(`not ok - ${name}\n    ${e.message}`);
        }
    }
    loop.quit();
})();
loop.run();
System.exit(failed ? 1 : 0);
