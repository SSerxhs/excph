import crypto from 'crypto';

// Matches the public key shipped in the Chromium backend manifest.
export const BROWSER_EXTENSION_ID = 'fpholjkfoceemmplfgmofgbokdlnkaog';
export const BROWSER_EXTENSION_ORIGIN = `chrome-extension://${BROWSER_EXTENSION_ID}`;

/** Only the local broker and window services know this bridge credential. */
export const browserBridgeToken = (registrationSecret: string): string =>
    crypto.createHmac('sha256', registrationSecret)
        .update('excph-browser-bridge-v1')
        .digest('base64url');
