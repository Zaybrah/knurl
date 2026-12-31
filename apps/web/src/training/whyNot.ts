import { TrainingError } from "./trainingApi";

/** What a visitor reads when a yes didn't work. Only without an answer from the server can it be the connection. */
export function whyNot(e: unknown): string {
  const problem = e instanceof TrainingError ? e.problem : "failed";
  if (problem === "full") return "This server has no room for more pictures now. Nothing is saved.";
  // The owner turned it off, or it was his own once.
  if (problem === "refused")
    return "This phone can't be turned on here, so nothing new is saved. Ask the owner of this server.";
  if (problem === "too-many") return "That didn't work, and nothing is saved. Try again later.";
  return "That didn't work, and nothing is saved. Check the connection, and try again.";
}
