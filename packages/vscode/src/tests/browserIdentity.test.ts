import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { BROWSER_EXTENSION_ID, browserBridgeToken } from '../windows/BrowserIdentity';

test('the shipped Chromium manifest has the exact origin accepted by the broker', () => {
    const manifest = JSON.parse(fs.readFileSync(
        path.resolve(__dirname, '../../../chrome/manifest-chrome.partial.json'), 'utf8',
    ));
    const id = crypto.createHash('sha256').update(Buffer.from(manifest.key, 'base64'))
        .digest('hex').slice(0, 32)
        .replace(/[0-9a-f]/g, (digit) => String.fromCharCode(97 + parseInt(digit, 16)));
    expect(id).toBe(BROWSER_EXTENSION_ID);
});

test('bridge credentials are scoped to the OS user secret', () => {
    expect(browserBridgeToken('a'.repeat(64))).not.toBe(browserBridgeToken('b'.repeat(64)));
});
