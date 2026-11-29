import config from './config';
import { IS_TEST_STAGE } from './releaseStage';

export default (...args: any) => {
    if (
        IS_TEST_STAGE ||
        (process.env.NODE_ENV !== 'production' && config.debug)
    ) {
        console.log(...args);
    }
};
