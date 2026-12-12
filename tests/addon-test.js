// SPDX-License-Identifier: GPL-3.0-or-later
// The real add-on and the real tray in a separate, invisible GNOME Shell: pinned in the
// chosen corner, real key presses and real mouse clicks. Run through tests/addon.sh.

import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import System from 'system';

import {assertEqual, finish, requireMadeUpHome, test} from './lib.js';
import {addOnIsUpToDate, traySettings} from '../extension/app/preferences.js';
import {setSshHostOn} from '../extension/app/servers.js';

requireMadeUpHome();
// This test switches the add-on off and on: never run it against the real desktop.
if (GLib.getenv('DBUS_SYSTEM_BUS_ADDRESS') !== GLib.getenv('DBUS_SESSION_BUS_ADDRESS') ||
    !GLib.get_user_runtime_dir().startsWith('/var/tmp/')) {
    print('Refusing to run: use tests/addon.sh, which starts a private, invisible desktop.');
    System.exit(2);
}

const ADDON = 'screenshot-tray@zincoo.com';
const APP_ID = 'com.zincoo.ScreenshotTray';
const APP_PATH = '/com/zincoo/ScreenshotTray';
const MARGIN = 16;
const TEST_DIR = GLib.path_get_dirname(Gio.File.new_for_uri(import.meta.url).get_path());
const WORK = GLib.getenv('WORK');
const prefs = traySettings();

function pause(ms) {
    return new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    }));
}

async function until(what, check, seconds = 20) {
    for (let i = 0; i < seconds * 10; i++) {
        if (await check())
            return;
        await pause(100);
    }
    throw new Error(`waited ${seconds} s for: ${what}`);
}

function shellCall(path, iface, method, args, reply) {
    return Gio.DBus.session.call_sync(iface, path, iface, method, args,
        new GLib.VariantType(reply), Gio.DBusCallFlags.NONE, 10000, null).recursiveUnpack();
}

function addOnInfo() {
    const [info] = shellCall('/org/gnome/Shell/Extensions', 'org.gnome.Shell.Extensions', 'GetExtensionInfo',
        new GLib.Variant('(s)', [ADDON]), '(a{sv})');
    return info;
}

function setAddOn(on) {
    shellCall('/org/gnome/Shell/Extensions', 'org.gnome.Shell.Extensions', on ? 'EnableExtension' : 'DisableExtension',
        new GLib.Variant('(s)', [ADDON]), '(b)');
}

// Runs a line of code inside the invisible Shell, through the probe add-on.
function probe(code) {
    const [ok, result] = shellCall('/org/gnome/Shell', 'org.gnome.Shell', 'Eval',
        new GLib.Variant('(s)', [code]), '(bs)');
    if (!ok)
        throw new Error(`the Shell said: ${result}`);
    return result === '' ? undefined : JSON.parse(result);
}

function askTray(action) {
    Gio.DBusActionGroup.get(Gio.DBus.session, APP_ID, APP_PATH).activate_action(action, null);
    Gio.DBus.session.flush_sync(null);
}

const windows = () => probe('trayProbe.windows()');
const windowTitled = title => windows().find(window => window.title === title);
const trayWindow = () => windowTitled('Screenshot Tray');
const settingsWindow = () => windowTitled('Settings');

function savedCards() {
    try {
        const [, bytes] = GLib.file_get_contents(GLib.getenv('SCREENSHOT_TRAY_STATE'));
        return JSON.parse(new TextDecoder().decode(bytes)).cards.length;
    } catch {
        return 0;
    }
}

// As GNOME does: a new file appears in the Screenshots folder.
function takeScreenshot(number) {
    Gio.File.new_for_path(`${WORK}/pictures/shot-${number}.png`)
        .copy(Gio.File.new_for_path(`${GLib.getenv('SCREENSHOT_TRAY_DIR')}/shot-${number}.png`), Gio.FileCopyFlags.NONE, null, null);
}

function resetSettings() {
    prefs.list_keys().forEach(key => prefs.reset(key));
    Gio.Settings.sync();
}

async function emptyTray() {
    askTray('clear');
    await until('the tray to empty', () => savedCards() === 0);
    await until('the tray window to hide', () => !trayWindow());
}

async function closeSettings() {
    if (!settingsWindow())
        return;
    probe('trayProbe.press("Escape")');
    try {
        await until('Settings to close', () => !settingsWindow(), 4);
    } catch (e) {
        throw new Error(`${e.message}; windows: ${JSON.stringify(windows().map(window => [window.title, window.focused]))}`);
    }
}

function clickGear() {
    const tray = trayWindow();
    // One card and nothing closed: the gear is alone in the row above the card.
    probe(`trayProbe.moveTo(${tray.x + 14 + 14}, ${tray.y + 14 + 12})`);
    return pause(150).then(() => probe('trayProbe.click()'));
}

async function settingsInFront(how) {
    await until(`Settings to open (${how})`, () => settingsWindow(), 5);
    try {
        await until(`Settings to have the keyboard (${how})`, () => settingsWindow().focused, 4);
    } catch (e) {
        savePicture(`front-${how}`);
        throw new Error(`${e.message}; focus: ${JSON.stringify(windows().filter(window => window.focused).map(window => window.title))}; order: ${JSON.stringify(probe('trayProbe.onTop()'))}`);
    }
    const order = probe('trayProbe.onTop()').filter(title => title !== 'Screenshot Tray');
    assertEqual(order.at(-1), 'Settings');
}

