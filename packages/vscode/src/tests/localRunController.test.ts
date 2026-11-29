import {
    LocalRunController,
    RunBusyError,
    RunCancelledError,
} from '../localRunController';

describe('Local run ownership', () => {
    test('holds ownership through cancellation until cleanup completes', async () => {
        const controller = new LocalRunController();
        let finish!: () => void;
        const first = controller.run('a.cpp', async (run) => {
            await new Promise<void>((resolve) => {
                finish = resolve;
            });
            run.checkCancelled();
        });
        controller.cancel();
        await expect(
            controller.run('b.cpp', async () => 1),
        ).rejects.toBeInstanceOf(RunBusyError);
        finish();
        await expect(first).rejects.toBeInstanceOf(RunCancelledError);
        expect(controller.active).toBeUndefined();
        expect(await controller.run('b.cpp', async () => 2)).toBe(2);
    });

    test('errors release the lock, and cancellation observers run only once', async () => {
        const controller = new LocalRunController();
        const callback = jest.fn();
        await expect(
            controller.run('a.cpp', async (run) => {
                run.onCancel(callback);
                controller.cancel();
                controller.cancel();
                throw new Error('cleanup failed');
            }),
        ).rejects.toThrow('cleanup failed');
        expect(callback).toHaveBeenCalledTimes(1);
        expect(controller.active).toBeUndefined();
    });

    test('interrupting the current testcase does not cancel the batch', async () => {
        const controller = new LocalRunController();
        const interrupted = jest.fn();
        await controller.run('a.cpp', async (run) => {
            run.onCancel(interrupted);
            controller.interruptCurrent();
            expect(run.cancelled).toBe(false);
            run.checkCancelled();
            const next = jest.fn();
            run.onCancel(next);
            controller.interruptCurrent();
            expect(next).toHaveBeenCalledTimes(1);
        });
        expect(interrupted).toHaveBeenCalledTimes(1);
    });
});
