import type { ReactNode } from 'react';

/** Dark technical "figure" panel (ref: Ghost FIG. 01/02): grid field, mono corner labels, stat footer. */
export function FigureCard({
  index,
  title,
  children,
  stats,
}: {
  index: string;
  title: string;
  children: ReactNode;
  stats?: { label: string; value: ReactNode }[];
}) {
  return (
    <div className="figure grid-ink flex flex-col">
      <div className="flex items-center justify-between px-4 py-3 border-b border-edge-dark">
        <span className="figure-label inline-flex items-center gap-2">
          <span className="w-2 h-2 bg-sun inline-block" /> FIG. {index}
        </span>
        <span className="figure-label">{title}</span>
      </div>

      <div className="flex-1 px-4 py-6 flex items-center justify-center">{children}</div>

      {stats && stats.length > 0 && (
        <div className="grid border-t border-edge-dark" style={{ gridTemplateColumns: `repeat(${stats.length}, minmax(0,1fr))` }}>
          {stats.map((s) => (
            <div key={s.label} className="px-4 py-3 border-l border-edge-dark first:border-l-0">
              <div className="figure-label">{s.label}</div>
              <div className="font-mono text-[15px] text-cream mt-1 tabular-nums">{s.value}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
