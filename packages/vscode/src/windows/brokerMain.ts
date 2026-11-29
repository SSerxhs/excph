import fs from 'fs';
import { WindowBroker } from './WindowBroker';

async function main() {
    const file = process.argv[2];
    if (!file) throw new Error('Missing window broker key file.');
    const secret = fs.readFileSync(file, 'utf8');
    if (!/^[a-f0-9]{64}$/.test(secret))
        throw new Error('Invalid window broker key.');
    const port = Number(process.argv[3] ?? 27121);
    if (!Number.isInteger(port) || port < 0 || port > 65535)
        throw new Error('Invalid broker port.');
    const broker = new WindowBroker(secret);
    process.once('SIGTERM', () => broker.dispose());
    process.once('SIGINT', () => broker.dispose());
    try {
        await broker.listen(port);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') return;
        throw error;
    }
}
void main().catch((error: Error) => {
    console.error(error.message);
    process.exitCode = 1;
});
