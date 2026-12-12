/** Turns an unknown thrown value into text for the UI, a log, or a tool digest. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
