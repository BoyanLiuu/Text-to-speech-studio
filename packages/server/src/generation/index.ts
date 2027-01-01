/**
 * Turning a claimed stage into a recording, and telling a worker to look.
 *
 * Exported as its own entry point because the web app needs `generationQueue` —
 * admission publishes a nudge after its transaction commits — while everything
 * else here belongs to the worker process.
 */
export {
  createGenerationQueue,
  generationQueue,
  type GenerationQueue,
} from "./queue.ts";
