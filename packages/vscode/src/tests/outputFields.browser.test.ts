import { spawnSync } from 'child_process';
import { existsSync } from 'fs';
import path from 'path';

const browserTest = process.env.EXCPH_BROWSER_EXECUTABLE ? test : test.skip;

browserTest(
    'production output fields and unified settings preserve geometry, focus and drafts in a real browser',
    () => {
        const root = path.resolve(__dirname, '..', '..');
        if (
            !existsSync(path.join(root, 'dist', 'frontend.module.js')) ||
            !existsSync(path.join(root, 'dist', 'app.css')) ||
            !existsSync(path.join(root, 'dist', 'extension.js'))
        )
            throw new Error(
                'Build the production frontend and extension before browser tests.',
            );
        const result = spawnSync(
            process.execPath,
            [path.join(root, 'src', 'tests', 'browser', 'outputFields.cjs')],
            {
                cwd: root,
                encoding: 'utf8',
                timeout: 175000,
                windowsHide: true,
            },
        );
        if (result.error)
            throw new Error(`${result.error.message}\n${result.stdout}\n${result.stderr}`);
        if (result.status !== 0)
            throw new Error(`${result.stdout}\n${result.stderr}`);
        expect(result.stderr).toBe('');
    },
    180000,
);
