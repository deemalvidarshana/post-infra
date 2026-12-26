"use client";

import './vps-editorial.css';
import React, { useEffect, useMemo, useState } from "react";

interface SystemMetrics {
  capturedAtUtc: string;
  hostname: string;
  operatingSystem: string;
  architecture: string;
  processorCount: number;
  processCount: number;
  uptimeSeconds?: number;
  cpu: {
    usagePercent?: number;
    load1?: number;
    load5?: number;
    load15?: number;
  };
  memory: {
    totalBytes: number;
    usedBytes: number;
    availableBytes: number;
    usagePercent: number;
    swapTotalBytes: number;
    swapUsedBytes: number;
    swapFreeBytes: number;
    swapUsagePercent: number;
  };
  disk: {
    path: string;
    fileSystem?: string;
    totalBytes: number;
    usedBytes: number;
    freeBytes: number;
    usagePercent: number;
  };
  network: {
    receivedBytes: number;
    transmittedBytes: number;
  };
}

type MetricKey = "cpu" | "memory" | "swap" | "disk";

const POLL_INTERVAL_MS = 10_000;
const MAX_SAMPLES = 24;

export default function Dashboard() {
  const [metrics, setMetrics] = useState<SystemMetrics | null>(null);
  const [samples, setSamples] = useState<SystemMetrics[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let isMounted = true;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    const loadMetrics = async () => {
      try {
        const response = await fetch("/api/smapi/SystemMetrics", { cache: "no-store" });
        const data = await response.json();

        if (!response.ok) {
          throw new Error(data?.message || `Metrics request failed with status ${response.status}.`);
        }

        if (!isMounted) {
          return;
        }

        setMetrics(data);
        setSamples((current) => [...current, data].slice(-MAX_SAMPLES));
        setError("");
      } catch (loadError) {
        if (isMounted) {
          setError(loadError instanceof Error ? loadError.message : "Could not load VPS metrics.");
        }
      } finally {
        if (isMounted) {
          setIsLoading(false);
          timeoutId = setTimeout(loadMetrics, POLL_INTERVAL_MS);
        }
      }
    };

    void loadMetrics();

    return () => {
      isMounted = false;
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
    };
  }, []);

  const healthLabel = useMemo(() => {
    if (!metrics) {
      return "Loading";
    }

    const hottestMetric = Math.max(
      metrics.cpu.usagePercent ?? 0,
      metrics.memory.usagePercent,
      metrics.memory.swapUsagePercent,
      metrics.disk.usagePercent
    );

    if (hottestMetric >= 90 || (metrics.cpu.load1 ?? 0) > metrics.processorCount * 1.5) {
      return "Needs attention";
    }

    if (hottestMetric >= 75 || (metrics.cpu.load1 ?? 0) > metrics.processorCount) {
      return "Busy";
    }

    return "Healthy";
  }, [metrics]);

  const networkRate = getNetworkRate(samples);

  return (
    <div className="sm-editorial-vps flex flex-col gap-6">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="sm-eyebrow">Workspace / Overview</p>
          <h1 className="sm-facebook-title mb-2 font-semibold">VPS Performance</h1>
          <p className="text-sm text-neutral-500">Resource usage, server health, and network activity.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className={`rounded-full border px-3 py-1 text-[10px] font-bold uppercase tracking-widest ${healthClass(healthLabel)}`}>
            {healthLabel}
          </span>
          <span className="rounded-full border border-white/10 bg-white/5 px-3 py-1 text-[10px] font-bold uppercase tracking-widest text-neutral-300">
            Auto refresh {POLL_INTERVAL_MS / 1000}s
          </span>
          {metrics && <span className="text-xs tabular-nums text-neutral-500">Updated {formatSampleTime(metrics.capturedAtUtc)}</span>}
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
          {error}
        </div>
      )}

      {isLoading && !metrics ? (
        <div className="glass-panel rounded-xl border border-white/5 p-6 text-sm text-neutral-400">
          Loading VPS metrics...
        </div>
      ) : metrics ? (
        <>
          <section className="sm-vps-metrics" aria-label="Current resource usage">
            <MetricCard
              title="CPU Usage"
              value={`${formatPercent(metrics.cpu.usagePercent ?? 0)}`}
              detail={`${metrics.processorCount} vCPU • Load ${formatLoad(metrics.cpu.load1)}`}
              percent={metrics.cpu.usagePercent ?? 0}
              accent="blue"
            />
            <MetricCard
              title="RAM Usage"
              value={formatPercent(metrics.memory.usagePercent)}
              detail={`${formatBytes(metrics.memory.usedBytes)} / ${formatBytes(metrics.memory.totalBytes)}`}
              percent={metrics.memory.usagePercent}
              accent="emerald"
            />
            <MetricCard
              title="Swap Usage"
              value={formatPercent(metrics.memory.swapUsagePercent)}
              detail={`${formatBytes(metrics.memory.swapUsedBytes)} / ${formatBytes(metrics.memory.swapTotalBytes)}`}
              percent={metrics.memory.swapUsagePercent}
              accent="amber"
            />
            <MetricCard
              title="Root storage"
              value={formatPercent(metrics.disk.usagePercent)}
              detail={`${formatBytes(metrics.disk.usedBytes)} / ${formatBytes(metrics.disk.totalBytes)}`}
              percent={metrics.disk.usagePercent}
              accent="purple"
            />
          </section>
          <div className="sm-vps-trend-grid">
            <section className="sm-vps-chart glass-panel" aria-labelledby="vps-trend-title">
              <header className="sm-vps-panel-heading">
                <div>
                  <h2 id="vps-trend-title">Resource Trend</h2>
                  <p>{samples.length === 1 ? "1 sample" : `${samples.length} samples`} · Sampled every {POLL_INTERVAL_MS / 1000}s</p>
                </div>
                <div className="sm-vps-legend">
                  <Legend color="var(--vps-cpu)" label="CPU" />
                  <Legend color="var(--vps-ram)" label="RAM" />
                  <Legend color="var(--vps-swap)" label="Swap" />
                  <Legend color="var(--vps-disk)" label="Disk" />
                </div>
              </header>
              <TrendChart samples={samples} />
            </section>

            <section className="sm-vps-signals glass-panel" aria-labelledby="vps-signals-title">
              <header className="sm-vps-panel-heading"><div><h2 id="vps-signals-title">Server Signals</h2><p>Headroom, uptime, and traffic</p></div></header>
              <dl className="sm-vps-signal-list">
                <Signal label="Uptime" value={formatDuration(metrics.uptimeSeconds)} />
                <Signal label="RAM available" value={formatBytes(metrics.memory.availableBytes)} />
                <Signal label="Root storage free" value={formatBytes(metrics.disk.freeBytes)} />
                <Signal label="Load average" value={[metrics.cpu.load1, metrics.cpu.load5, metrics.cpu.load15].map(formatLoad).join(" / ")} detail="1, 5, and 15 minutes" />
                <Signal label="Network received" value={networkRate ? formatBytes(networkRate.received) + "/s" : "—"} detail={formatBytes(metrics.network.receivedBytes) + " total"} />
                <Signal label="Network sent" value={networkRate ? formatBytes(networkRate.sent) + "/s" : "—"} detail={formatBytes(metrics.network.transmittedBytes) + " total"} />
              </dl>
              {!networkRate && <p className="sm-vps-note">Traffic rates need two consecutive samples.</p>}
            </section>
          </div>

          <section className="sm-vps-snapshot glass-panel" aria-labelledby="vps-snapshot-title">
            <header className="sm-vps-panel-heading"><div><h2 id="vps-snapshot-title">Server Snapshot</h2><p>Host and runtime details</p></div></header>
            <dl className="sm-vps-snapshot-grid">
              <Signal label="Hostname" value={metrics.hostname || "Unknown"} />
              <Signal label="OS" value={metrics.operatingSystem || "Unknown"} />
              <Signal label="Architecture" value={metrics.architecture || "Unknown"} />
              <Signal label="Processes" value={String(metrics.processCount)} />
              <Signal label="Root filesystem" value={metrics.disk.fileSystem || "Unknown"} />
              <Signal label="Last updated" value={formatDateTime(metrics.capturedAtUtc)} />
            </dl>
          </section>
        </>
      ) : null}
    </div>
  );
}

