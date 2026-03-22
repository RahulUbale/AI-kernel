/*
 * Rule-based AI agent for the Agentic Linux System Debugger.
 *
 * This module implements deterministic heuristics (no external APIs) to spot
 * common system issues such as CPU saturation, memory pressure, context switch
 * storms, and scheduling anomalies.
 */

/**
 * Convert the kernel load average fixed-point number into a float.
 * The kernel represents load averages in fixed-point with FSHIFT=11.
 */
function decodeLoadAvg(raw) {
  const FSHIFT = 11;
  return raw / (1 << FSHIFT);
}

/**
 * Build a map of previous task metrics keyed by pid.
 */
function buildPidMap(snapshot) {
  const map = new Map();
  if (!snapshot || !Array.isArray(snapshot.top_processes)) return map;
  for (const task of snapshot.top_processes) {
    map.set(task.pid, task);
  }
  return map;
}

/**
 * Analyze metrics using rule-based heuristics.
 */
function analyzeWithRules(metrics, previous) {
  const issues = [];

  if (!metrics) {
    return { detected: false, issues, summary: 'No metrics available' };
  }

  const delta = {
    seconds: null,
    jiffies: null,
    contextSwitchesPerSec: null,
  };

  if (previous && previous.jiffies && metrics.jiffies && previous.hz) {
    const deltaJiffies = metrics.jiffies - previous.jiffies;
    const deltaSecs = deltaJiffies / previous.hz;
    delta.seconds = Math.max(deltaSecs, 0.1);
    delta.jiffies = deltaJiffies;

    const ctxDelta = (metrics.context_switches || 0) - (previous.context_switches || 0);
    delta.contextSwitchesPerSec = ctxDelta / delta.seconds;

    if (delta.contextSwitchesPerSec > 5000) {
      issues.push({
        type: 'scheduling-issue',
        severity: 'high',
        rootCause: 'Very high context switch rate',
        reasoning: `The system is performing ${delta.contextSwitchesPerSec.toFixed(0)} context switches/sec (threshold 5000).`,
        suggestions: [
          'Inspect workloads for short-lived processes or heavy I/O.',
          'Use `perf sched record` / `perf sched latency` for deeper scheduling analysis.',
        ],
      });
    }
  }

  const mem = metrics.memory || {};
  if (mem.total_kb && mem.free_kb) {
    const freeRatio = mem.free_kb / mem.total_kb;
    if (freeRatio < 0.15) {
      issues.push({
        type: 'memory-pressure',
        severity: 'high',
        rootCause: 'Low free memory',
        reasoning: `Only ${(freeRatio * 100).toFixed(1)}% of RAM is free (< 15%).`,
        suggestions: [
          'Identify processes consuming high RSS memory.',
          'Check for kernel memory leaks or large caches.',
          'Consider adjusting swappiness or adding more RAM for test workloads.',
        ],
      });
    }
  }

  const pidMapPrev = buildPidMap(previous);
  const topProcesses = Array.isArray(metrics.top_processes) ? metrics.top_processes : [];

  const cpuHungry = [];
  const memGrowing = [];

  for (const task of topProcesses) {
    const prevTask = pidMapPrev.get(task.pid);
    const totalCpu = (task.utime || 0) + (task.stime || 0);
    const prevCpu = prevTask ? (prevTask.utime || 0) + (prevTask.stime || 0) : null;

    if (prevCpu !== null && delta.seconds) {
      const deltaCpu = totalCpu - prevCpu;
      const cpuPercent = (deltaCpu / (previous.hz * delta.seconds)) * 100;
      if (cpuPercent > 75) {
        cpuHungry.push({ pid: task.pid, comm: task.comm, cpuPercent });
      }
    }

    if (prevTask && typeof task.rss_kb === 'number' && typeof prevTask.rss_kb === 'number') {
      const deltaRss = task.rss_kb - prevTask.rss_kb;
      if (deltaRss > 0 && deltaRss / 1024 > 50) {
        memGrowing.push({ pid: task.pid, comm: task.comm, deltaRssKb: deltaRss });
      }
    }
  }

  if (cpuHungry.length) {
    const biggest = cpuHungry.sort((a, b) => b.cpuPercent - a.cpuPercent)[0];
    issues.push({
      type: 'cpu-bound',
      severity: 'high',
      rootCause: `Process ${biggest.comm} (pid ${biggest.pid}) is consuming ${biggest.cpuPercent.toFixed(1)}% CPU.`,
      reasoning: 'A single process is consistently using a high percentage of CPU across polling intervals.',
      suggestions: [
        'Use top/htop to confirm the process is the top consumer.',
        'Use perf or flamegraphs to locate hot functions.',
      ],
    });
  }

  if (memGrowing.length) {
    const biggest = memGrowing.sort((a, b) => b.deltaRssKb - a.deltaRssKb)[0];
    issues.push({
      type: 'memory-leak',
      severity: 'medium',
      rootCause: `Process ${biggest.comm} (pid ${biggest.pid}) increased RSS by ${biggest.deltaRssKb} KB since last check.`,
      reasoning: 'A process is steadily growing its resident set size, which can indicate a memory leak or cache growth.',
      suggestions: [
        'Monitor this process over a longer window to confirm growth.',
        'Inspect the process with pmap or /proc/<pid>/smaps.',
      ],
    });
  }

  // Simplified I/O wait heuristic: low CPU but elevated load average.
  if (metrics.load_avg && Array.isArray(metrics.load_avg) && metrics.load_avg.length >= 1) {
    const load = decodeLoadAvg(metrics.load_avg[0]);
    const cpuCount = require('os').cpus().length || 1;
    if (load > cpuCount * 2 && !cpuHungry.length) {
      issues.push({
        type: 'io-wait',
        severity: 'medium',
        rootCause: 'Load average is high while no process is saturating CPU, which is often I/O bound.',
        reasoning: `Load average ${load.toFixed(2)} exceeds expected for ${cpuCount} CPUs.`,
        suggestions: [
          'Use iostat or sar to inspect I/O wait time.',
          'Check for storage latency or saturated disks.',
        ],
      });
    }
  }

  const summary = issues.length
    ? `Detected ${issues.length} potential issue(s).`
    : 'No obvious issues detected based on current heuristics.';

  return { detected: issues.length > 0, issues, summary, delta };
}

module.exports = {
  analyzeWithRules,
};
