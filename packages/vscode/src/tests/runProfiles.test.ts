import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync, spawnSync } from 'child_process';
import { createCompilation, getFlags } from '../compiler';
import { getLanguage } from '../utils';
import { getLanguageProfiles } from '../languageSettingsStore';
import { parseCommandArguments } from '../commandArguments';

jest.mock('vscode', () => ({ workspace: { getConfiguration: jest.fn() } }), { virtual: true });
jest.mock('../utils', () => ({ getLanguage: jest.fn(), ocHide: jest.fn(), ocShow: jest.fn(), ocWrite: jest.fn() }));
jest.mock('../preferences', () => ({
    getCOutputArgPref: () => '-o', getCppOutputArgPref: () => '-o',
    getSaveLocationPref: () => '', getHideStderrorWhenCompiledOK: () => true,
    getDefaultOnlineJudge: () => false,
}));
jest.mock('../languageSettingsStore', () => ({
    ...jest.requireActual('../languageSettingsStore'), getLanguageProfiles: jest.fn(),
}));

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'excph-run-profiles-'));
const source = path.join(directory, 'two profiles.cpp');
beforeAll(() => fs.writeFileSync(source, `#include <cstdio>
int main() {
#ifdef SECOND_RUN
std::puts("second");
#elif defined(THIRD_RUN)
std::puts("third");
#else
std::puts("first");
#endif
}`));
beforeEach(() => {
    jest.mocked(getLanguage).mockReturnValue({name:'cpp', compiler:'g++',
        args:['-std=c++20','-O0','-g','-D_GLIBCXX_DEBUG'], skipCompile:false});
    jest.mocked(getLanguageProfiles).mockReturnValue({cpp:{enabled:true,template:'',command:'g++',args:''}});
});
afterAll(() => {
    const absolute = path.resolve(directory);
    if (path.dirname(absolute) !== path.resolve(os.tmpdir()) || !path.basename(absolute).startsWith('excph-run-profiles-'))
        throw new Error('Unsafe fixture cleanup');
    fs.rmSync(absolute, {recursive:true,force:true});
});

test('unconfigured second run copies all first flags and keeps its cache isolated', () => {
    const current = createCompilation(source, 1), second = createCompilation(source, 2);
    expect(current.language.args).toEqual(['-std=c++20','-O0','-g','-D_GLIBCXX_DEBUG']);
    expect(getFlags(current)).toEqual(expect.arrayContaining(['DEBUG','CPH']));
    expect(second.language.args).toEqual(current.language.args);
    expect(getFlags(second)).toEqual(expect.arrayContaining(['DEBUG','CPH','-O0','-g','-D_GLIBCXX_DEBUG']));
    expect(path.dirname(current.binPath)).not.toBe(path.dirname(second.binPath));
    expect(current.cacheGroupPath).not.toBe(second.cacheGroupPath);
});

test('uses edited command and flags for run 2 without changing run 1', () => {
    jest.mocked(getLanguageProfiles).mockReturnValue({cpp:{enabled:true,template:'',command:'g++',args:'',
        secondaryCommand:'clang++',secondaryArgs:'-O2 -std=c++23'}});
    const optimized = createCompilation(source, 2);
    expect(optimized.language.compiler).toBe('clang++');
    expect(optimized.language.args).toEqual(['-O2','-std=c++23']);
    expect(createCompilation(source, 1).language.compiler).toBe('g++');
});

test('second output option and explicitly empty arguments do not change the first run', () => {
    jest.mocked(getLanguageProfiles).mockReturnValue({cpp:{enabled:true,template:'',command:'g++',args:'-g',
        outputArg:'-o',secondaryCommand:'clang++',secondaryArgs:'',secondaryOutputArg:'--output'}});
    const second = createCompilation(source, 2);
    expect(second.language.args).toEqual([]);
    expect(second.outputArg).toBe('--output');
    expect(getFlags(second)).toEqual(expect.arrayContaining(['--output','DEBUG','CPH']));
    expect(createCompilation(source, 1).outputArg).toBe('-o');
    expect(createCompilation(source, 1).language.args).toContain('-g');
});