function MetricCard({
  title,
  value,
  detail,
  percent,
  accent
}: {
  title: string;
  value: string;
  detail: string;
  percent: number;
  accent: "blue" | "emerald" | "amber" | "purple";
}) {

  return (
    <article className="sm-vps-metric glass-panel" data-accent={accent}>
      <div className="sm-vps-metric-heading">
        <h2>{title}</h2>
        <span className="sm-vps-metric-icon"><MetricIcon accent={accent} /></span>
      </div>
      <p className="sm-vps-value">{value}</p>
      <div className="sm-vps-meter" aria-hidden="true">
        <span style={{ width: `${clampPercent(percent)}%` }} />
      </div>
      <p className="sm-vps-metric-detail">{detail}</p>
    </article>
  );
}

const metricIconPaths = {
  blue: "M7 7h10v10H7z M10 10h4v4h-4z M9 3v4m6-4v4M9 17v4m6-4v4M3 9h4m-4 6h4m10-6h4m-4 6h4",
  emerald: "M3 7h18v10H3z M7 10v4m5-4v4m5-4v4M7 17v3m5-3v3m5-3v3",
  amber: "M3 8h17m-4-4 4 4-4 4M21 16H4m4-4-4 4 4 4",
  purple: "M4 5h16v6H4z M4 13h16v6H4z M7 8h1m-1 8h1",
} as const;

function MetricIcon({ accent }: { accent: keyof typeof metricIconPaths }) {
  return <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d={metricIconPaths[accent]} /></svg>;
}

