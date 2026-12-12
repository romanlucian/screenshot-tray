// SPDX-License-Identifier: GPL-3.0-or-later
// For tests/addon.sh only, and only ever loaded inside its invisible GNOME Shell: turns on
// the Shell's Eval call there, and gives the test eyes, a keyboard and a mouse.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import Gettext from 'gettext';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const now = () => GLib.get_monotonic_time();
const trayButton = () => Main.panel.statusArea['screenshot-tray@zincoo.com'];
const windowTitled = title => global.get_window_actors()
    .find(actor => actor.meta_window.get_title() === title).meta_window;

function centreOf(actor) {
    const [x, y] = actor.get_transformed_position();
    const [width, height] = actor.get_transformed_size();
    return {x: x + width / 2, y: y + height / 2};
}

export default class Probe extends Extension {
    enable() {
        global.context.unsafe_mode = true;
        const seat = global.stage.get_context().get_backend().get_default_seat();
        const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        const mouse = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);

        globalThis.trayProbe = {
            ready: () => !Main.layoutManager._startingUp && Main.sessionMode.currentMode !== undefined,
            leaveOverview: () => Main.overview.hide(),
            // The clipboard as an app pasting would see it: read it, then ask for the text.
            readClipboard: () => St.Clipboard.get_default().get_text(St.ClipboardType.CLIPBOARD, (_clipboard, text) => {
                globalThis.trayProbe.clipboard = text;
            }),
            clipboard: null,
            hasKeybinding: name => Boolean(Main.wm._allowedKeybindings[name]),
            notices: () => Main.messageTray.getSources().flatMap(source => source.notifications.map(notice => notice.title)),
            place: (title, x, y, width, height) => global.get_window_actors()
                .find(item => item.meta_window.get_title() === title).meta_window
                .move_resize_frame(false, x, y, width, height),
            openFromAppIconMenu: () => Shell.AppSystem.get_default().lookup_app('com.zincoo.ScreenshotTray.desktop')
                .launch_action('settings', global.get_current_time(), -1),
            focus: title => {
                const actor = global.get_window_actors().find(item => item.meta_window.get_title() === title);
                Main.activateWindow(actor.meta_window);
            },
            onTop: () => global.display.sort_windows_by_stacking(
                global.get_window_actors().map(actor => actor.meta_window)).map(window => window.get_title()),
            saveScreen: path => {
                const stream = Gio.File.new_for_path(path).replace(null, false, Gio.FileCreateFlags.NONE, null);
                new Shell.Screenshot().screenshot(false, stream, () => stream.close(null));
            },
            inOverview: () => Main.overview.visible,
            // The tray's icon in the top bar and its menu, in stage coordinates like moveTo.
            topBarIcon: () => centreOf(trayButton()),
            menuItems: () => trayButton().menu._getMenuItems().map(item => {
                const separator = item instanceof PopupMenu.PopupSeparatorMenuItem;
                const keys = item.get_children().find(child => child.has_style_class_name?.('screenshot-tray-keys'));
                // The space between the end of the name and the start of the keys' text.
                let gap = null;
                if (keys?.visible) {
                    const [labelX] = item.label.get_transformed_position();
                    const [labelWidth] = item.label.get_transformed_size();
                    const [keysX] = keys.clutter_text.get_transformed_position();
                    gap = keysX - (labelX + labelWidth);
                }
                return {
                    label: separator ? '' : item.label?.text ?? '',
                    keys: keys?.visible ? keys.text : '',
                    gap,
                    sensitive: item.sensitive,
                    separator,
                    ...centreOf(item),
                };
            }),
            menuBox: () => {
                const menu = trayButton().menu;
                if (!menu.isOpen)
                    return null;
                const [x, y] = menu.box.get_transformed_position();
                const [width, height] = menu.box.get_transformed_size();
                return {x, y, width, height};
            },
            // Where GNOME saves its screenshots (as _storeScreenshot in ui/screenshot.js works it out).
            screenshotsFolder: () => GLib.build_filenamev([
                GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) || GLib.get_home_dir(),
                Gettext.dgettext('gnome-shell', 'Screenshots'),
            ]),
            screenshotToolOpen: () => Main.screenshotUI.visible,
            unfocusAll: () => global.display.unset_input_focus(global.get_current_time()),
            bufferRect: title => {
                const {x, y, width, height} = windowTitled(title).get_buffer_rect();
                return {x, y, width, height};
            },
            closeWindow: title => windowTitled(title).delete(global.get_current_time()),
            stageWidth: () => global.stage.width,
            // E.g. 'DESKTOP', the type Ubuntu's desktop icons give their window.
            setWindowType: (title, type) => windowTitled(title).set_type(Meta.WindowType[type]),
            animations: () => St.Settings.get().enable_animations,
            // One of GNOME's own shortcuts, as the Shell sees it now.
            gnomeKey: name => new Gio.Settings({schema_id: 'org.gnome.shell.keybindings'}).get_strv(name),
            windows: () => global.get_window_actors().map(actor => {
                const window = actor.meta_window;
                const frame = window.get_frame_rect();
                const area = window.get_work_area_for_monitor(global.display.get_primary_monitor());
                return {
                    title: window.get_title(),
                    x: frame.x,
                    y: frame.y,
                    width: frame.width,
                    height: frame.height,
                    areaX: area.x,
                    areaY: area.y,
                    areaWidth: area.width,
                    areaHeight: area.height,
                    above: window.is_above(),
                    onAllWorkspaces: window.is_on_all_workspaces(),
                    skipsTaskbar: window.is_skip_taskbar(),
                    focused: global.display.get_focus_window() === window,
                };
            }),
            press: (...names) => {
                const keys = names.map(name => Clutter[`KEY_${name}`]);
                keys.forEach(key => keyboard.notify_keyval(now(), key, Clutter.KeyState.PRESSED));
                keys.reverse().forEach(key => keyboard.notify_keyval(now(), key, Clutter.KeyState.RELEASED));
            },
            moveTo: (x, y) => mouse.notify_absolute_motion(now(), x, y),
            // Presses at one place, moves in small steps to another, and lets go there.
            drag: (fromX, fromY, toX, toY) => {
                mouse.notify_absolute_motion(now(), fromX, fromY);
                mouse.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
                let step = 0;
                GLib.timeout_add(GLib.PRIORITY_DEFAULT, 40, () => {
                    step++;
                    const part = Math.min(step / 25, 1);
                    mouse.notify_absolute_motion(now(), fromX + (toX - fromX) * part, fromY + (toY - fromY) * part);
                    if (step < 30)
                        return GLib.SOURCE_CONTINUE;
                    mouse.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
                    return GLib.SOURCE_REMOVE;
                });
            },
            click: () => {
                mouse.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
                GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60, () => {
                    mouse.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
                    return GLib.SOURCE_REMOVE;
                });
            },
        };
    }

    disable() {
        delete globalThis.trayProbe;
    }
}
