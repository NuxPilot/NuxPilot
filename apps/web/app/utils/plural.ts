/** "1 skill", "2 skills". */
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