// While looking into a failure: TRAY_TEST_PICTURES=folder tests/addon.sh saves the screen.
function savePicture(name) {
    const folder = GLib.getenv('TRAY_TEST_PICTURES');
    if (folder)
        probe(`trayProbe.saveScreen(${JSON.stringify(`${folder}/${name}.png`)})`);
}

function shortcut(key, accelerator) {
    prefs.set_strv(key, accelerator ? [accelerator] : []);
    Gio.Settings.sync();
}

// Like Settings › Displays › Scale, for TRAY_TEST_SCALE.
function setScale(scale) {
    const call = (method, args, reply) => Gio.DBus.session.call_sync('org.gnome.Mutter.DisplayConfig',
        '/org/gnome/Mutter/DisplayConfig', 'org.gnome.Mutter.DisplayConfig', method, args,
        reply ? new GLib.VariantType(reply) : null, Gio.DBusCallFlags.NONE, 10000, null);
    const [serial, monitors] = call('GetCurrentState', null, '(ua((ssss)a(siiddada{sv})a{sv})a(iiduba(ssss)a{sv})a{sv})').deepUnpack();
    const [[connector], modes] = monitors[0];
    const mode = modes.find(([, , , , , , props]) => props['is-current']?.deepUnpack()) ?? modes[0];
    const scales = mode[5];
    const nearest = scales.reduce((best, value) => Math.abs(value - scale) < Math.abs(best - scale) ? value : best);
    call('ApplyMonitorsConfig', new GLib.Variant('(uua(iiduba(ssa{sv}))a{sv})', [serial, 1,
        [[0, 0, nearest, 0, true, [[connector, mode[0], {}]]]], {'layout-mode': new GLib.Variant('u', 1)}]), null);
    return nearest;
}

test('the add-on loads at login with no error, at the version the app asks for', async () => {
    const scale = Number(GLib.getenv('TRAY_TEST_SCALE') ?? '1');
    if (scale !== 1) {
        let applied = 0;
        await until('the display settings to accept a scale', () => {
            try {
                applied = setScale(scale);
                return true;
            } catch {
                return false;
            }
        }, 60);
        print(`      screen scale set to ${applied}`);
    }
    await until('the add-on to be running', () => addOnInfo().state === 1, 60);
    const info = addOnInfo();
    assertEqual([info.version, info.error ?? ''], [2, '']);
    await until('the probe to be ready', () => {
        try {
            return probe('trayProbe.ready()') === true;
        } catch {
            return false;
        }
    }, 60);
    probe('trayProbe.leaveOverview()');
    await until('the overview to close', () => probe('trayProbe.inOverview()') === false);
    await until('the tray to be on the bus', () => {
        const [owned] = Gio.DBus.session.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
            'NameHasOwner', new GLib.Variant('(s)', [APP_ID]), new GLib.VariantType('(b)'), Gio.DBusCallFlags.NONE, 3000, null).recursiveUnpack();
        return owned;
    }, 30);
});
test('the app can tell the running add-on is up to date', async () => {
    assertEqual(await addOnIsUpToDate(), true);
});
test('a new screenshot in the folder makes the tray appear, with its gear', async () => {
    resetSettings();
    setSshHostOn('build-box', true);    // cards pick up the list when they appear
    await pause(1500);                  // the tray starts watching just after it's on the bus
    takeScreenshot(1);
    await until('the tray window', () => trayWindow());
    await until('the tray in place', () => trayWindow().x === trayWindow().areaX + MARGIN);
    assertEqual([savedCards(), trayWindow().focused], [1, false]);
});
test('a real click on the gear opens Settings, and it gets the keyboard', async () => {
    await pause(500);
    savePicture('tray-with-gear');
    await clickGear();
    await settingsInFront('gear, nothing else open');
    savePicture('settings-from-gear');
    await closeSettings();
    assertEqual(savedCards(), 1);
});
let otherApp = null;
test('with another app in front, the gear still brings Settings to the front', async () => {
    otherApp = Gio.Subprocess.new(['gjs', '-m', `${TEST_DIR}/addon-other-app.js`], Gio.SubprocessFlags.NONE);
    await until('the other app', () => windowTitled('Other app')?.focused);
    await clickGear();
    await settingsInFront('gear over another app');
    await closeSettings();
});
test('with another app in front, a shortcut brings Settings to the front', async () => {
    shortcut('shortcut-settings', 'F6');
    await pause(500);
    probe('trayProbe.focus("Other app")');
    await until('the other app in front', () => windowTitled('Other app').focused);
    probe('trayProbe.press("F6")');
    await settingsInFront('shortcut over another app');
});
test('Settings left open behind another app comes back to the front with the shortcut', async () => {
    probe('trayProbe.focus("Other app")');
    await until('the other app in front', () => windowTitled('Other app').focused);
    probe('trayProbe.press("F6")');
    await settingsInFront('shortcut, already open');
    assertEqual(probe('trayProbe.notices()').filter(title => title.includes('ready')), []);
});
test('Settings beside another app, not covered by it, also gets the keyboard', async () => {
    probe('trayProbe.place("Other app", 0, 40, 300, 300)');
    await pause(400);
    const beside = [windowTitled('Other app'), settingsWindow()];
    assertEqual(beside[0].x + beside[0].width <= beside[1].x, true);
    probe('trayProbe.focus("Other app")');
    await until('the other app in front', () => windowTitled('Other app').focused);
    probe('trayProbe.press("F6")');
    await settingsInFront('shortcut, beside another app');
    probe('trayProbe.place("Other app", 0, 40, 1100, 700)');
    await pause(300);
});
test('Settings left open behind another app comes back to the front with the gear', async () => {
    probe('trayProbe.focus("Other app")');
    await until('the other app in front', () => windowTitled('Other app').focused);
    await clickGear();
    await settingsInFront('gear, already open');
});
test('Settings left open behind another app comes back to the front from the app icon menu', async () => {
    probe('trayProbe.focus("Other app")');
    await until('the other app in front', () => windowTitled('Other app').focused);
    probe('trayProbe.openFromAppIconMenu()');
    await settingsInFront('app icon menu, already open');
    await pause(200);
    await closeSettings();
    shortcut('shortcut-settings', '');
    otherApp.force_exit();
    await until('the other app to go', () => !windowTitled('Other app'));
});
test('a real click on a card\'s server button sends the picture', async () => {
    savePicture('before-server-button');
    const tray = trayWindow();
    const cardCentre = tray.x + 14 + (tray.width - 28) / 2;
    const cardBottom = tray.y + tray.height - 14;
    probe(`trayProbe.moveTo(${cardCentre}, ${cardBottom - 40})`);
    await pause(300);
    // Copy, Open and Send, 30 wide with 8 between, centred: Send is the last.
    probe(`trayProbe.moveTo(${cardCentre + 38}, ${cardBottom - 6 - 15})`);
    await pause(300);
    probe('trayProbe.click()');
    const stdin = `${WORK}/ssh.log.stdin`;
    savePicture('after-server-button');
    await until('the picture to reach ssh', () => GLib.file_test(stdin, GLib.FileTest.EXISTS), 10);
    await pause(300);
    const [, sent] = GLib.file_get_contents(stdin);
    const [, original] = GLib.file_get_contents(`${WORK}/pictures/shot-1.png`);
    assertEqual([sent.length, GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, sent)],
        [original.length, GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, original)]);
    const [, args] = GLib.file_get_contents(`${WORK}/ssh.log`);
    assertEqual(new TextDecoder().decode(args).includes('build-box'), true);
    // The path on the server is now on the clipboard, ready to paste there.
    await until('the path on the clipboard', () => {
        probe('trayProbe.readClipboard()');
        return probe('trayProbe.clipboard') === GLib.getenv('FAKE_SSH_OUTPUT');
    }, 5);
    setSshHostOn('build-box', false);
    probe('trayProbe.moveTo(640, 100)');
    await pause(200);
});
// Where things are on the one card: the tray shows a single 220×110 card under the gear.
function oneCard() {
    const tray = trayWindow();
    const right = tray.x + tray.width - 14;
    const bottom = tray.y + tray.height - 14;
    return {centreX: right - (tray.width - 28) / 2, centreY: bottom - 55, closeX: right - 6 - 15, closeY: bottom - 110 + 6 + 15};
}

