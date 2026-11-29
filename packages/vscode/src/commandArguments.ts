/** Parse the argument field into argv, without a shell or variable expansion.
 * Quotes group adjacent text; ordinary path backslashes remain literal.
 */
export const parseCommandArguments = (value: string): string[] => {
    const args: string[] = [];
    let current = '';
    let quote: '"' | "'" | undefined;
    let started = false;
    for (let index = 0; index < value.length; index++) {
        const char = value[index];
        if (quote === "'") {
            if (char === "'") quote = undefined;
            else current += char;
            continue;
        }
        if (char === '\\') {
            let end = index;
            while (value[end] === '\\') end++;
            const count = end - index;
            const next = value[end];
            if (next === '"' || (!quote && next === "'")) {
                current += '\\'.repeat(Math.floor(count / 2));
                if (count % 2) {
                    current += next;
                    index = end;
                } else {
                    index = end - 1;
                }
            } else if (!quote && next !== undefined && /\s/.test(next) && count % 2) {
                current += '\\'.repeat(count - 1) + next;
                index = end;
            } else {
                current += '\\'.repeat(count);
                index = end - 1;
            }
            started = true;
            continue;
        }
        if (char === '"' || (!quote && char === "'")) {
            quote = quote === char ? undefined : char;
            started = true;
        } else if (!quote && /\s/.test(char)) {
            if (started) args.push(current);
            current = '';
            started = false;
        } else {
            current += char;
            started = true;
        }
    }
    if (quote) throw new Error(`参数中的${quote === '"' ? '双' : '单'}引号未闭合。`);
    if (started) args.push(current);
    return args;
};
