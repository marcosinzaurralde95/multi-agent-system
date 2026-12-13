import { createApp } from "../server.js";

// Vercel serverless entrypoint.
// Runs in on-demand mode (no background intervals). Use /api/tick for a processing pass.
const { app } = createApp({ startOrchestrator: false });

export default app;
