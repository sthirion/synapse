/** "482913" as "482 913"; leading zeros are kept. */
export const groupCode = (code: string): string => `${code.slice(0, 3)} ${code.slice(3)}`;
