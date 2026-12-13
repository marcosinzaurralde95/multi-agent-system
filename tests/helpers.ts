import { resetMemoryForTests } from "../src/memory.js";
import { resetMessageBusForTests } from "../src/messageBus.js";
import { resetRevenueEngineForTests } from "../src/revenue.js";
import { resetLLMServiceForTests } from "../src/llmService.js";
import { resetConfigForTests } from "../src/config.js";
import { resetOrchestratorForTests } from "../src/orchestrator.js";
import { resetPersistenceForTests } from "../src/persistence.js";

export function resetAllSingletons(): void {
  // Reset persistence first so domain singletons reload from a clean in-memory DB.
  resetPersistenceForTests(":memory:");
  resetOrchestratorForTests();
  resetMemoryForTests();
  resetMessageBusForTests();
  resetRevenueEngineForTests();
  resetLLMServiceForTests();
  resetConfigForTests();
}
