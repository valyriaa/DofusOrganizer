const { BrowserWindow, screen } = require('electron');
const Settings = require('./settings');
const path = require('path');

const DEFAULT_WIN = { width: 760, height: 650, frame: false, show: true, movable: true, resizable: true, webPreferences: { preload: path.join(__dirname, 'preload.js'), nodeIntegration: true, contextIsolation: false } }

function getWindowPosition(screen, winWidth, winHeight, pos) {
    const { width, height, x, y } = screen.getPrimaryDisplay().workArea;

    const calc = {
        "center": [
            x + (width - winWidth) / 2,
            y + (height - winHeight) / 2
        ],
        "center-right": [
            x + width - winWidth,
            y + (height - winHeight) / 2
        ],
        "center-left": [
            x,
            y + (height - winHeight) / 2
        ],
        "top-center": [
            x + (width - winWidth) / 2,
            y
        ],
        "top-right": [
            x + width - winWidth,
            y
        ],
        "top-left": [
            x,
            y
        ]
    };
    return calc[pos] || calc["center"];
}

function createMainWindows(gameId, ngameId) {
    const [px, py] = getWindowPosition(screen, 200, 200, Settings.instance.get('core_start_pos'));

    const main = new BrowserWindow({
        ...DEFAULT_WIN,
        width: 200,
        height: 600,
        x: px,
        y: py,
        frame: false,
        transparent: true,
        show: true,
    });

    const settings = new BrowserWindow({
        ...DEFAULT_WIN,
        width: 760,
        height: 650,
        frame: false,
        show: false,
        movable: true,
        resizable: true
    });

    const vmWindow = new BrowserWindow({
        ...DEFAULT_WIN,
        width: 1050,
        height: 650,
        frame: false,
        show: false,
        movable: true,
        resizable: true
    });

    main.setSkipTaskbar(true);
    main.setAlwaysOnTop(true);
    settings.setSkipTaskbar(true);

    settings.once('close', function (e) {
        settings.hide();
    });

    const query = { gameId, ngameId };

    settings.loadFile(path.join(__dirname, 'assets/pages/settings.html'), { query });
    main.loadFile(path.join(__dirname, 'assets/pages/index.html'), { query });
    vmWindow.loadFile(path.join(__dirname, 'assets/pages/vm.html'), { query });

    main.once("ready-to-show", () => {
        main.setIgnoreMouseEvents(true, { forward: true });
    });

    return { main, settings, vmWindow };
}

createMainWindows.getWindowPosition = getWindowPosition;

module.exports = createMainWindows;