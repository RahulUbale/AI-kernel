# Agentic Linux System Debugger

A lightweight end-to-end system that monitors kernel-level metrics, collects them in user-space, and applies AI reasoning to detect and explain system issues.

## 🚀 Project Overview

This project is composed of three layers:

1. **Linux Kernel Layer (C)**
   - A kernel module (`kernel/agent_monitor.c`) exposes system metrics via `/proc/agent_monitor`.
   - Tracks memory, per-process CPU, context switches, and load averages.

2. **Node.js Backend Layer**
   - A Node.js service (`node/index.js`) polls `/proc/agent_monitor` and parses structured JSON.
   - It runs continuously and feeds metrics into AI analysis modules.

3. **Agentic AI Layer**
   - **Rule-based agent** (`ai/ruleAgent.js`) applies deterministic heuristics to spot issues.
   - **LLM-based agent** (`ai/llmAgent.js`) optionally calls the Olama API to generate richer insights.

---

## 🧩 Architecture (Text Diagram)

```
+-----------------+      read      +----------------+     analyze     +----------------+
| Linux Kernel    |  <---------->  | /proc/agent_   |  ---------->   | Rule-based     |
| Module (C)      |  (procfs JSON) | monitor (proc) |                | and LLM agents |
| (kernel/)       |                |                |                | (ai/)          |
+-----------------+                +----------------+                +----------------+
                                        ^
                                        |
                                        v
                                  +----------------+
                                  | Node.js backend|
                                  | (node/)        |
                                  +----------------+
```

---

## ✅ Prerequisites

- A **Linux environment** (a real kernel, WSL2 is supported, but kernel module must be compiled for the running kernel).
- **Kernel build headers** installed (e.g., `linux-headers-$(uname -r)` on Debian/Ubuntu).
- **Node.js 18+**.

---

## 🛠️ Setup & Run

### 1) Build and load the kernel module

```sh
cd kernel
make
sudo insmod agent_monitor.ko
```

Verify the proc entry exists:

```sh
cat /proc/agent_monitor | head
```

Unload:

```sh
sudo rmmod agent_monitor
```

---

### 2) Run the Node.js backend

You can run the backend from the root of the project using npm:

```sh
npm start
```

Or run directly from the node folder:

```sh
cd node
node index.js
```

If you want the LLM-based analysis, set:

1) Create a `.env` file under the `node/` folder:

```sh
cd node
cp .env.example .env
# Edit node/.env and set the API key:
# OLAMA_API_KEY=your_key_here
```

2) Run the service:

```sh
node index.js
```

> The service will automatically load `node/.env` and set `OLAMA_API_KEY` if it is not already set in your shell.

---

## 🔍 Example Output

The kernel module emits JSON like:

```json
{
  "timestamp": 1680000000,
  "jiffies": 123456789,
  "hz": 100,
  "memory": { ... },
  "context_switches": 123456,
  "load_avg": [512, 256, 128],
  "top_processes": [ ... ]
}
```

The Node.js service logs analysis like:

```
[2026-03-18T...Z] Rule-based analysis: { detected: true, ... }
```

---

## 📌 Project Structure

```
project-root/
  kernel/                # Linux kernel module source + build Makefile
  node/                  # Node.js backend service
  ai/                    # AI analysis modules + prompt design
  README.md              # This document
  .github/agents/        # Custom agent definitions for VS Code Copilot
```

---

## 🔮 Future Improvements

- Add **live delta tracking** for CPU and memory (keep history across several polls).
- Export metrics in **Prometheus** format and integrate with dashboards.
- Add a **secure RPC** (gRPC/REST) interface to query the latest analysis.
- Extend the kernel module with **per-cpu counters** and **IO statistics**.
- Add **unit tests** for the Node.js analysis layer.

---

## 📝 Notes

This is intended as a **production-quality demo**, but it is lightweight and easy to adapt. The kernel module is intentionally conservative to avoid impacting system stability.
