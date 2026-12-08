"""Reproduce the coverage, light/sound comparison and two environmental figures."""

import argparse
import csv
import json
from collections import defaultdict
from datetime import datetime, timedelta
from pathlib import Path
from statistics import mean, median


def utc(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def analyse(data):
    light_states = {"0": [], "1": []}
    five_minutes = defaultdict(list)
    morning = defaultdict(list)
    morning_active_windows = 0
    dark_seconds_with_activity = 0
    daily_counts = []
    summaries = sorted(data.glob("day-??.summary.json"))
    if len(summaries) != 7:
        raise ValueError("Expected seven formal day summaries")
    start = utc(json.loads(summaries[0].read_text())["start_utc"])
    morning_start = utc("2026-11-30T06:00:00Z")

    for path in summaries:
        summary = json.loads(path.read_text())
        observed = valid = 0
        with path.with_suffix("").with_suffix(".csv").open(newline="") as handle:
            for row in csv.DictReader(handle):
                observed += 1
                if row["dual_valid"] != "1":
                    continue
                valid += 1
                timestamp = utc(row["utc"])
                activity = float(row["active_fraction"])
                light_states[row["dark"]].append(activity)
                dark_seconds_with_activity += row["dark"] == "1" and int(row["active_windows"]) > 0
                interval = int((timestamp - start).total_seconds() // 300)
                five_minutes[interval].append((float(row["light_filtered_adc"]), activity))
                if morning_start <= timestamp < morning_start + timedelta(hours=5):
                    minute = int((timestamp - morning_start).total_seconds() // 60)
                    morning[minute].append((int(row["light_adc"]), activity))
                    morning_active_windows += int(row["active_windows"])
        if (observed, valid) != (summary["rows"], summary["dual_valid_seconds"]):
            raise ValueError(f"Counts disagree with {path.name}")
        daily_counts.append(valid)

    def raw_light(minutes):
        return [light for m in minutes for light, _ in morning[m]]

    total = sum(daily_counts)
    results = {
        "daily_valid_seconds": daily_counts,
        "valid_seconds": total,
        "valid_hours": total / 3600,
        "coverage_first_five_days_pct": 100 * sum(daily_counts[:5]) / (5 * 86400),
        "coverage_planned_week_pct": 100 * total / (7 * 86400),
        "dark_seconds_with_acoustic_activity": dark_seconds_with_activity,
        "light_states": {
            label: {"hours": len(values) / 3600, "mean_active_pct": 100 * mean(values)}
            for label, values in light_states.items()
        },
        "day3_0600_to_1100_utc": {
            "valid_seconds": sum(map(len, morning.values())),
            "first_half_hour_median_raw_adc": median(raw_light(range(30))),
            "last_half_hour_median_raw_adc": median(raw_light(range(270, 300))),
            "active_windows": morning_active_windows,
        },
    }
    return results, five_minutes, morning


def save_figures(destination, week, morning):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    destination.mkdir(parents=True, exist_ok=True)
    for detail, groups, span, name in (
        (False, week, 2016, "formal-week"),
        (True, morning, 300, "day-03-morning"),
    ):
        fig, axes = plt.subplots(2, 1, sharex=True, figsize=(7.1, 3.1), layout="constrained")
        x = [6 + i / 60 if detail else (i + 0.5) / 288 for i in range(span)]
        for channel, axis in enumerate(axes):
            aggregate = median if detail and channel == 0 else mean
            values = [
                aggregate(row[channel] for row in groups[i]) * (100 if channel else 1)
                if groups.get(i) else float("nan")
                for i in range(span)
            ]
            axis.plot(x, values, lw=1, color=("#295f7f", "#98481b")[channel])
            axis.set_ylabel(("Light (ADC)", "Active (%)")[channel])
        axes[-1].set_xlabel("30 November 2026 (hour UTC)" if detail else "Days since 27 November 2026, 21:57 UTC")
        fig.savefig(destination / f"{name}.pdf")
        plt.close(fig)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--data", type=Path, default=Path(__file__).resolve().parents[2] / "data" / "formal")
    cli.add_argument("--figures", type=Path, help="Write two PDF charts (requires matplotlib)")
    args = cli.parse_args()
    results, weekly, day3 = analyse(args.data)
    print(json.dumps(results, indent=2))
    if args.figures:
        save_figures(args.figures, weekly, day3)