async function startDropApp() {
    await until('an earlier drop app to be gone', () => !windowTitled('Drop app'));
    GLib.unlink(`${WORK}/dropped.txt`);
    const dropApp = Gio.Subprocess.new(['gjs', '-m', `${TEST_DIR}/addon-drop-app.js`], Gio.SubprocessFlags.NONE);
    await until('the drop app', () => windowTitled('Drop app'));
    probe('trayProbe.place("Drop app", 600, 150, 500, 400)');
    await pause(500);
    return dropApp;
}

async function dragCardToDropApp() {
    const card = oneCard();
    const target = windowTitled('Drop app');
    probe(`trayProbe.moveTo(${card.centreX - 20}, ${card.centreY})`);   // a hand moves onto the card first
    await pause(300);
    probe(`trayProbe.drag(${card.centreX}, ${card.centreY}, ${target.x + 250}, ${target.y + 200})`);
    await until('the drop app to get the file', () => GLib.file_test(`${WORK}/dropped.txt`, GLib.FileTest.EXISTS), 8);
    const [, dropped] = GLib.file_get_contents(`${WORK}/dropped.txt`);
    return new TextDecoder().decode(dropped).trim();
}

test('a real drag of a card into another app hands it the file, and the card leaves', async () => {
    const dropApp = await startDropApp();
    try {
        assertEqual(await dragCardToDropApp(), `${GLib.getenv('SCREENSHOT_TRAY_DIR')}/shot-1.png`);
        await until('the card to leave', () => savedCards() === 0, 5);
    } finally {
        savePicture('after-drag');
        dropApp.force_exit();
        askTray('restore-last');
        await until('the card back', () => savedCards() === 1);
    }
});
test('with Settings open, a card\'s ✕ still works', async () => {
    await until('the tray window', () => trayWindow());
    await clickGear();
    await settingsInFront('gear, before the card');
    const card = oneCard();
    probe(`trayProbe.moveTo(${card.centreX}, ${card.centreY})`);
    await pause(300);
    probe(`trayProbe.moveTo(${card.closeX}, ${card.closeY})`);
    await pause(300);
    savePicture('settings-open-close-button');
    probe('trayProbe.click()');
    try {
        await until('the card to leave', () => savedCards() === 0, 5);
    } finally {
        askTray('restore-last');
        await until('the card back', () => savedCards() === 1);
        await closeSettings();
    }
});
test('with Settings open, a real drag still works', async () => {
    await until('the tray window', () => trayWindow());
    await clickGear();
    await settingsInFront('gear, before the drag');
    const dropApp = await startDropApp();
    try {
        assertEqual(await dragCardToDropApp(), `${GLib.getenv('SCREENSHOT_TRAY_DIR')}/shot-1.png`);
    } finally {
        savePicture('settings-open-after-drag');
        dropApp.force_exit();
        askTray('restore-last');
        await until('the card back', () => savedCards() === 1);
        if (settingsWindow()) {
            probe('trayProbe.focus("Settings")');
            await pause(300);
            await closeSettings();
        }
    }
});
test('a card that was brought back can be dragged right away', async () => {
    askTray('clear');
    await until('the tray to empty', () => savedCards() === 0);
    askTray('restore-last');
    await until('the card back', () => savedCards() === 1);
    const dropApp = await startDropApp();
    try {
        assertEqual(await dragCardToDropApp(), `${GLib.getenv('SCREENSHOT_TRAY_DIR')}/shot-1.png`);
    } finally {
        savePicture('brought-back-after-drag');
        dropApp.force_exit();
        if (savedCards() === 0) {
            askTray('restore-last');
            await until('the card back', () => savedCards() === 1);
        }
    }
});
test('with a question open in Settings, the cards still work', async () => {
    await until('the tray window', () => trayWindow());
    await clickGear();
    await settingsInFront('gear, before the question');
    await pause(400);
    const win = settingsWindow();
    probe(`trayProbe.moveTo(${win.x + 443}, ${win.y + 22})`);   // the Shortcuts tab
    await pause(150);
    probe('trayProbe.click()');
    await pause(500);
    probe(`trayProbe.moveTo(${win.x + 200}, ${win.y + 397})`);  // a row: its question opens
    await pause(150);
    probe('trayProbe.click()');
    await pause(600);
    savePicture('question-open');
    let dropApp = null;
    try {
        dropApp = await startDropApp();
        assertEqual(await dragCardToDropApp(), `${GLib.getenv('SCREENSHOT_TRAY_DIR')}/shot-1.png`);
        dropApp.force_exit();
        dropApp = null;
        await until('the card to leave after the drag', () => savedCards() === 0, 5);
        askTray('restore-last');
        await until('the card back', () => savedCards() === 1);
        await pause(800);
        const card = oneCard();
        probe(`trayProbe.moveTo(${card.centreX}, ${card.centreY})`);
        await pause(300);
        probe(`trayProbe.moveTo(${card.closeX}, ${card.closeY})`);
        await pause(300);
        probe('trayProbe.click()');
        await until('the card to leave after its ✕', () => savedCards() === 0, 5);
        askTray('restore-last');            // brought back while the question is still open
        await until('the card back', () => savedCards() === 1);
        dropApp = await startDropApp();
        assertEqual(await dragCardToDropApp(), `${GLib.getenv('SCREENSHOT_TRAY_DIR')}/shot-1.png`);
    } finally {
        savePicture('question-open-after-click');
        dropApp?.force_exit();
        if (savedCards() === 0) {
            askTray('restore-last');
            await until('the card back', () => savedCards() === 1);
        }
        probe(`trayProbe.moveTo(${win.x + 236}, ${win.y + 377})`);   // the question's Cancel
        await pause(150);
        probe('trayProbe.click()');
        await pause(400);
        probe('trayProbe.focus("Settings")');
        await pause(300);
        await closeSettings();
    }
});
// Chromium (Chrome, and VS Code, which is built on it) takes drops its own way.
const CHROME = GLib.find_program_in_path('google-chrome');

