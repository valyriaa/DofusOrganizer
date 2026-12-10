const Settings = require('../settings');
const Lang = require('../assets/lang.json');

function Localized(message, ...args) {
    const local = Settings.instance.get('lang');
    if (!Lang || !Lang[local] || !Lang[local][message]) {
        return message;
    }
    let lc = Lang[local][message];
    for (let i = 0; i < args.length; i++) {
        let arg = !args[i] ? "" : args[i].toString();
        lc = lc.replace(`%${i}`, arg);
    }
    return lc;
}


Localized.Lang = Lang;

module.exports = Localized;