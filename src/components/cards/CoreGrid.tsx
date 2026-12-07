import { Sparkline } from "./Sparkline";
import { coreBlue } from "@/lib/format";

// One cell per logical core: a load bar, or a mini graph of its recent history.
export function CoreGrid({
  perCore,
  history,
  mode,
}: {
  perCore: number[];
  history: number[][];
  mode: "bars" | "graphs";
}) {
  return (
    <div className={mode === "graphs" ? "core-grid graphs" : "core-grid"}>
      {perCore.map((u, i) => (
        <div className="core-cell" key={i}>
          <div className="core-label">
            <span>N{i}</span>
            <span>{u.toFixed(0)}%</span>
          </div>
          {mode === "graphs" ? (
            <Sparkline values={history[i] ?? []} max={100} />
          ) : (
            <div className="core-track">
              <div
                className="core-fill"
                style={{ width: `${Math.min(u, 100).toFixed(0)}%`, background: coreBlue(u) }}
              />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
