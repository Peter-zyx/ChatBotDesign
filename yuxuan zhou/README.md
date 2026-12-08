# MiniMate coursework — Yuxuan Zhou

MiniMate combines hands-free voice interaction with ambient light and acoustic sensing. This folder contains the software, environmental measurements and mechanical design files used for my Sensing and Internet of Things coursework.

| Material | Entry point |
| --- | --- |
| ESP32-S3 firmware | [Arduino sketch](code/firmware/MiniMate_Final/MiniMate_Final.ino) and [board settings](code/firmware/MiniMate_Final/README.md) |
| Mac service and web app | [Setup, pairing, speech and environmental logging](code/prototype/README.md) |
| iPhone app | [Xcode project](code/ios/MiniMate.xcodeproj) and [Swift sources](code/ios/MiniMate) |
| Electronics | [Pin connections](docs/wiring/MiniMate-Pin-Connections.md) and [schematic](docs/wiring/MiniMate-Schematic.pdf) |
| Environmental measurements | [Formal run](data/formal) and [separate 30-minute pilot](data/pilot) |
| Analysis | [Report calculations and charts](code/analysis/report_results.py) and [hourly summaries for a selected day](code/analysis/summarize_environment_day.py) |
| CAD | [Editable Fusion models and previews](cad/cad) and [STL, FDM and 3MF exports](cad/exports) |

## Data

The formal study started on 27 November 2026 at 21:57:46 UTC. Each daily CSV represents a consecutive 24-hour window. A row describes one observed second. The seven daily files contain all exported rows, including rows that fail the paired-sensor quality check. Day 7 contains only the header. Each adjacent JSON summary gives coverage, gaps and acquisition notes. The [merged CSV](data/formal/week-01.csv.gz) contains the same observations in a single gzip-compressed file. The pilot has its own CSV and summary.

Filter on `dual_valid == 1` to reproduce the report’s 440,493 valid seconds (122.36 hours). Coverage was 98.34% over the first five days and 72.83% across the planned seven-day interval. `light_adc` records relative light, `dark` is the firmware’s dark-state flag, and `active_fraction` gives the fraction of microphone windows that exceeded the acoustic threshold. The [collector documentation](code/prototype/README.md#environmental-data-collection) describes the other fields.

## Reproduce the results

Run the following from the repository root. Python 3.9 or later is sufficient for the numerical analysis.

```sh
cd "yuxuan zhou"
python3 code/analysis/report_results.py
```

The script reads the seven daily exports, checks their row counts against the collector summaries and prints the results as JSON. The [Day 3 CSV](data/formal/day-03.csv) contains the 06:00–11:00 UTC interval discussed in the report. Its 18,000 valid paired seconds had no active acoustic windows. Median raw light rose from 0 ADC counts in the first half-hour to 1,385 in the last.

For the two charts, run the following in the same folder with Matplotlib installed:

```sh
python3 code/analysis/report_results.py --figures figures
```

This writes `figures/formal-week.pdf` and `figures/day-03-morning.pdf`.

## CAD revisions

The [R1](cad/cad/MiniMate-Penguin-Head-R1.f3d), [R2-LDR](cad/cad/MiniMate-Penguin-Head-R2-LDR.f3d) and [R3-LCD](cad/cad/MiniMate-Penguin-Head-R3-LCD.f3d) Fusion files document the evolution of the head. The T1 frame tests the fit of the display. The B-series files are enclosure development and fit studies. Editable designs are supplied as Fusion archives. Printable exports include revision-specific STL geometry and printer-specific 3MF projects.