async function startChrome() {
    await until('an earlier Chrome to be gone', () => !windows().some(window => window.title?.startsWith('Chrome drop') || window.title?.startsWith('dropped:')));
    const page = `${WORK}/drop.html`;
    GLib.file_set_contents(page, '<title>Chrome drop</title><body style="height:100vh;margin:0" ' +
        'ondragover="event.preventDefault()" ondrop="event.preventDefault(); document.title = ' +
        "'dropped: ' + ([...event.dataTransfer.files].map(file => file.name).join(',') || " +
        "event.dataTransfer.getData('text/uri-list') || 'nothing')\">Drop here</body>");
    const chrome = Gio.Subprocess.new([CHROME, '--ozone-platform=wayland', '--no-sandbox', '--no-first-run',
        '--disable-gpu', `--user-data-dir=${WORK}/chrome`, `--app=file://${page}`], Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
    await until('Chrome', () => windowTitled('Chrome drop'), 40);
    probe('trayProbe.place("Chrome drop", 970, 100, 300, 400)');   // beside Settings, not under it
    await pause(800);
    return chrome;
}

async function dragCardToChrome() {
    const card = oneCard();
    const target = windowTitled('Chrome drop');
    probe(`trayProbe.moveTo(${card.centreX - 20}, ${card.centreY})`);
    await pause(300);
    probe(`trayProbe.drag(${card.centreX}, ${card.centreY}, ${target.x + target.width / 2}, ${target.y + target.height / 2})`);
    let dropped = '';
    try {
        await until('Chrome to get the drop', () => {
            dropped = windows().find(window => window.title?.startsWith('dropped:'))?.title ?? '';
            return dropped !== '';
        }, 8);
    } catch (e) {
        savePicture('chrome-drop-failed');
        throw e;
    }
    return dropped;
}

if (CHROME) {
    test('a drag into Chrome works, with Settings closed and with a question open', async () => {
        await until('the tray window', () => trayWindow());
        let chrome = await startChrome();
        try {
            const dropped = await dragCardToChrome();
            assertEqual([dropped, dropped.includes('shot-1.png')], [dropped, true]);
        } finally {
            chrome.force_exit();
        }
        if (savedCards() === 0) {
            askTray('restore-last');
            await until('the card back', () => savedCards() === 1);
        }
        await clickGear();
        await settingsInFront('gear, before the Chrome drop');
        await pause(400);
        const win = settingsWindow();
        probe(`trayProbe.moveTo(${win.x + 443}, ${win.y + 22})`);   // the Shortcuts tab
        await pause(150);
        probe('trayProbe.click()');
        await pause(500);
        probe(`trayProbe.moveTo(${win.x + 200}, ${win.y + 397})`);  // a row: its question opens
        await pause(150);
        probe('trayProbe.click()');
        await pause(600);
        chrome = await startChrome();
        try {
            savePicture('chrome-question-open');
            const dropped = await dragCardToChrome();
            assertEqual([dropped, dropped.includes('shot-1.png')], [dropped, true]);
        } finally {
            chrome.force_exit();
            if (savedCards() === 0) {
                askTray('restore-last');
                await until('the card back', () => savedCards() === 1);
            }
            probe(`trayProbe.moveTo(${win.x + 236}, ${win.y + 377})`);   // the question's Cancel
            await pause(150);
            probe('trayProbe.click()');
            await pause(400);
            probe('trayProbe.focus("Settings")');
            await pause(300);
            await closeSettings();
        }
    });
}
// The top-bar menu: a real click on the tray's icon, then on one of the menu's items.
async function openTopBarMenu() {
    const icon = probe('trayProbe.topBarIcon()');
    probe(`trayProbe.moveTo(${icon.x}, ${icon.y})`);
    await pause(150);
    probe('trayProbe.click()');
    await until('the top-bar menu to open', () => probe('trayProbe.menuBox()'), 5);
    await pause(200);
}

function menuItem(label) {
    const item = probe('trayProbe.menuItems()').find(entry => entry.label === label);
    if (!item)
        throw new Error(`no "${label}" in the top-bar menu`);
    return item;
}

async function clickMenuItem(label) {
    const item = menuItem(label);
    probe(`trayProbe.moveTo(${item.x}, ${item.y})`);
    await pause(150);
    probe('trayProbe.click()');
}

async function menuClosed() {
    await until('the top-bar menu to close', () => !probe('trayProbe.menuBox()'), 5);
}

// After a menu test, also a failed one: nothing of the menu or GNOME's tool stays open to
// catch the next test's keys and clicks.
async function menuTest(fn) {
    try {
        await fn();
    } finally {
        if (probe('trayProbe.menuBox()') || probe('trayProbe.screenshotToolOpen()')) {
            probe('trayProbe.press("Escape")');
            await pause(500);
        }
    }
}

// The pictures GNOME has saved so far in its own Screenshots folder.
function gnomeShots() {
    const folder = Gio.File.new_for_path(probe('trayProbe.screenshotsFolder()'));
    if (!folder.query_exists(null))
        return [];
    return [...folder.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null)]
        .map(info => info.get_name()).filter(name => name.endsWith('.png'));
}

