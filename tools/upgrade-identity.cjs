const crypto = require('node:crypto');

// These identities own persisted user settings and browser authorizations.
// Changing a release version must never change either identity.
const VSCODE_EXTENSION_ID = 'sserxhs.competitive-programming-helper';
const BROWSER_EXTENSION_ID = 'fpholjkfoceemmplfgmofgbokdlnkaog';

function assertVsCodeIdentity(manifest) {
    if (`${manifest.publisher}.${manifest.name}` !== VSCODE_EXTENSION_ID)
        throw new Error('VS Code extension identity changed; upgrading would lose access to saved settings.');
}

function assertBrowserIdentity(manifest) {
    const id = crypto.createHash('sha256')
        .update(Buffer.from(manifest.key || '', 'base64'))
        .digest('hex').slice(0, 32)
        .replace(/[0-9a-f]/g, (digit) => String.fromCharCode(97 + parseInt(digit, 16)));
    if (!manifest.key || id !== BROWSER_EXTENSION_ID)
        throw new Error('Browser extension identity changed; upgrading would require setting up its connection again.');
}

module.exports = { VSCODE_EXTENSION_ID, BROWSER_EXTENSION_ID, assertVsCodeIdentity, assertBrowserIdentity };
