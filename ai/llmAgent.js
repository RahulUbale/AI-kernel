/*
 * LLM-based AI agent for the Agentic Linux System Debugger.
 *
 * This module sends a structured prompt and system metrics to an LLM via
 * the Olama API and returns a JSON-parsable analysis output.
 *
 * Usage:
 *   export OLAMA_API_KEY="..."
 *   node node/index.js
 */

const fs = require('fs');
const path = require('path');
const https = require('https');

const PROMPT_PATH = path.join(__dirname, 'prompt.md');

function loadPromptTemplate() {
  try {
    return fs.readFileSync(PROMPT_PATH, 'utf8');
  } catch (err) {
    throw new Error(`Failed to load prompt template: ${err.message}`);
  }
}

/**
 * Build the LLM prompt by injecting the latest metrics.
 */
function buildPrompt(metrics, previous) {
  const template = loadPromptTemplate();
  const input = {
    current: metrics,
    previous: previous || null,
  };

  return `${template.trim()}\n\n---\nINPUT:\n${JSON.stringify(input, null, 2)}\n---\nOUTPUT:`;
}

/**
 * Call the Olama API to generate analysis.
 *
 * Note: This implementation uses the public Olama API endpoint assumed to
 * be accessible at https://api.olama.com/v1/generate. Adjust as needed.
 */
function callOlama(prompt) {
  const apiKey = process.env.OLAMA_API_KEY;
  if (!apiKey) {
    throw new Error('OLAMA_API_KEY environment variable is not set');
  }

  const payload = JSON.stringify({
    model: 'llama2',
    prompt,
    max_tokens: 800,
    temperature: 0.4,
  });

  const options = {
    method: 'POST',
    hostname: 'api.olama.com',
    path: '/v1/generate',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload),
      Authorization: `Bearer ${apiKey}`,
    },
  };

  return new Promise((resolve, reject) => {
    const req = https.request(options, (res) => {
      let body = '';
      res.setEncoding('utf8');

      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          try {
            const parsed = JSON.parse(body);
            // Assumes the API returns { output: "..." } or similar.
            resolve(parsed);
          } catch (e) {
            reject(new Error(`Failed to parse Olama response: ${e.message}`));
          }
        } else {
          reject(new Error(`Olama API returned ${res.statusCode}: ${body}`));
        }
      });
    });

    req.on('error', (err) => reject(err));
    req.write(payload);
    req.end();
  });
}

async function analyzeWithLLM(metrics, previous) {
  const prompt = buildPrompt(metrics, previous);
  const result = await callOlama(prompt);
  return {
    prompt: prompt.slice(0, 200),
    raw: result,
  };
}

module.exports = {
  analyzeWithLLM,
};
