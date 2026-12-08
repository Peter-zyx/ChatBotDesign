"""Create hourly aggregates and a trend chart alongside a MiniMate daily CSV.

Usage: python summarize_environment_day.py path/to/day-01.csv
Requires matplotlib. Uses the adjacent collector .summary.json for the study-day boundary.
"""
import argparse
import csv
import json
import math
from datetime import datetime, timedelta
from pathlib import Path
from statistics import median

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import matplotlib.dates as mdates


def summarize(source):
    summary = json.loads(source.with_suffix(".summary.json").read_text())
    start = datetime.fromisoformat(summary["start_utc"].replace("Z", "+00:00"))
    hours = [dict(light=[], windows=0, active=0, observed=0) for _ in range(24)]
    previous = -1
    with source.open(newline="") as handle:
        for row in csv.DictReader(handle):
            at = datetime.fromisoformat(row["utc"].replace("Z", "+00:00"))
            slot = math.floor((at - start).total_seconds())
            if not previous < slot < 86400:
                raise ValueError(f"Unexpected or duplicate second at {at}")
            previous = slot
            hour = hours[slot // 3600]
            hour["observed"] += 1
            if int(row["dual_valid"]):
                hour["light"].append(int(row["light_adc"]))
                hour["windows"] += int(row["mic_windows"])
                hour["active"] += int(row["active_windows"])
    valid = sum(len(h["light"]) for h in hours)
    if valid != summary["dual_valid_seconds"] or sum(h["observed"] for h in hours) != summary["rows"]:
        raise ValueError("CSV and collector summary disagree")
    records = []
    for i, h in enumerate(hours):
        n = len(h["light"])
        records.append(dict(hour_start_utc=(start + timedelta(hours=i)).isoformat(),
                            expected_seconds=3600, observed_seconds=h["observed"], dual_valid_seconds=n,
                            missing_seconds=3600-h["observed"], dual_coverage_pct=round(n/36, 3),
                            median_light_adc=median(h["light"]) if n else None,
                            active_audio_windows=h["active"], valid_audio_windows=h["windows"],
                            acoustic_active_pct=round(100*h["active"]/h["windows"], 4) if h["windows"] else None))
    with source.with_suffix(".hourly.csv").open("w", newline="") as handle:
        writer = csv.DictWriter(handle, records[0].keys())
        writer.writeheader()
        writer.writerows(records)

    mids = [start + timedelta(hours=i, minutes=30) for i in range(24)]
    fig, axes = plt.subplots(3, 1, figsize=(10, 6.3), sharex=True, layout="constrained")
    fig.suptitle(f"MiniMate   |   24 hours from {start:%d %b %Y, %H:%M:%S} GMT", x=.05, ha="left")
    for ax, key, title, color in zip(axes,
             ["median_light_adc", "acoustic_active_pct", "dual_coverage_pct"],
             ["Median light reading (ADC counts)", "Acoustically active windows (%)", "Seconds with both sensors valid (%)"],
             ["#176553", "#365f91", "#6d6072"]):
        ax.bar(mids, [v[key] if v[key] is not None else math.nan for v in records], width=.033, color=color)
        ax.set_title(title, loc="left", fontsize=11)
        ax.grid(axis="y", alpha=.16)
        ax.spines[["top","right"]].set_visible(False)
    axes[-1].set_ylim(0, 105)
    axes[-1].set_xlim(start, start+timedelta(days=1))
    axes[-1].xaxis.set_major_locator(mdates.HourLocator(byhour=range(0,24,3), tz=start.tzinfo))
    axes[-1].xaxis.set_major_formatter(mdates.DateFormatter("%H:%M", tz=start.tzinfo))
    axes[-1].set_xlabel("GMT  ·  one bar per study hour")
    fig.savefig(source.with_suffix(".hourly.png"), dpi=160)
    plt.close(fig)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", type=Path)
    summarize(parser.parse_args().csv)
