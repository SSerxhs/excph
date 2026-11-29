import type { OjId } from '@cph/protocol';
import { CodeforcesAdapter } from './codeforces';
import { AtCoderAdapter } from './atcoder';
import { CodeChefAdapter } from './codechef';
import { HduAdapter } from './hdu';
import { LuoguAdapter } from './luogu';
import { LibreOjAdapter } from './libreoj';
import { NowcoderAdapter } from './nowcoder';
import { PtaAdapter } from './pta';
import { QojAdapter } from './qoj';
import { VirtualJudgeAdapter } from './virtualjudge';
import { YosupoAdapter } from './yosupo';
import { KattisAdapter } from './kattis';
import { SpojAdapter } from './spoj';
import { HydroAdapter } from './hydro';
import { JisuankeAdapter } from './jisuanke';
import type { OjAdapter } from './types';

const adapters: Record<OjId, OjAdapter> = {
    codeforces: new CodeforcesAdapter(),
    nowcoder: new NowcoderAdapter(),
    luogu: new LuoguAdapter(),
    atcoder: new AtCoderAdapter(),
    qoj: new QojAdapter(),
    pta: new PtaAdapter(),
    libreoj: new LibreOjAdapter(),
    virtualjudge: new VirtualJudgeAdapter(),
    yosupo: new YosupoAdapter(),
    hdu: new HduAdapter(),
    codechef: new CodeChefAdapter(),
    kattis: new KattisAdapter(),
    spoj: new SpojAdapter(),
    hydro: new HydroAdapter(),
    jisuanke: new JisuankeAdapter(),
};

export const getAdapter = (id: OjId): OjAdapter => adapters[id];
