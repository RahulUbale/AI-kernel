// SPDX-License-Identifier: GPL-2.0
/*
 * agent_monitor.c - A simple kernel module that exposes system-level metrics
 * via /proc/agent_monitor.
 *
 * The goal is to provide a lightweight, safe view into:
 *  - memory usage (total/free/swap)
 *  - context switch counts
 *  - per-process CPU and memory statistics
 *
 * Data is emitted as JSON so that user-space consumers can parse it easily.
 */

#include <linux/init.h>
#include <linux/module.h>
#include <linux/kernel.h>
#include <linux/proc_fs.h>
#include <linux/seq_file.h>
#include <linux/sched/signal.h>
#include <linux/mm.h>
#include <linux/sched.h>
#include <linux/timekeeping.h>
#include <linux/jiffies.h>
#include <linux/uaccess.h>

#define PROC_NAME "agent_monitor"
#define TOP_TASKS 20

MODULE_LICENSE("GPL");
MODULE_AUTHOR("Agentic System Debugger");
MODULE_DESCRIPTION("Kernel module exposing system metrics for user-space monitoring");
MODULE_VERSION("0.1");

/*
 * task_snapshot: a small lightweight snapshot of a task that can be emitted
 * via procfs. We limit output size by only keeping the highest-CPU tasks.
 */
struct task_snapshot {
    pid_t pid;
    char comm[TASK_COMM_LEN];
    unsigned long utime;
    unsigned long stime;
    unsigned long nvcsw;
    unsigned long nivcsw;
    unsigned long rss_kb;
    unsigned long long total_time;
    long state;
};

/*
 * Escape a string for JSON output. This is intentionally conservative.
 */
static void escape_json_string(struct seq_file *m, const char *s)
{
    const char *p;
    for (p = s; *p; p++) {
        switch (*p) {
        case '\\':
            seq_puts(m, "\\\\");
            break;
        case '"':
            seq_puts(m, "\\\"");
            break;
        case '\n':
            seq_puts(m, "\\n");
            break;
        case '\r':
            seq_puts(m, "\\r");
            break;
        case '\t':
            seq_puts(m, "\\t");
            break;
        default:
            if ((unsigned char)*p < 0x20)
                seq_printf(m, "\\u%04x", (unsigned char)*p);
            else
                seq_putc(m, *p);
        }
    }
}

/*
 * Collect top-N tasks by total CPU time (utime + stime).
 *
 * This is intentionally approximate; it reads task struct counters under RCU
 * protection without grabbing task references. It is safe for read-only
 * monitoring.
 */
static int collect_top_tasks(
    struct task_snapshot *out,
    int max_out,
    unsigned long long *out_total_ctx_switches,
    unsigned long long *out_total_cpu_time,
    unsigned int *out_total_processes)
{
    struct task_struct *task;
    int count = 0;
    unsigned long long total_ctx_switches = 0;
    unsigned long long total_cpu_time = 0;
    unsigned int total_processes = 0;

    rcu_read_lock();
    for_each_process(task) {
        unsigned long utime = task->utime;
        unsigned long stime = task->stime;
        unsigned long total_time = utime + stime;
        unsigned long nvcsw = task->nvcsw;
        unsigned long nivcsw = task->nivcsw;
        unsigned long rss_kb = 0;
        struct mm_struct *mm = task->mm;
        unsigned long long combined = total_time;

        total_ctx_switches += nvcsw + nivcsw;
        total_cpu_time += combined;
        total_processes++;

        if (mm) {
            unsigned long rss = get_mm_rss(mm);
            rss_kb = (rss << (PAGE_SHIFT - 10));
        }

        if (count < max_out) {
            out[count].pid = task->pid;
            strscpy(out[count].comm, task->comm, TASK_COMM_LEN);
            out[count].utime = utime;
            out[count].stime = stime;
            out[count].nvcsw = nvcsw;
            out[count].nivcsw = nivcsw;
            out[count].rss_kb = rss_kb;
            out[count].state = task->state;
            out[count].total_time = combined;
            count++;
            continue;
        }

        /* Find the smallest total_time entry and replace if this task is larger */
        {
            int min_i = 0;
            unsigned long long min_time = out[0].total_time;
            int i;

            for (i = 1; i < max_out; i++) {
                if (out[i].total_time < min_time) {
                    min_time = out[i].total_time;
                    min_i = i;
                }
            }

            if (combined > min_time) {
                out[min_i].pid = task->pid;
                strscpy(out[min_i].comm, task->comm, TASK_COMM_LEN);
                out[min_i].utime = utime;
                out[min_i].stime = stime;
                out[min_i].nvcsw = nvcsw;
                out[min_i].nivcsw = nivcsw;
                out[min_i].rss_kb = rss_kb;
                out[min_i].state = task->state;
                out[min_i].total_time = combined;
            }
        }
    }
    rcu_read_unlock();

    /* Sort descending by total_time (biggest CPU consumers first). */
    if (count > 1) {
        int i, j;
        for (i = 0; i < count - 1; i++) {
            int max_i = i;
            for (j = i + 1; j < count; j++) {
                if (out[j].total_time > out[max_i].total_time)
                    max_i = j;
            }
            if (max_i != i) {
                struct task_snapshot tmp = out[i];
                out[i] = out[max_i];
                out[max_i] = tmp;
            }
        }
    }

    if (out_total_ctx_switches)
        *out_total_ctx_switches = total_ctx_switches;
    if (out_total_cpu_time)
        *out_total_cpu_time = total_cpu_time;
    if (out_total_processes)
        *out_total_processes = total_processes;

    return count;
}

