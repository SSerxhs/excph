import { linuxPeerUid, macPeerUid } from '../windows/LocalPeerIdentity';

test('Linux peer lookup uses both endpoints, established state and the client UID', () => {
    const table = '0: 0100007F:7530 0100007F:69F1 01 00000000:00000000 00:00000000 00000000 1000 0 1';
    expect(linuxPeerUid(table, 30000, 27121)).toBe(1000);
    expect(linuxPeerUid(table, 27121, 30000)).toBeUndefined();
    expect(linuxPeerUid(table.replace(' 01 ', ' 06 '), 30000, 27121)).toBeUndefined();
});

test('macOS peer lookup cannot mistake the server account for the client account', () => {
    const listing = 'p11\nu501\nn127.0.0.1:27121->127.0.0.1:30000\np12\nu502\nn127.0.0.1:30000->127.0.0.1:27121\n';
    expect(macPeerUid(listing, 30000, 27121)).toBe(502);
    expect(macPeerUid(listing, 30001, 27121)).toBeUndefined();
});
