/** The last answer of each request whose section is left and come back to: it
 *  opens with it at once, at its full length, while the new one arrives.
 *  Only in memory, and only for whoever is signed in. */
const answers = new Map<string, unknown>();

export function lastAnswer<T>(key: string): T | undefined {
  return answers.get(key) as T | undefined;
}

export function keepAnswer(key: string, value: unknown) {
  answers.set(key, value);
}

/** Someone else may be signing in. */
export function forgetAnswers() {
  answers.clear();
}