function TrendChart({ samples }: { samples: SystemMetrics[] }) {
  const series: Array<{ key: MetricKey; color: string; values: number[] }> = [
    { key: "cpu", color: "var(--vps-cpu)", values: samples.map((sample) => sample.cpu.usagePercent ?? 0) },
    { key: "memory", color: "var(--vps-ram)", values: samples.map((sample) => sample.memory.usagePercent) },
    { key: "swap", color: "var(--vps-swap)", values: samples.map((sample) => sample.memory.swapUsagePercent) },
    { key: "disk", color: "var(--vps-disk)", values: samples.map((sample) => sample.disk.usagePercent) },
  ];
  const hasTrend = samples.length > 1;

  return (
    <div className="sm-vps-chart-shell">
      <div className="sm-vps-plot">
        {[100, 75, 50, 25, 0].map((value) => (
          <div key={value} className="sm-vps-chart-gridline" style={{ top: `${100 - value}%` }} aria-hidden="true">
            <span>{value}%</span>
          </div>
        ))}
        {hasTrend ? (
          <svg className="sm-vps-chart-lines" viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="CPU, RAM, swap and disk usage over the displayed samples">
            {series.map((item) => (
              <polyline key={item.key} fill="none" points={toPolylinePoints(item.values)} stroke={item.color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
            ))}
          </svg>
        ) : <p className="sm-vps-chart-empty">Collecting trend samples…</p>}
      </div>
      {hasTrend && <div className="sm-vps-chart-times">
        <span>{formatSampleTime(samples[0].capturedAtUtc)}</span>
        <span>{formatSampleTime(samples[samples.length - 1].capturedAtUtc)}</span>
      </div>}
    </div>
  );
}

function Legend({ color, label }: { color: string; label: string }) {
  return <span><i aria-hidden="true" style={{ backgroundColor: color }} />{label}</span>;
}

function Signal({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return <div className="sm-vps-signal"><dt>{label}</dt><dd>{value}{detail && <small>{detail}</small>}</dd></div>;
}

function formatSampleTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Unknown" : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function getNetworkRate(samples: SystemMetrics[]) {
  if (samples.length < 2) return null;
  const current = samples[samples.length - 1];
  const previous = samples[samples.length - 2];
  const seconds = (Date.parse(current.capturedAtUtc) - Date.parse(previous.capturedAtUtc)) / 1000;
  const received = current.network.receivedBytes - previous.network.receivedBytes;
  const sent = current.network.transmittedBytes - previous.network.transmittedBytes;
  const restarted = current.uptimeSeconds !== undefined && previous.uptimeSeconds !== undefined &&
    current.uptimeSeconds < previous.uptimeSeconds;
  if (restarted || !Number.isFinite(seconds) || seconds <= 0 || !Number.isFinite(received) ||
      !Number.isFinite(sent) || received < 0 || sent < 0) return null;
  return { received: received / seconds, sent: sent / seconds };
}

function toPolylinePoints(values: number[]) {
  if (values.length === 0) {
    return "";
  }

  if (values.length === 1) {
    const y = 100 - clampPercent(values[0]);
    return `0,${y} 100,${y}`;
  }

  return values.map((value, index) => {
    const x = (index / (values.length - 1)) * 100;
    const y = 100 - clampPercent(value);
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  }).join(" ");
}

function clampPercent(value: number) {
  return Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0));
}

function formatPercent(value: number) {
  return `${clampPercent(value).toFixed(1)}%`;
}

function formatLoad(value?: number) {
  return typeof value === "number" ? value.toFixed(2) : "N/A";
}

function formatBytes(value?: number) {
  if (!value || value <= 0) {
    return "0 B";
  }

  const units = ["B", "KB", "MB", "GB", "TB"];
  let nextValue = value;
  let unitIndex = 0;

  while (nextValue >= 1024 && unitIndex < units.length - 1) {
    nextValue /= 1024;
    unitIndex += 1;
  }

  return `${nextValue >= 10 || unitIndex === 0 ? nextValue.toFixed(0) : nextValue.toFixed(1)} ${units[unitIndex]}`;
}

function formatDuration(seconds?: number) {
  if (!seconds || seconds < 0) {
    return "Unknown";
  }

  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);

  if (days > 0) {
    return `${days}d ${hours}h ${minutes}m`;
  }

  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }

  return `${minutes}m`;
}

function formatDateTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Unknown" : date.toLocaleString();
}

function healthClass(label: string) {
  if (label === "Healthy") {
    return "border-emerald-400/20 bg-emerald-500/10 text-emerald-200";
  }

  if (label === "Busy") {
    return "border-amber-400/20 bg-amber-500/10 text-amber-200";
  }

  if (label === "Needs attention") {
    return "border-red-400/20 bg-red-500/10 text-red-200";
  }

  return "border-white/10 bg-white/5 text-neutral-300";
}
