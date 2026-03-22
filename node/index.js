/*
 * Agentic Linux System Debugger - Node.js Backend
 *
 * This service polls /proc/agent_monitor (provided by the kernel module)
 * and routes structured metrics to AI analysis modules.
 *
 * Requirements:
 *  - Use built-in Node.js modules (no external dependencies)
 *  - Poll every 5 seconds
 *  - Gracefully handle errors and missing /proc entries
 */

const fs = require('fs');
const path = require('path');

// The AI analysis modules live in the workspace root under /ai.
const { analyzeWithRules } = require('../ai/ruleAgent');
const { analyzeWithLLM } = require('../ai/llmAgent');

const PROC_PATH = '/proc/agent_monitor';
const POLL_INTERVAL_MS = 5000;

let previousSnapshot = null;

/**
 * Load environment variables from a `.env` file in the node/ folder.
 * This is intentionally small and dependency-free.
 */
function loadDotEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;

  try {
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const [key, ...rest] = trimmed.split('=');
      if (!key) continue;
      const value = rest.join('=').trim();
      // Don't override already-set environment variables.
      if (!process.env[key] && value) {
        process.env[key] = value;
      }
    }
  } catch (err) {
    log('Failed to load .env file:', err.message || err);
  }
}

loadDotEnv();

/**
 * Basic structured logger that prefixes every line with a timestamp.
 */
function log(...args) {
  const now = new Date().toISOString();
  console.log(`[${now}]`, ...args);
}

/**
 * Reads /proc/agent_monitor and returns the parsed JSON object.
 */
function readMetrics() {
  const raw = fs.readFileSync(PROC_PATH, 'utf8');
  try {
    return JSON.parse(raw);
  } catch (err) {
    // Some kernel modules may add trailing commas or other noise.
    // In that case, try to recover by stripping trailing commas.
    const cleaned = raw.replace(/,\s*\]/g, ']').replace(/,\s*\}/g, '}');
    return JSON.parse(cleaned);
  }
}

/**
 * Main polling loop.
 */
async function pollLoop() {
  try {
    const metrics = readMetrics();

    // 1) Rule-based analysis (fast, deterministic)
    const ruleAnalysis = analyzeWithRules(metrics, previousSnapshot);
    log('Rule-based analysis:', JSON.stringify(ruleAnalysis, null, 2));

    // 2) LLM-based analysis (optional, requires OLAMA_API_KEY)
    if (process.env.OLAMA_API_KEY) {
      try {
        const llmAnalysis = await analyzeWithLLM(metrics, previousSnapshot);
        log('LLM-based analysis:', JSON.stringify(llmAnalysis, null, 2));
      } catch (llmErr) {
        log('LLM analysis failed:', llmErr.message || llmErr);
      }
    } else {
      log('OLAMA_API_KEY not set. Skipping LLM-based analysis.');
    }

    previousSnapshot = metrics;
  } catch (err) {
    if (err.code === 'ENOENT') {
      log(`Proc entry not found: ${PROC_PATH}. Is the kernel module loaded?`);
    } else {
      log('Failed to read or parse metrics:', err.message || err);
    }
  }
}

/**
 * Start the polling loop.
 */
function start() {
  log('Starting Agentic Linux System Debugger backend');
  pollLoop();
  setInterval(pollLoop, POLL_INTERVAL_MS);
}

start();