async function loadPicture(path, what) {
    let picture = null;
    await until(what, () => {
        try {
            picture = GdkPixbuf.Pixbuf.new_from_file(path);
            return true;
        } catch {
            return false;
        }
    }, 8);
    return picture;
}

async function newGnomeShot(before) {
    let name = null;
    await until('GNOME to save a new screenshot', () => (name = gnomeShots().find(shot => !before.includes(shot))), 8);
    return loadPicture(GLib.build_filenamev([probe('trayProbe.screenshotsFolder()'), name]), 'the new screenshot to load');
}

function screenNow(name) {
    const path = `${WORK}/${name}.png`;
    probe(`trayProbe.saveScreen(${JSON.stringify(path)})`);
    return loadPicture(path, `the picture ${name}`);
}

// The red, green and blue of a 5×5 patch of a picture.
function patch(picture, x, y) {
    const part = picture.new_subpixbuf(x, y, 5, 5).copy();
    const [bytes, channels, stride] = [part.get_pixels(), part.get_n_channels(), part.get_rowstride()];
    const values = [];
    for (let row = 0; row < 5; row++) {
        for (let column = 0; column < 5; column++)
            values.push(...bytes.slice(row * stride + column * channels, row * stride + column * channels + 3));
    }
    return values;
}

const difference = (one, other) => Math.max(...one.map((value, i) => Math.abs(value - other[i])));
const testScale = () => Number(GLib.getenv('TRAY_TEST_SCALE') ?? '1');

const gnomeKeys = new Gio.Settings({schema_id: 'org.gnome.shell.keybindings'});
const SCREENSHOT_KEYS = ['show-screenshot-ui', 'screenshot', 'screenshot-window'];

// Changes GNOME's own shortcuts, as GNOME Settings would, and waits until the Shell has them.
async function setGnomeKeys(keys) {
    for (const [name, value] of Object.entries(keys)) {
        if (value)
            gnomeKeys.set_strv(name, value);
        else
            gnomeKeys.reset(name);
    }
    Gio.Settings.sync();
    for (const name of Object.keys(keys)) {
        await until(`the Shell to see the new ${name} key`,
            () => JSON.stringify(probe(`trayProbe.gnomeKey("${name}")`)) === JSON.stringify(gnomeKeys.get_strv(name)), 5);
    }
}