static int agent_monitor_show(struct seq_file *m, void *v)
{
    struct sysinfo si;
    unsigned long long timestamp;
    unsigned long long total_context_switches = 0;
    unsigned long long total_cpu_time = 0;
    unsigned int total_processes = 0;
    struct task_snapshot top[TOP_TASKS];
    int top_count;
    unsigned long avenrun[3];
    unsigned long totalram_kb, freeram_kb, sharedram_kb, bufferram_kb, totalswap_kb, freeswap_kb;

    si_meminfo(&si);
    si_swapinfo(&si);
    get_avenrun(avenrun, 0);

    totalram_kb = (si.totalram << (PAGE_SHIFT - 10));
    freeram_kb = (si.freeram << (PAGE_SHIFT - 10));
    sharedram_kb = (si.sharedram << (PAGE_SHIFT - 10));
    bufferram_kb = (si.bufferram << (PAGE_SHIFT - 10));
    totalswap_kb = (si.totalswap << (PAGE_SHIFT - 10));
    freeswap_kb = (si.freeswap << (PAGE_SHIFT - 10));

    timestamp = ktime_get_real_seconds();

    top_count = collect_top_tasks(
        top,
        TOP_TASKS,
        &total_context_switches,
        &total_cpu_time,
        &total_processes);

    seq_puts(m, "{\n");
    seq_printf(m, "  \"timestamp\": %llu,\n", timestamp);
    seq_printf(m, "  \"jiffies\": %llu,\n", get_jiffies_64());
    seq_printf(m, "  \"hz\": %d,\n", HZ);
    seq_puts(m, "  \"memory\": {\n");
    seq_printf(m, "    \"total_kb\": %lu,\n", totalram_kb);
    seq_printf(m, "    \"free_kb\": %lu,\n", freeram_kb);
    seq_printf(m, "    \"shared_kb\": %lu,\n", sharedram_kb);
    seq_printf(m, "    \"buffer_kb\": %lu,\n", bufferram_kb);
    seq_printf(m, "    \"swap_total_kb\": %lu,\n", totalswap_kb);
    seq_printf(m, "    \"swap_free_kb\": %lu\n", freeswap_kb);
    seq_puts(m, "  },\n");

    seq_printf(m, "  \"context_switches\": %llu,\n", total_context_switches);
    seq_printf(m, "  \"process_count\": %u,\n", total_processes);
    seq_printf(m, "  \"load_avg\": [ %lu, %lu, %lu ],\n", avenrun[0], avenrun[1], avenrun[2]);
    seq_puts(m, "  \"top_processes\": [\n");

    for (int i = 0; i < top_count; i++) {
        seq_puts(m, "    {\n");
        seq_printf(m, "      \"pid\": %d,\n", top[i].pid);
        seq_puts(m, "      \"comm\": \"");
        escape_json_string(m, top[i].comm);
        seq_puts(m, "\",\n");
        seq_printf(m, "      \"state\": %ld,\n", top[i].state);
        seq_printf(m, "      \"utime\": %lu,\n", top[i].utime);
        seq_printf(m, "      \"stime\": %lu,\n", top[i].stime);
        seq_printf(m, "      \"nvcsw\": %lu,\n", top[i].nvcsw);
        seq_printf(m, "      \"nivcsw\": %lu,\n", top[i].nivcsw);
        seq_printf(m, "      \"rss_kb\": %lu\n", top[i].rss_kb);
        seq_puts(m, i == top_count - 1 ? "    }\n" : "    },\n");
    }

    seq_puts(m, "  ]\n");
    seq_puts(m, "}\n");

    return 0;
}

static int agent_monitor_open(struct inode *inode, struct file *file)
{
    return single_open(file, agent_monitor_show, NULL);
}

static const struct proc_ops agent_monitor_fops = {
    .proc_open = agent_monitor_open,
    .proc_read = seq_read,
    .proc_lseek = seq_lseek,
    .proc_release = single_release,
};

static int __init agent_monitor_init(void)
{
    proc_create(PROC_NAME, 0444, NULL, &agent_monitor_fops);
    pr_info("agent_monitor: module loaded, /proc/%s available\n", PROC_NAME);
    return 0;
}

static void __exit agent_monitor_exit(void)
{
    remove_proc_entry(PROC_NAME, NULL);
    pr_info("agent_monitor: module unloaded\n");
}

module_init(agent_monitor_init);
module_exit(agent_monitor_exit);