test('run 2 retains quoted include paths, empty arguments and literal compiler quotes', () => {
    jest.mocked(getLanguageProfiles).mockReturnValue({cpp:{enabled:true,template:'',command:'g++',args:'',
        secondaryArgs:String.raw`-O2 -I"C:\My SDK\include" "" -DNAME=\"hello\"`}});
    expect(createCompilation(source, 2).language.args).toEqual([
        '-O2', String.raw`-IC:\My SDK\include`, '', '-DNAME="hello"',
    ]);
    expect(createCompilation(source, 1).language.args).toEqual(['-std=c++20','-O0','-g','-D_GLIBCXX_DEBUG']);
});

const compilerAvailable = spawnSync('g++', ['--version'], {windowsHide:true,encoding:'utf8'}).status === 0;
(compilerAvailable ? test : test.skip)('runs three configured profiles with independent compilation and output', () => {
    const runs = [
        {id:4,name:'调试',command:'g++',args:'-std=c++20 -g'},
        {id:7,name:'优化',command:'g++',args:'-std=c++20 -O2 -DSECOND_RUN'},
        {id:9,name:'检查',command:'g++',args:'-std=c++20 -DTHIRD_RUN'},
    ];
    jest.mocked(getLanguageProfiles).mockReturnValue({cpp:{enabled:true,template:'',command:'g++',args:'',runs}});
    const programs = runs.map(run => createCompilation(source, run.id));
    expect(new Set(programs.map(program => program.cacheGroupPath)).size).toBe(3);
    const outputs = programs.map(program => {
        execFileSync(program.language.compiler, getFlags(program), {windowsHide:true,timeout:20000});
        return execFileSync(program.binPath, [], {windowsHide:true,encoding:'utf8'}).trim();
    });
    expect(outputs).toEqual(['first','second','third']);
}, 45000);
(compilerAvailable ? test : test.skip)('actually compiles and executes both profiles with different behavior', () => {
    jest.mocked(getLanguageProfiles).mockReturnValue({cpp:{enabled:true,template:'',command:'g++',args:'',
        secondaryArgs:'-std=c++20 -O2 -DSECOND_RUN'}});
    const current = createCompilation(source, 1), optimized = createCompilation(source, 2);
    for (const program of [current, optimized])
        execFileSync(program.language.compiler, getFlags(program), {windowsHide:true,timeout:20000});
    expect(execFileSync(current.binPath, [], {windowsHide:true,encoding:'utf8'}).trim()).toBe('first');
    expect(execFileSync(optimized.binPath, [], {windowsHide:true,encoding:'utf8'}).trim()).toBe('second');
}, 45000);

(compilerAvailable ? test : test.skip)('both profiles compile quoted include paths and a string macro containing spaces', () => {
    const include = path.join(directory, 'My SDK include');
    fs.mkdirSync(include);
    fs.writeFileSync(path.join(include, 'fixture-header.hpp'), '#include <cstdio>\n');
    const quotedSource = path.join(directory, 'quoted source.cpp');
    fs.writeFileSync(quotedSource, '#include "fixture-header.hpp"\nint main(){std::puts(MESSAGE);}\n');
    const flags = `-std=c++20 -I"${include}" '-DMESSAGE="header with spaces"'`;
    jest.mocked(getLanguage).mockReturnValue({name:'cpp',compiler:'g++',args:parseCommandArguments(flags),skipCompile:false});
    jest.mocked(getLanguageProfiles).mockReturnValue({cpp:{enabled:true,template:'',command:'g++',args:flags,secondaryArgs:flags+' -O2'}});
    for (const profile of [1, 2] as const) {
        const program = createCompilation(quotedSource, profile);
        execFileSync(program.language.compiler, getFlags(program), {windowsHide:true,timeout:20000});
        expect(execFileSync(program.binPath, [], {windowsHide:true,encoding:'utf8'}).trim()).toBe('header with spaces');
    }
}, 45000);
