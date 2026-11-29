/**
 * Contains common configurations for use by the extension. Not modifiable by
 * the user.
 */

export default {
    port: 27121, // companion listener server
    extensions: {
        c: 'c',
        cpp: 'cpp',
        cc: 'cpp',
        cxx: 'cpp',
        csharp: 'cs',
        python: 'py',
        ruby: 'rb',
        rust: 'rs',
        java: 'java',
        js: 'js',
        go: 'go',
        hs: 'hs',
        haskell: 'hs',
    },
    compilers: {
        c: 'gcc',
        cpp: 'g++',
        csharp: 'dotnet',
        python: 'python',
        ruby: 'ruby',
        rust: 'rustc',
        java: 'javac',
        js: 'node',
        go: 'go',
        hs: 'hs',
    },
    supportedExtensions: [
        'py',
        'cpp',
        'cc',
        'cxx',
        'rs',
        'c',
        'java',
        'js',
        'go',
        'hs',
        'rb',
        'cs',
    ],
    skipCompile: ['py', 'js', 'rb'],
};
