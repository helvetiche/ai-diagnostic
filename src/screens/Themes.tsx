import { useEffect } from "react";
import {
  CheckIcon,
  CpuIcon,
  GraphicsCardIcon,
  MemoryIcon,
  PaintBrushIcon,
  PaletteIcon,
  PlugsConnectedIcon,
} from "@phosphor-icons/react";

import { Screen } from "@/components/layout/Screen";
import { ResourceChart, type ChartPoint, type ChartSeries } from "@/components/ResourceChart";
import { formatBytes, formatPercent, formatRate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useTheme } from "@/theme/ThemeProvider";
import { ACCENTS } from "@/theme/theme";

const PREVIEW_SAMPLE_COUNT = 40;
const PREVIEW_BASE_TIME = Date.now() - (PREVIEW_SAMPLE_COUNT - 1) * 1000;

type PreviewSample = {
  sampledAt: number;
  cpu: number;
  gpu: number;
  memory: number;
  download: number;
  upload: number;
};

function clampPreview(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

const PREVIEW_SAMPLES: PreviewSample[] = Array.from(
  { length: PREVIEW_SAMPLE_COUNT },
  (_, index) => {
    const phase = index * 0.32;

    return {
      sampledAt: PREVIEW_BASE_TIME + index * 1000,
      cpu: clampPreview(34 + Math.sin(phase) * 18 + Math.sin(index * 0.7) * 6, 2, 98),
      gpu: clampPreview(26 + Math.sin(phase * 0.85 + 1.4) * 13, 2, 96),
      memory: clampPreview(52 + Math.sin(phase * 0.45) * 7 + index * 0.15, 2, 98),
      download: clampPreview(
        420_000 + Math.sin(phase * 1.3) * 260_000 + index * 9_000,
        24_000,
        4_000_000,
      ),
      upload: clampPreview(95_000 + Math.cos(phase * 1.1) * 65_000, 12_000, 2_000_000),
    };
  },
);

const PREVIEW_LATEST = PREVIEW_SAMPLES[PREVIEW_SAMPLES.length - 1] ?? null;

const PREVIEW_CPU_POINTS: ChartPoint[] = PREVIEW_SAMPLES.map(({ sampledAt, cpu }) => ({
  sampledAt,
  cpu,
}));

const PREVIEW_GPU_POINTS: ChartPoint[] = PREVIEW_SAMPLES.map(({ sampledAt, gpu }) => ({
  sampledAt,
  gpu,
}));

const PREVIEW_MEMORY_POINTS: ChartPoint[] = PREVIEW_SAMPLES.map(({ sampledAt, memory }) => ({
  sampledAt,
  memory,
}));

const PREVIEW_NETWORK_POINTS: ChartPoint[] = PREVIEW_SAMPLES.map(
  ({ sampledAt, download, upload }) => ({ sampledAt, download, upload }),
);

const PREVIEW_CPU_SERIES: ChartSeries[] = [
  { key: "cpu", label: "CPU", color: "var(--chart-1)", formatValue: formatPercent },
];

const PREVIEW_GPU_SERIES: ChartSeries[] = [
  { key: "gpu", label: "GPU", color: "var(--chart-1)", formatValue: formatPercent },
];

const PREVIEW_MEMORY_SERIES: ChartSeries[] = [
  { key: "memory", label: "Memory", color: "var(--chart-2)", formatValue: formatPercent },
];

const PREVIEW_NETWORK_SERIES: ChartSeries[] = [
  {
    key: "download",
    label: "Download",
    color: "var(--chart-download)",
    formatValue: formatRate,
  },
  { key: "upload", label: "Upload", color: "var(--chart-upload)", formatValue: formatRate },
];

function SectionHeading({
  icon: Icon,
  title,
}: {
  icon: typeof PaintBrushIcon;
  title: string;
}) {
  return (
    <div className="flex items-center gap-2">
      <Icon size={14} aria-hidden="true" />
      <h2 className="text-[13px] font-medium text-foreground">{title}</h2>
    </div>
  );
}

function PaletteSection() {
  const { accent, setAccent } = useTheme();

  return (
    <section className="flex flex-col gap-3">
      <SectionHeading icon={PaletteIcon} title="Accent palette" />

      <p className="text-[11px] leading-4 text-muted-foreground">
        Palettes change the accent only. Neutral surfaces and status colors stay fixed.
      </p>

      <div
        role="radiogroup"
        aria-label="Accent palette"
        className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
      >
        {ACCENTS.map((item) => {
          const active = accent === item.id;
          const swatch = item.swatch.dark;

          return (
            <button
              key={item.id}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => setAccent(item.id)}
              className={cn(
                "flex min-h-14 items-center gap-3 border px-4 py-3 text-left transition-colors duration-[120ms] ease-soft",
                active
                  ? "border-primary/40 bg-accent text-accent-foreground"
                  : "border-border bg-surface text-muted-foreground hover:bg-surface-muted hover:text-foreground",
              )}
            >
              <span
                aria-hidden="true"
                className="size-5 shrink-0 rounded-full border border-black/5 dark:border-white/10"
                style={{ backgroundColor: swatch }}
              />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-[12px] font-medium text-foreground">{item.label}</span>
                <span className="font-mono text-[10px] leading-4 tabular-nums text-muted-foreground">
                  {swatch}
                </span>
              </span>
              {active ? (
                <CheckIcon size={14} aria-hidden="true" className="shrink-0 text-primary" />
              ) : null}
            </button>
          );
        })}
      </div>
    </section>
  );
}

