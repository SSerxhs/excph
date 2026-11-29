/** Get the problem name ( like 144C ) for a given Codeforces URL string. */
export const getProblemName = (problemUrl: string): string => {
    const regexPatterns = [
        /\/contest\/(\d+)\/problem\/(\w+)/,
        /\/gym\/(\d+)\/problem\/(\w+)/,
        /\/problemset\/problem\/(\d+)\/(\w+)/,
        /\/problemset\/gymProblem\/(\d+)\/(\w+)/,
        /\/problemsets\/acmsguru\/problem\/(\d+)\/(\w+)/,
    ];

    for (const regex of regexPatterns) {
        const match = problemUrl.match(regex);
        if (match) {
            return match[1] + match[2];
        }
    }

    return '';
};