// The menu's first four entries: [name, keys] for an item, 'separator' for a line.
const firstMenuEntries = () => probe('trayProbe.menuItems()').slice(0, 4)
    .map(item => item.separator ? 'separator' : [item.label, item.keys]);

test('the screenshot items come first, with the keys GNOME uses, also after a change', () => menuTest(async () => {
    try {
        await setGnomeKeys({'show-screenshot-ui': ['<Shift>greater'], 'screenshot': ['<Shift>Print'], 'screenshot-window': ['<Alt>Print']});
        await openTopBarMenu();
        assertEqual(firstMenuEntries(), [['Open the screenshot tool', 'Shift + >'], ['Whole screen', 'Shift + Print'],
            ['Current window', 'Alt + Print'], 'separator']);
        probe('trayProbe.press("Escape")');
        await menuClosed();
        await setGnomeKeys({'screenshot': [], 'screenshot-window': ['<Control><Super>w']});
        await openTopBarMenu();
        assertEqual(firstMenuEntries().slice(1, 3), [['Whole screen', ''], ['Current window', 'Ctrl + Super + W']]);
    } finally {
        await setGnomeKeys(Object.fromEntries(SCREENSHOT_KEYS.map(name => [name, null])));
    }
}));
test('in the top-bar menu, each item\'s keys stand well apart from its name', () => menuTest(async () => {
    await openTopBarMenu();
    // Logical pixels, on the widest row too, where the menu leaves no room to spare.
    const gaps = probe('trayProbe.menuItems()').filter(item => item.gap !== null).map(item => Math.round(item.gap));
    if (gaps.length !== 3 || gaps.some(gap => gap < 20))
        throw new Error(`gaps between the names and their keys: ${JSON.stringify(gaps)}`);
}));
test('Whole screen in the top-bar menu saves the screen, without the menu in it', () => menuTest(async () => {
    const before = gnomeShots();
    await openTopBarMenu();
    const box = probe('trayProbe.menuBox()');
    const withMenu = await screenNow('menu-open');
    await clickMenuItem('Whole screen');
    const shot = await newGnomeShot(before);
    await menuClosed();
    const withoutMenu = await screenNow('menu-closed');
    const scale = shot.get_width() / probe('trayProbe.stageWidth()');
    assertEqual(Math.abs(scale - testScale()) < 0.01, true);
    const [x, y] = [Math.round((box.x + box.width / 2) * scale), Math.round((box.y + box.height / 2) * scale)];
    const [open, taken, closed] = [withMenu, shot, withoutMenu].map(picture => patch(picture, x, y));
    assertEqual([difference(open, closed) > 8, difference(taken, closed) <= 8], [true, true]);
}));
test('Current window in the top-bar menu saves the window in front', () => menuTest(async () => {
    askTray('settings');
    await settingsInFront('for Current window');
    const before = gnomeShots();
    const rect = probe('trayProbe.bufferRect("Settings")');
    await openTopBarMenu();
    await clickMenuItem('Current window');
    const shot = await newGnomeShot(before);
    await menuClosed();
    // The whole window, not a part of it: the same shape.
    const [across, down] = [shot.get_width() / rect.width, shot.get_height() / rect.height];
    if (Math.abs(across - down) > 0.01 || across < 1)
        throw new Error(`a ${rect.width}×${rect.height} window gave a ${shot.get_width()}×${shot.get_height()} picture`);
    // And the same picture GNOME's own key gives. With fractional scaling GNOME draws a window
    // at its app's buffer scale, e.g. twice its size at 133 %, so the screen's scale can't tell.
    const beforeKey = gnomeShots();
    probe('trayProbe.press("Alt_L", "Print")');
    const byKey = await newGnomeShot(beforeKey);
    assertEqual([shot.get_width(), shot.get_height()], [byKey.get_width(), byKey.get_height()]);
}));
test('Current window does nothing when that window closed meanwhile', () => menuTest(async () => {
    if (!settingsWindow())
        askTray('settings');
    await settingsInFront('for a window that closes');
    await openTopBarMenu();
    probe('trayProbe.closeWindow("Settings")');
    await until('Settings to close', () => !settingsWindow(), 5);
    assertEqual(menuItem('Current window').sensitive, true);   // so the click below runs the item
    const before = gnomeShots();
    await clickMenuItem('Current window');
    await menuClosed();
    await pause(2000);
    assertEqual(gnomeShots().filter(shot => !before.includes(shot)), []);
}));
test('Current window is greyed out with no window in front', () => menuTest(async () => {
    probe('trayProbe.unfocusAll()');
    await until('no window in front', () => !windows().some(window => window.focused), 3);
    await openTopBarMenu();
    const items = probe('trayProbe.menuItems()');
    assertEqual(['Open the screenshot tool', 'Whole screen', 'Current window']
        .map(label => items.find(item => item.label === label)?.sensitive), [true, true, false]);
    probe('trayProbe.press("Escape")');
    await menuClosed();
}));

async function startOtherApp() {
    const app = Gio.Subprocess.new(['gjs', '-m', `${TEST_DIR}/addon-other-app.js`], Gio.SubprocessFlags.NONE);
    await until('the other app', () => windowTitled('Other app'));
    probe('trayProbe.focus("Other app")');
    await until('the other app in front', () => windowTitled('Other app').focused);
    return app;
}

