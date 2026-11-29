const path = require('path');
const CopyWebpackPlugin = require('copy-webpack-plugin');
const { BannerPlugin } = require('webpack');
const { ThirdPartyNoticesPlugin } = require('../../tools/generate-third-party-notices.cjs');

module.exports = (_env, argv = {}) => ({
    entry: {
        backgroundScript: './src/backgroundScript.ts',
        multiOjContentScript: './src/multiOjContentScript.ts',
        parserContentScript: './src/parserContentScript.ts',
        pdfParserContentScript: './src/pdfParserContentScript.ts',
        injectedScript: './src/injectedScript.ts',
        algoZenithInjectedScript: './src/algoZenithInjectedScript.ts',
        ptaResultCaptureScript: './src/ptaResultCaptureScript.ts',
        ojResultCaptureScript: './src/ojResultCaptureScript.ts',
        nowcoderResultCaptureScript: './src/nowcoderResultCaptureScript.ts',
        offscreen: './src/offscreen.ts',
    },
    output: {
        filename: '[name].js',
        path: path.resolve(__dirname, 'dist'),
        clean: true,
    },
    module: {
        rules: [
            {
                test: /\.tsx?$/,
                use: 'ts-loader',
                exclude: /node_modules/,
            },
            {
                test: /pdfjs-dist[\\/]legacy[\\/]build[\\/]pdf\.mjs$/,
                use: path.resolve(
                    __dirname,
                    'webpack-sanitize-pdfjs-loader.js',
                ),
            },
        ],
    },
    resolve: {
        extensions: ['.ts', '.tsx', '.js'],
        // Bundle the shared protocol from TypeScript. Consuming its CommonJS
        // build can make webpack 5 emit a dangling __webpack_require__.cjs
        // reference in standalone content-script entries.
        alias: {
            '@cph/protocol': path.resolve(
                __dirname,
                '../protocol/src/index.ts',
            ),
        },
    },
    plugins: [
        new BannerPlugin({
            banner: 'PDF.js 4.10.38 — Copyright Mozilla Foundation, Apache-2.0. exCPH 修改（SSerxhs，2026-11-28）：将 Node.js 回退分支的 import.meta.url 替换为固定占位 URL；worker 未修改。完整许可和修改说明见 ../third-party/PDFJS-LICENSE.txt 与 PDFJS-NOTICE.txt。',
            entryOnly: true,
            include: /pdfParserContentScript\.js$/,
        }),
        new ThirdPartyNoticesPlugin({
            packageDirectory: __dirname,
            extraPackages: ['pdfjs-dist'],
        }),
        new CopyWebpackPlugin({
            patterns: [
                {
                    from: 'public/offscreen.html',
                    to: 'offscreen.html',
                },
                {
                    from: 'node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs',
                    to: 'pdf.worker.min.mjs',
                },
            ],
        }),
    ],
    devtool: argv.mode === 'development' ? 'inline-source-map' : false,
});
