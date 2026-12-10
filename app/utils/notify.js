const { BrowserWindow, dialog } = require('electron');
const Localized = require('./localizer');

const NOTIFICATION_TYPE = {
    error: {
        type: "error",
        title: Localized("error")
    },
    warn: {
        type: "warning",
        title: Localized("warning"),
    },
    info: {
        type: "info",
        title: Localized("information"),
    },
    success: {
        type: "info",
        title: Localized("success"),
    }
};

module.exports = function notify(type, message) {
    const win = BrowserWindow.getFocusedWindow();
    const localizedMessage = Localized(message);
    const config = NOTIFICATION_TYPE[type] || NOTIFICATION_TYPE.info;
    return dialog.showMessageBox(win, {
        type: config.type,
        title: config.title,
        message: config.title,
        detail: localizedMessage,
        buttons: ["OK"],
        defaultId: 0,
        cancelId: 0
    });
}