async function stopOtherApp(app) {
    app.force_exit();
    await until('the other app to go', () => !windowTitled('Other app'));
}

test('Current window is greyed out when the desktop has the keyboard', () => menuTest(async () => {
    // Ubuntu's desktop icons draw the desktop in a window of type DESKTOP, which takes the
    // keyboard when the empty desktop is clicked. That is no window to take a picture of.
    const app = await startOtherApp();
    try {
        probe('trayProbe.setWindowType("Other app", "DESKTOP")');
        probe('trayProbe.focus("Other app")');
        await until('the desktop in front', () => windowTitled('Other app').focused);
        await openTopBarMenu();
        assertEqual(menuItem('Current window').sensitive, false);
        probe('trayProbe.press("Escape")');
        await menuClosed();
    } finally {
        await stopOtherApp(app);
    }
}));
test('Current window after a click on the tray takes the window worked in before', () => menuTest(async () => {
    if (!trayWindow()) {
        askTray('show-recent');
        await until('the tray window', () => trayWindow());
    }
    const app = await startOtherApp();
    try {
        const rect = probe('trayProbe.bufferRect("Other app")');
        probe('trayProbe.focus("Screenshot Tray")');
        await until('the tray to have the keyboard', () => trayWindow().focused);
        const before = gnomeShots();
        await openTopBarMenu();
        assertEqual(menuItem('Current window').sensitive, true);
        await clickMenuItem('Current window');
        const shot = await newGnomeShot(before);
        // The other app's shape, not the tray's.
        const [across, down] = [shot.get_width() / rect.width, shot.get_height() / rect.height];
        if (Math.abs(across - down) > 0.01 || across < 1)
            throw new Error(`a ${rect.width}×${rect.height} window gave a ${shot.get_width()}×${shot.get_height()} picture`);
    } finally {
        await stopOtherApp(app);
    }
}));

const desktopLook = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});

async function setAnimations(on) {
    desktopLook.set_boolean('enable-animations', on);
    Gio.Settings.sync();
    await until(`animations ${on ? 'on' : 'off'} in the Shell`, () => probe('trayProbe.animations()') === on, 5);
}

