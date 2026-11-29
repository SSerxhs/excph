import { execFile } from 'child_process';
import fs from 'fs';
import type { Socket } from 'net';
import { hostPlatform, windowsSystemExecutable } from '../platform/runtime';

const output = (file: string, args: string[]): Promise<string> =>
    new Promise((resolve, reject) => {
        execFile(file, args, { windowsHide: true, timeout: 5000, maxBuffer: 1024 * 1024 },
            (error, stdout) => error ? reject(error) : resolve(stdout));
    });

export const linuxPeerUid = (table: string, peerPort: number, serverPort: number): number | undefined => {
    const endpoint = (port: number) => `0100007F:${port.toString(16).toUpperCase().padStart(4, '0')}`;
    for (const line of table.trim().split('\n')) {
        const fields = line.trim().split(/\s+/);
        if (fields[1] === endpoint(peerPort) && fields[2] === endpoint(serverPort) && fields[3] === '01') {
            return /^\d+$/.test(fields[7]) ? Number(fields[7]) : undefined;
        }
    }
    return undefined;
};

export const macPeerUid = (listing: string, peerPort: number, serverPort: number): number | undefined => {
    let uid: number | undefined;
    const connection = `n127.0.0.1:${peerPort}->127.0.0.1:${serverPort}`;
    for (const line of listing.split('\n')) {
        if (line.startsWith('p')) uid = undefined;
        if (/^u\d+$/.test(line)) uid = Number(line.slice(1));
        if (line.split(' ')[0] === connection) return uid;
    }
    return undefined;
};

/** Origin checks exclude web pages; this check also excludes other OS accounts. */
export const isSameOsUserPeer = async (
    socket: Pick<Socket, 'remotePort' | 'localPort'>,
): Promise<boolean> => {
    const peer = socket.remotePort, service = socket.localPort;
    if (!Number.isInteger(peer) || !Number.isInteger(service) || !peer || !service) return false;
    try {
        const target = hostPlatform();
        if (target === 'win32') {
            const powershell = windowsSystemExecutable('WindowsPowerShell', 'v1.0', 'powershell.exe');
            const script = `
$ErrorActionPreference = 'Stop'
$peerConnection = Get-NetTCPConnection -State Established -LocalPort ${peer} -RemotePort ${service} | Where-Object { $_.LocalAddress -eq '127.0.0.1' -and $_.RemoteAddress -eq '127.0.0.1' } | Select-Object -First 1
if (-not $peerConnection) { exit 1 }
$peerProcess = Get-CimInstance -ClassName Win32_Process -Filter ('ProcessId = ' + $peerConnection.OwningProcess)
$peerOwner = Invoke-CimMethod -InputObject $peerProcess -MethodName GetOwnerSid
if ($peerOwner.ReturnValue -eq 0 -and $peerOwner.Sid -eq [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) { Write-Output 'same-user' }
`;
            return (await output(powershell, ['-NoProfile', '-NonInteractive', '-Command', script])).trim() === 'same-user';
        }
        const ownUid = process.geteuid?.() ?? process.getuid?.();
        if (ownUid === undefined) return false;
        if (target === 'linux') {
            return linuxPeerUid(await fs.promises.readFile('/proc/net/tcp', 'utf8'), peer, service) === ownUid;
        }
        if (target === 'darwin') {
            const listing = await output('/usr/sbin/lsof', ['-nP', '-l', `-iTCP:${peer}`, '-sTCP:ESTABLISHED', '-Fpun']);
            return macPeerUid(listing, peer, service) === ownUid;
        }
    } catch {
        // An unavailable owner lookup must never broaden who can read source code.
    }
    return false;
};
