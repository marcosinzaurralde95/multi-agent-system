import { resetMemoryForTests } from "../src/memory.js";
import { resetMessageBusForTests } from "../src/messageBus.js";
import { resetRevenueEngineForTests } from "../src/revenue.js";
import { resetLLMServiceForTests } from "../src/llmService.js";
import { resetConfigForTests } from "../src/config.js";
import { resetOrchestratorForTests } from "../src/orchestrator.js";

export function resetAllSingletons(): void {
  resetOrchestratorForTests();
  resetMemoryForTests();
  resetMessageBusForTests();
  resetRevenueEngineForTests();
  resetLLMServiceForTests();
  resetConfigForTests();
}