function PreviewSection() {
  if (!PREVIEW_LATEST) {
    return null;
  }

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <SectionHeading icon={PaintBrushIcon} title="Overview preview" />
        <p className="font-mono text-[10px] tracking-[0.06em] uppercase text-muted-foreground">
          Sample data
        </p>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <ResourceChart
          label="CPU"
          icon={<CpuIcon size={13} />}
          meta="Sample data"
          value={formatPercent(PREVIEW_LATEST.cpu)}
          data={PREVIEW_CPU_POINTS}
          series={PREVIEW_CPU_SERIES}
          emptyMessage="No samples"
          ariaLabel="Preview CPU usage graph with sample data"
          yDomain={[0, 100]}
          yTickFormatter={formatPercent}
        />

        <ResourceChart
          label="GPU"
          icon={<GraphicsCardIcon size={13} />}
          meta="Sample data"
          value={formatPercent(PREVIEW_LATEST.gpu)}
          data={PREVIEW_GPU_POINTS}
          series={PREVIEW_GPU_SERIES}
          emptyMessage="No samples"
          ariaLabel="Preview GPU usage graph with sample data"
          yDomain={[0, 100]}
          yTickFormatter={formatPercent}
        />

        <ResourceChart
          label="Memory"
          icon={<MemoryIcon size={13} />}
          meta="Sample data"
          value={formatPercent(PREVIEW_LATEST.memory)}
          data={PREVIEW_MEMORY_POINTS}
          series={PREVIEW_MEMORY_SERIES}
          emptyMessage="No samples"
          ariaLabel="Preview memory usage graph with sample data"
          yDomain={[0, 100]}
          yTickFormatter={formatPercent}
        />

        <ResourceChart
          label="Network"
          icon={<PlugsConnectedIcon size={13} />}
          meta="Sample data"
          value={formatRate(PREVIEW_LATEST.download)}
          data={PREVIEW_NETWORK_POINTS}
          series={PREVIEW_NETWORK_SERIES}
          emptyMessage="No samples"
          ariaLabel="Preview network download and upload graph with sample data"
          yDomain={[0, "auto"]}
          yTickFormatter={(value) => formatBytes(value)}
        />
      </div>
    </section>
  );
}

export function Themes() {
  useEffect(() => {
    document.title = "Loupe AI - Themes";
  }, []);

  return (
    <Screen>
      <h1 className="sr-only">Themes</h1>
      <PaletteSection />
      <PreviewSection />
    </Screen>
  );
}
