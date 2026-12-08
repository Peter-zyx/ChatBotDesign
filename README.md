# MiniMate

MiniMate is an ESP32-S3 desktop robot for hands-free conversation. Its face shows when it is listening or speaking. Ambient light controls the brightness of its face, and light and sound together determine when it displays its resting expression. A Mac handles speech processing and the web interface. A paired iPhone can display the conversation.

## Yuxuan Zhou’s coursework

**[Open the individual submission](yuxuan%20zhou/README.md)** for the implementation, environmental recordings in CSV format, CAD revisions and instructions for reproducing the report figures.

| Material | Files |
| --- | --- |
| Robot and companion software | [ESP32-S3 firmware](yuxuan%20zhou/code/firmware/MiniMate_Final), [Mac service and web app](yuxuan%20zhou/code/prototype), [iPhone app](yuxuan%20zhou/code/ios) |
| Sensor data | [Formal study](yuxuan%20zhou/data/formal), [merged CSV download](yuxuan%20zhou/data/formal/week-01.csv.gz), [pilot](yuxuan%20zhou/data/pilot) |
| Analysis | [Script used to reproduce the report results](yuxuan%20zhou/code/analysis/report_results.py) |
| Mechanical and electrical design | [Editable Fusion CAD](yuxuan%20zhou/cad/cad), [printable exports](yuxuan%20zhou/cad/exports), [wiring schematic](yuxuan%20zhou/docs/wiring/MiniMate-Schematic.pdf) |

## 团队设计记录

项目的早期方案、采购记录和协作资料保留在原目录中。

- [完整设计与分工](docs/project-plan.md)和[交付计划](docs/delivery-plan.md)
- [BOM 与预算](bom/README.md)和[采购复核](bom/purchase-check.md)
- [头部接线与测试步骤](docs/functions-by-peter.md)、[结构设计记录](model/README.md)和[早期软件方案](code/README.md)

## 协作约定

- 硬件/固件侧与云端/数据侧并行；音频格式、引脚、接口和供电变更先记录再联调。
- 提交 CAD 时保留源文件，导出文件标明版本；尺寸以收到的实物和实际装配为准。
- 不提交 API 密钥、Wi-Fi 密码、个人原始录音、数据库导出或未授权的课程原始文件。
- 在代码内读取本地环境变量；未来的 `.env.example` 只能使用占位值。
- 复用开源代码前核实许可证并记录来源；项目尚未选择自己的发布许可证，不代表已授予开源使用许可。
- 首次加入团队请先阅读 [交付计划](docs/delivery-plan.md) 和 [待确认事项](docs/project-plan.md#11-待确认与最终验收)。
