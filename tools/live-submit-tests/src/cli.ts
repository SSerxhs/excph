import fs from 'fs';
import net from 'net';
import path from 'path';
import readline from 'readline/promises';
import { stdin, stdout } from 'process';
import type { SubmissionEvent } from '@cph/protocol';
import { readRequiredBrowserVersion } from './browserVersion';
import { discoverVerdicts } from './discover';
import { loadManifest, resolveCases } from './manifest';
import { LiveSubmissionRunner } from './runner';
import { LiveProtocolServer } from './server';

type ParsedArgs = {
    command: 'run' | 'discover';
    manifest: string;
    catalog: string;
    confirm: boolean;
    yes: boolean;
    reportDirectory: string;
    browserTimeoutMs: number;
    intervalMs?: number;
    timeoutMs?: number;
    maxSubmissions?: number;
    ojs?: Set<string>;
    languages?: Set<string>;
    verdicts?: Set<string>;
    caseIds?: Set<string>;
};

async function main(): Promise<void> {
    const args = parseArgs(process.argv.slice(2));
    if (args.command === 'discover') {
        const results = await discoverVerdicts(args.catalog);
        console.log(JSON.stringify(results, null, 2));
        return;
    }

    const manifest = loadManifest(args.manifest);
    const cases = resolveCases(manifest, args.manifest, args);
    validateSources(cases.map((item) => item.sourceFile));
    if (cases.length === 0)
        throw new Error('No live submission cases matched the filters.');
    const maxSubmissions =
        args.maxSubmissions ?? manifest.defaults?.maxSubmissions ?? 20;
    if (cases.length > maxSubmissions) {
        throw new Error(
            `The batch contains ${cases.length} cases, exceeding the limit of ${maxSubmissions}. Pass --max-submissions ${cases.length} to acknowledge the larger batch.`,
        );
    }
    printPlan(cases);
    if (!args.confirm) {
        const occupied = await companionPortOccupied();
        console.log(
            occupied
                ? '\nPort 27121 is currently occupied. Close the VS Code window that owns exCPH before the real run.'
                : '\nPort 27121 is available for the live protocol server.',
        );
        console.log(
            'Dry run only. Re-run with --confirm-live-submit to create real, irreversible OJ submissions.',
        );
        return;
    }
    if (!args.yes) await confirm(cases.length);

    const controller = new AbortController();
    const abort = (): void => controller.abort();
    process.once('SIGINT', abort);
    process.once('SIGTERM', abort);
    const server = new LiveProtocolServer({ pairingAllowed: true });
    try {
        await server.start();
        console.log(
            'Waiting for the currently installed exCPH browser backend. Keep the browser open; click the extension icon only if it is not already paired.',
        );
        await server.waitForCompatibleBrowser(
            readRequiredBrowserVersion(),
            args.browserTimeoutMs,
            controller.signal,
        );
        await new Promise((resolve) => setTimeout(resolve, 300));
        const resumed = server.pendingResumedJobs();
        if (resumed.length > 0) {
            server.clearPendingResumedJobs();
            throw new Error(
                `The browser backend sent ${resumed.length} old submission job(s). They were discarded without recovery. Reload the browser extension to activate live-test isolation, then start the batch again.`,
            );
        }
        console.log('Browser backend connected. Starting serial live batch.');
        const offEvent = server.onSubmissionEvent(printEvent);
        try {
            const runner = new LiveSubmissionRunner(server);
            const report = await runner.run({
                manifest,
                manifestPath: args.manifest,
                cases,
                reportDirectory: args.reportDirectory,
                intervalMs: args.intervalMs,
                timeoutMs: args.timeoutMs,
                signal: controller.signal,
            });
            printSummary(report.results);
            if (report.results.some((result) => result.status === 'failed'))
                process.exitCode = 1;
            else if (
                report.results.some((result) => result.status === 'blocked')
            )
                process.exitCode = 2;
        } finally {
            offEvent();
        }
    } finally {
        process.off('SIGINT', abort);
        process.off('SIGTERM', abort);
        await server.stop();
    }
}

