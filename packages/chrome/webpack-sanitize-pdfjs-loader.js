module.exports = function sanitizePdfJs(source) {
    // PDF.js contains Node-only createRequire(import.meta.url) fallbacks.
    // Webpack otherwise embeds the build machine's absolute file URL even
    // though that branch is unreachable in a Chrome content script.
    return source.replaceAll('import.meta.url', '"file:///pdf.mjs"');
};
