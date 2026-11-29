import { WebSocket } from 'ws';

export class Inbox<T extends { type: string }> {
    readonly messages: T[] = [];
    constructor(readonly socket: WebSocket) {
        socket.on('message', (raw) =>
            this.messages.push(JSON.parse(raw.toString()) as T),
        );
        socket.on('error', () => {});
    }
    async take<K extends T['type']>(type: K): Promise<Extract<T, { type: K }>> {
        for (let count = 0; count < 300; count++) {
            const index = this.messages.findIndex(
                (message) => message.type === type,
            );
            if (index >= 0)
                return this.messages.splice(index, 1)[0] as Extract<
                    T,
                    { type: K }
                >;
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
        throw new Error(`No ${type} message: ${JSON.stringify(this.messages)}`);
    }
    send(message: unknown) {
        this.socket.send(JSON.stringify(message));
    }
}