function parseArgs(values: string[]): ParsedArgs {
    const packageRoot = path.resolve(__dirname, '..');
    const result: ParsedArgs = {
        command: values[0] === 'discover' ? 'discover' : 'run',
        manifest: path.join(
            packageRoot,
            'catalog',
            'codeforces-smoke.json',
        ),
        catalog: path.join(packageRoot, 'catalog', 'ojs.json'),
        confirm: false,
        yes: false,
        reportDirectory: path.join(packageRoot, 'reports'),
        browserTimeoutMs: 30_000,
    };
    const start = result.command === 'discover' ? 1 : 0;
    for (let index = start; index < values.length; index += 1) {
        const value = values[index];
        if (value === '--') continue;
        const next = (): string => {
            const found = values[++index];
            if (!found) throw new Error(`Missing value for ${value}.`);
            return found;
        };
        if (value === '--manifest') result.manifest = path.resolve(next());
        else if (value === '--catalog') result.catalog = path.resolve(next());
        else if (value === '--report-dir')
            result.reportDirectory = path.resolve(next());
        else if (value === '--confirm-live-submit') result.confirm = true;
        else if (value === '--yes') result.yes = true;
        else if (value === '--oj') result.ojs = csv(next());
        else if (value === '--language') result.languages = csv(next());
        else if (value === '--verdict')
            result.verdicts = csv(next().toUpperCase());
        else if (value === '--case') result.caseIds = csv(next());
        else if (value === '--interval-ms')
            result.intervalMs = positiveNumber(next(), value, true);
        else if (value === '--timeout-ms')
            result.timeoutMs = positiveNumber(next(), value);
        else if (value === '--browser-timeout-ms')
            result.browserTimeoutMs = positiveNumber(next(), value);
        else if (value === '--max-submissions')
            result.maxSubmissions = positiveNumber(next(), value);
        else if (value === '--help') {
            printHelp();
            process.exit(0);
        } else {
            throw new Error(`Unknown argument: ${value}`);
        }
    }
    if (result.yes && !result.confirm)
        throw new Error('--yes requires --confirm-live-submit.');
    return result;
}

function printHelp(): void {
    console.log(`Usage:
  pnpm test:live-submit -- [options]
  pnpm test:live-submit:discover -- [options]

Options:
  --manifest <file>          Live case manifest
  --oj <ids>                 Comma-separated OJ filter
  --language <ids>           cpp,python,rust
  --verdict <codes>          AC,WA,CE,TLE,RE,MLE,PE,ILE,UKE
  --case <ids>               Comma-separated case filter
  --confirm-live-submit      Enable real irreversible submissions
  --yes                      Skip the typed confirmation
  --max-submissions <count>  Explicit batch safety limit
  --interval-ms <ms>         Delay between serial cases
  --timeout-ms <ms>          Per-case timeout
  --browser-timeout-ms <ms>  Browser connection timeout`);
}

async function confirm(count: number): Promise<void> {
    const terminal = readline.createInterface({ input: stdin, output: stdout });
    try {
        const expected = `SUBMIT ${count}`;
        const answer = await terminal.question(
            `Type "${expected}" to create ${count} real OJ submission(s): `,
        );
        if (answer.trim() !== expected)
            throw new Error('Live submission confirmation did not match.');
    } finally {
        terminal.close();
    }
}

function printPlan(cases: ReturnType<typeof resolveCases>): void {
    console.log(`Live submission cases: ${cases.length}`);
    for (const item of cases) {
        console.log(
            `- ${item.id}: ${item.oj} ${item.language} ${item.expected.join('/')} ${item.problem.url}`,
        );
    }
}

function printEvent(event: SubmissionEvent): void {
    const detail = [
        event.verdict,
        event.submissionId ? `#${event.submissionId}` : undefined,
        event.testNumber !== undefined ? `test=${event.testNumber}` : undefined,
        event.timeMs !== undefined ? `${event.timeMs}ms` : undefined,
        event.memoryBytes !== undefined
            ? `${event.memoryBytes}B`
            : undefined,
        event.error?.message,
    ]
        .filter(Boolean)
        .join(' ');
    console.log(
        `[${event.jobId.slice(0, 8)}] ${event.state}${detail ? ` ${detail}` : ''}`,
    );
}

function printSummary(
    results: Array<{ caseId: string; status: string; reason?: string }>,
): void {
    console.log('\nLive submission summary');
    for (const result of results) {
        console.log(
            `- ${result.caseId}: ${result.status}${result.reason ? ` - ${result.reason}` : ''}`,
        );
    }
}

function validateSources(files: string[]): void {
    for (const file of files) {
        if (!fs.existsSync(file) || !fs.statSync(file).isFile())
            throw new Error(`Live source fixture does not exist: ${file}`);
        if (!fs.readFileSync(file, 'utf8').trim())
            throw new Error(`Live source fixture is empty: ${file}`);
    }
}

const csv = (value: string): Set<string> =>
    new Set(
        value
            .split(',')
            .map((item) => item.trim())
            .filter(Boolean),
    );

const positiveNumber = (
    value: string,
    option: string,
    allowZero = false,
): number => {
    const parsed = Number(value);
    if (
        !Number.isSafeInteger(parsed) ||
        (allowZero ? parsed < 0 : parsed <= 0)
    )
        throw new Error(`${option} must be a positive integer.`);
    return parsed;
};

const companionPortOccupied = (): Promise<boolean> =>
    new Promise((resolve) => {
        const socket = net.createConnection({
            host: '127.0.0.1',
            port: 27121,
        });
        const finish = (occupied: boolean): void => {
            socket.destroy();
            resolve(occupied);
        };
        socket.setTimeout(500);
        socket.once('connect', () => finish(true));
        socket.once('timeout', () => finish(false));
        socket.once('error', () => finish(false));
    });

void main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
});
