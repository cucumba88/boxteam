/** "marta@example.com" → "marta". */
export function shortName(email: string): string {
  return email.split("@")[0] || email;
}