test('a screenshot clicked just before the menu is opened again is dropped, never taken later', () => menuTest(async () => {
    // With animations on, as on most desktops, the menu takes a moment to fade out. Opening
    // it again in that moment means the click is abandoned.
    const animationsWere = desktopLook.get_boolean('enable-animations');
    await setAnimations(true);
    try {
        const before = gnomeShots();
        await openTopBarMenu();
        await clickMenuItem('Whole screen');
        await pause(80);    // the click lets go 60 ms after pressing: this presses 20 ms later
        const icon = probe('trayProbe.topBarIcon()');
        probe(`trayProbe.moveTo(${icon.x}, ${icon.y})`);
        probe('trayProbe.click()');
        await until('the menu open again', () => probe('trayProbe.menuBox()'), 3);
        await pause(1000);
        if (gnomeShots().some(shot => !before.includes(shot)))
            throw new Error('the menu opened again only after it had faded out: this test was too slow');
        probe('trayProbe.press("Escape")');
        await menuClosed();
        await pause(1500);
        assertEqual(gnomeShots().filter(shot => !before.includes(shot)), []);
    } finally {
        await setAnimations(animationsWere);
    }
}));
test('Open the screenshot tool in the top-bar menu opens GNOME\'s tool', () => menuTest(async () => {
    await openTopBarMenu();
    await clickMenuItem('Open the screenshot tool');
    await until('GNOME\'s screenshot tool to open', () => probe('trayProbe.screenshotToolOpen()'), 5);
    await pause(300);
    probe('trayProbe.press("Escape")');
    await until('the screenshot tool to close', () => !probe('trayProbe.screenshotToolOpen()'), 5);
}));
test('the tray is pinned bottom-left, above other windows, on every workspace', async () => {
    takeScreenshot(2);
    takeScreenshot(3);
    await until('three cards', () => savedCards() === 3);
    await until('the tray in place', () => {
        const tray = trayWindow();
        return tray.x === tray.areaX + MARGIN;
    });
    const tray = trayWindow();
    assertEqual([tray.y + tray.height, tray.above, tray.onAllWorkspaces, tray.skipsTaskbar],
        [tray.areaY + tray.areaHeight - MARGIN, true, true, true]);
});
test('changing the corner moves the tray right away, and back', async () => {
    prefs.set_string('corner', 'bottom-right');
    Gio.Settings.sync();
    await until('the tray at the right', () => {
        const tray = trayWindow();
        return tray.x + tray.width === tray.areaX + tray.areaWidth - MARGIN;
    });
    prefs.reset('corner');
    Gio.Settings.sync();
    await until('the tray back at the left', () => {
        const tray = trayWindow();
        return tray.x === tray.areaX + MARGIN;
    });
});
test('Cards to keep lowers the cards in the running tray', async () => {
    assertEqual(savedCards(), 3);
    prefs.set_int('max-cards', 1);
    Gio.Settings.sync();
    await until('one card left', () => savedCards() === 1);
    prefs.reset('max-cards');
    Gio.Settings.sync();
});
test('a key press with no shortcut set does nothing', async () => {
    await emptyTray();
    askTray('show-recent');
    await until('a card', () => savedCards() > 0);
    probe('trayProbe.press("F9")');
    await pause(800);
    assertEqual(savedCards() > 0, true);
});
test('a real key press runs a tray shortcut, set while it is running', async () => {
    shortcut('shortcut-clear', '<Control><Alt>j');
    await pause(500);
    probe('trayProbe.press("Control_L", "Alt_L", "j")');
    await until('the shortcut to clear the tray', () => savedCards() === 0);
    shortcut('shortcut-clear', '');
});
test('a real key press brings back the last closed', async () => {
    shortcut('shortcut-restore-last', 'F8');
    await pause(500);
    probe('trayProbe.press("F8")');
    await until('a card to come back', () => savedCards() === 1);
    shortcut('shortcut-restore-last', '');
});
test('a real key press shows the newest screenshots', async () => {
    await emptyTray();
    shortcut('shortcut-show-recent', 'F7');
    await pause(500);
    probe('trayProbe.press("F7")');
    await until('cards to appear', () => savedCards() > 0);
    shortcut('shortcut-show-recent', '');
});
test('a real key press opens Settings', async () => {
    shortcut('shortcut-settings', 'F6');
    await pause(500);
    probe('trayProbe.press("F6")');
    await settingsInFront('shortcut');
    await pause(300);
    await closeSettings();
    shortcut('shortcut-settings', '');
});
test('recording a shortcut works with real keys: tab, row, keys, and then it runs', async () => {
    await emptyTray();
    shortcut('shortcut-settings', 'F6');
    await pause(500);
    probe('trayProbe.press("F6")');
    await settingsInFront('to record a shortcut');
    await pause(400);
    const win = settingsWindow();
    probe(`trayProbe.moveTo(${win.x + 443}, ${win.y + 22})`);   // the Shortcuts tab
    await pause(150);
    probe('trayProbe.click()');
    await pause(500);
    savePicture('shortcuts-tab');
    probe(`trayProbe.moveTo(${win.x + 200}, ${win.y + 397})`);  // Bring back the last closed
    await pause(150);
    probe('trayProbe.click()');
    await pause(500);
    savePicture('shortcut-question');
    probe('trayProbe.press("Control_L", "Alt_L", "k")');
    try {
        await until('the keys to be saved', () => {
            Gio.Settings.sync();
            return prefs.get_strv('shortcut-restore-last').length === 1;
        }, 6);
    } catch (e) {
        savePicture('shortcut-not-saved');
        throw e;
    }
    savePicture('shortcut-saved');
    assertEqual(prefs.get_strv('shortcut-restore-last')[0].toLowerCase().replace('primary', 'control'), '<control><alt>k');
    await pause(300);
    await closeSettings();
    await pause(500);
    probe('trayProbe.press("Control_L", "Alt_L", "k")');
    await until('the recorded shortcut to bring a card back', () => savedCards() === 1);
    prefs.reset('shortcut-restore-last');
    shortcut('shortcut-settings', '');
});
test('switching the add-on off takes its shortcuts and tray away, and back on is clean', async () => {
    shortcut('shortcut-settings', 'F6');
    await pause(500);
    setAddOn(false);
    await until('the add-on to stop', () => addOnInfo().state === 2);
    await until('the tray window to go', () => !trayWindow());
    for (const action of ['restore-last', 'show-recent', 'clear', 'settings'])
        assertEqual([action, probe(`trayProbe.hasKeybinding("shortcut-${action}")`)], [action, false]);
    probe('trayProbe.press("F6")');
    await pause(800);
    assertEqual(settingsWindow() ?? null, null);
    setAddOn(true);
    await until('the add-on to run again', () => addOnInfo().state === 1);
    assertEqual(probe('trayProbe.hasKeybinding("shortcut-settings")'), true);
    await pause(1500);
    probe('trayProbe.press("F6")');
    await settingsInFront('shortcut, after switching back on');
    await pause(300);
    await closeSettings();
    shortcut('shortcut-settings', '');
});
test('Settings on the app icon switches the add-on back on, and opens', async () => {
    setAddOn(false);
    await until('the add-on to stop', () => addOnInfo().state === 2);
    await until('the tray to leave the bus', () => !trayWindow());
    await pause(1500);
    const launch = Gio.Subprocess.new(['timeout', '30', 'gjs', '-m', `${TEST_DIR}/../extension/app/main.js`, '--settings'],
        Gio.SubprocessFlags.STDERR_SILENCE);
    await until('the add-on to run again', () => addOnInfo().state === 1);
    await settingsInFront('app icon menu, add-on was off');
    launch.force_exit();
    await pause(300);
    await closeSettings();
});
test('Settings on the app icon, while the tray is still starting, reaches that tray', async () => {
    setAddOn(false);
    await until('the add-on to stop', () => addOnInfo().state === 2);
    await until('the tray to go', () => !trayWindow());
    await pause(1500);
    setAddOn(true);
    await until('the add-on to run again', () => addOnInfo().state === 1);
    const launch = Gio.Subprocess.new(['timeout', '30', 'gjs', '-m', `${TEST_DIR}/../extension/app/main.js`, '--settings'],
        Gio.SubprocessFlags.STDERR_SILENCE);
    await settingsInFront('app icon menu, tray starting');
    launch.force_exit();
    await pause(300);
    await closeSettings();
    takeScreenshot(4);
    await until('the pinned tray to show a new screenshot', () => {
        const tray = trayWindow();
        return tray && tray.above && tray.onAllWorkspaces;
    });
    assertEqual(addOnInfo().state, 1);
});

await finish();
