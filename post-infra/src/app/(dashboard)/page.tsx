"use client";

import './vps-editorial.css';
import Link from "next/link";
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

type MetricKey = "cpu" | "memory";

const POLL_INTERVAL_MS = 10_000;
const MAX_SAMPLES = 24;

export default function Dashboard() {
  const [metrics, setMetrics] = useState<SystemMetrics | null>(null);
  const [samples, setSamples] = useState<SystemMetrics[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");
  const [metricsRestricted, setMetricsRestricted] = useState(false);

  useEffect(() => {
    let isMounted = true;
    let shouldPoll = true;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    const loadMetrics = async () => {
      try {
        const response = await fetch("/api/smapi/SystemMetrics", { cache: "no-store" });
        if (response.status === 403) {
          shouldPoll = false;
          if (isMounted) {
            setMetrics(null);
            setSamples([]);
            setError("");
            setMetricsRestricted(true);
          }
          return;
        }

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
          if (shouldPoll) {
            timeoutId = setTimeout(loadMetrics, POLL_INTERVAL_MS);
          }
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

  if (metricsRestricted) {
    return (
      <div className="sm-editorial-vps">
        <header className="sm-vps-header sm-stitch-heading">
          <div><p className="sm-vps-kicker">Dashboard</p><h1>Your Workspace</h1></div>
        </header>
        <section className="sm-vps-panel" aria-labelledby="workspace-title">
          <h2 id="workspace-title">Facebook Pages</h2>
          <p>Open Facebook Pages to connect a Page or manage the Pages and queues in this account.</p>
          <Link href="/accounts/facebook">Open Facebook Pages</Link>
        </section>
      </div>
    );
  }

  return (
    <div className="sm-editorial-vps">
      <header className="sm-vps-header sm-stitch-heading">
        <div><p className="sm-vps-kicker">Dashboard</p><h1>VPS Performance</h1></div>
        <div className="sm-vps-health">
          <span data-health={error ? "Stale" : healthLabel}>{error ? "Stale data" : healthLabel}</span>
          {metrics && <span>Uptime {formatDuration(metrics.uptimeSeconds)}</span>}
        </div>
      </header>

      {error && <p className="sm-vps-error" role="status">{error}</p>}
      {isLoading && !metrics ? <p role="status">Loading VPS metrics...</p> : metrics && (
        <>
          <div className="sm-vps-trend-grid">
            <section className="sm-vps-panel sm-vps-stitch-chart" aria-labelledby="vps-trend-title">
              <header className="sm-vps-panel-heading">
                <h2 id="vps-trend-title">Resource Trend</h2>
                <div className="sm-vps-legend">
                  <Legend color="var(--vps-cpu)" label="CPU" />
                  <Legend color="var(--vps-ram)" label="RAM" />
                </div>
              </header>
              <TrendChart samples={samples} />
            </section>

            <section className="sm-vps-panel" aria-labelledby="vps-resources-title">
              <h2 id="vps-resources-title">Host Resources</h2>
              <div className="sm-vps-meters">
                <ResourceMeter title="CPU" value={formatPercent(metrics.cpu.usagePercent ?? 0) + " · " + metrics.processorCount + " vCPU"} percent={metrics.cpu.usagePercent ?? 0} />
                <ResourceMeter title="RAM" value={formatBytes(metrics.memory.usedBytes) + " / " + formatBytes(metrics.memory.totalBytes)} percent={metrics.memory.usagePercent} accent />
                <ResourceMeter title="Swap" value={formatBytes(metrics.memory.swapUsedBytes) + " / " + formatBytes(metrics.memory.swapTotalBytes)} percent={metrics.memory.swapUsagePercent} />
                <ResourceMeter title="Storage /" value={formatBytes(metrics.disk.usedBytes) + " / " + formatBytes(metrics.disk.totalBytes)} percent={metrics.disk.usagePercent} />
              </div>
            </section>
          </div>

          <section className="sm-vps-snapshot" aria-labelledby="vps-snapshot-title">
            <h2 id="vps-snapshot-title">Server Snapshot</h2>
            <dl className="sm-vps-snapshot-grid">
              <Signal label="Load average" value={[metrics.cpu.load1, metrics.cpu.load5, metrics.cpu.load15].map(formatLoad).join(", ")} />
              <Signal label="Storage free" value={formatBytes(metrics.disk.freeBytes)} />
              <Signal label="Network total" value={formatBytes(metrics.network.receivedBytes + metrics.network.transmittedBytes)} />
            </dl>
          </section>

          <section className="sm-vps-extra" aria-labelledby="vps-details-title">
            <h2 id="vps-details-title">More server details</h2>
            <dl className="sm-vps-extra-grid">
              <Signal label="RAM available" value={formatBytes(metrics.memory.availableBytes)} />
              <Signal label="Network received" value={networkRate ? formatBytes(networkRate.received) + "/s" : "—"} detail={formatBytes(metrics.network.receivedBytes) + " total"} />
              <Signal label="Network sent" value={networkRate ? formatBytes(networkRate.sent) + "/s" : "—"} detail={formatBytes(metrics.network.transmittedBytes) + " total"} />
              <Signal label="Hostname" value={metrics.hostname || "Unknown"} />
              <Signal label="OS" value={metrics.operatingSystem || "Unknown"} />
              <Signal label="Architecture" value={metrics.architecture || "Unknown"} />
              <Signal label="Processes" value={String(metrics.processCount)} />
              <Signal label="Last updated" value={formatDateTime(metrics.capturedAtUtc)} detail={"Refreshes every " + POLL_INTERVAL_MS / 1000 + "s"} />
            </dl>
            {!networkRate && <p className="sm-vps-note">Traffic rates need two consecutive samples.</p>}
          </section>
        </>
      )}
    </div>
  );
}

function ResourceMeter({ title, value, percent, accent = false }: { title: string; value: string; percent: number; accent?: boolean }) {
  return (
    <div className="sm-vps-meter-row" data-ram={accent}>
      <div className="sm-vps-meter-label"><strong>{title}</strong><span>{value}</span></div>
      <div className="sm-vps-meter" role="meter" aria-label={title + " usage"} aria-valuemin={0} aria-valuemax={100} aria-valuenow={clampPercent(percent)}>
        <span style={{ width: clampPercent(percent) + "%" }} />
      </div>
    </div>
  );
}

function TrendChart({ samples }: { samples: SystemMetrics[] }) {
  const series: Array<{ key: MetricKey; color: string; values: number[] }> = [
    { key: "cpu", color: "var(--vps-cpu)", values: samples.map((sample) => sample.cpu.usagePercent ?? 0) },
    { key: "memory", color: "var(--vps-ram)", values: samples.map((sample) => sample.memory.usagePercent) },
  ];
  const hasTrend = samples.length > 1;

  return (
    <div className="sm-vps-chart-shell">
      <div className="sm-vps-plot">
        {[100, 66, 33, 0].map((value) => (
          <div key={value} className="sm-vps-chart-gridline" style={{ top: `${100 - value}%` }} aria-hidden="true">
            <span>{value}%</span>
          </div>
        ))}
        {hasTrend ? (
          <svg className="sm-vps-chart-lines" viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="CPU and RAM usage over the displayed samples">
            {series.map((item) => (
              <polyline key={item.key} fill="none" points={toPolylinePoints(item.values)} stroke={item.color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
            ))}
          </svg>
        ) : <p className="sm-vps-chart-empty">Collecting trend samples…</p>}
      </div>
      {hasTrend && <div className="sm-vps-chart-times">
        {Array.from(new Set([0, 0.25, 0.5, 0.75, 1].map((fraction) => Math.round((samples.length - 1) * fraction)))).map((index) => (
          <span key={index}>{formatSampleTime(samples[index].capturedAtUtc)}</span>
        ))}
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
