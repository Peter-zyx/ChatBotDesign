# MiniMate 台架接线 v1 — 2026-11-07

[接线图 PNG](minimate-wiring-v1.png) · [可缩放 SVG](minimate-wiring-v1.svg)

范围：屏幕、麦克风、功放、喇叭。不是最终整机单电源方案，不含舵机和 ToF。ESP32 通过 Mac USB 供电；外部稳压 5V 给功放独立供电，正极不接 ESP32 或 3.3V 轨，负极与系统共地。屏幕沿用用户已经跑通的 3.3V 供电；新增音频和面包板分支尚未实机验证。

## 连接清单

|起点|终点|方式|
|---|---|---|
|ESP32 3V3①|屏幕 VCC|保留已验证直连|
|ESP32 3V3②|面包板 3.3V 红轨|公对母线分电|
|红轨|屏幕 LED、INMP441 VDD|两根独立分支，公对母线|
|ESP32 GND|屏幕 GND|可保留已验证直连|
|ESP32 另一 GND|面包板 GND 蓝轨|公对母线|
|蓝轨|INMP441 GND、L/R|独立分支；L/R=低选择左声道|
|蓝轨|外部 5V 电源负极|共地参考连接|
|GPIO10|屏幕 CS|直连|
|GPIO11|屏幕 SDI/MOSI|直连|
|GPIO12|屏幕 SCK|直连|
|GPIO13|屏幕 DC|直连|
|GPIO21|屏幕 RESET|直连|
|GPIO18|屏幕 SDO/MISO|直连|
|GPIO4|INMP441 SCK|直连|
|GPIO5|INMP441 WS|直连|
|GPIO6|INMP441 SD|直连；音频向 ESP32 输出|
|INMP441 SD 节点|100 kΩ → GND|条件下拉支路；已有板载电阻则不重复添加|
|GPIO7|MAX98357A BCLK|直连|
|GPIO15|MAX98357A LRC/LRCLK|直连|
|GPIO16|MAX98357A DIN|直连|
|外部稳压 5V 正极|MAX98357A VIN|可靠电源线，不走面包板长电源轨|
|外部稳压 5V 负极|MAX98357A GND|直接电源回路；另分支连接公共地|
|MAX98357A SPK+|喇叭 +|直接连接|
|MAX98357A SPK−|喇叭 −|直接连接，绝不接系统地|

红轨和蓝轨必须独立；同一电源轨若中间断开需确认后桥接，不能把蓝轨与红轨桥接。3V3①/②仅区分两个同名针脚，不是两份独立供电能力。麦克风模块需要先焊排针。屏幕触摸接口与 SD 卡接口不接。

## 功放配置待核对

AITRIP 模块的 SD/GAIN 板载上拉和配置尚无实物照片或电路图确认，不能照另一品牌的默认值宣称已经可直接播放。主信号、供电与喇叭连接如图；SD/GAIN 上电前按实物确认。麦克风模块 SD 到 GND 的板载下拉同样待检查。功放不是模拟输入，麦克风不能直接接功放 DIN。

## 依据

- 仓库 BOM 与用户确认的器件；屏幕由用户验证可显示，RESET 已改为21，MISO为18。
- [MAX98357A breakout 接口说明](https://learn.adafruit.com/adafruit-max98357-i2s-class-d-mono-amp/pinouts)：5V 供电支持3.3V信号，扬声器为桥接输出、负端不接地。此来源不代表 AITRIP 板载 SD/GAIN 配置已核实。
- [INMP441 原厂数据手册](https://product.tdk.com/system/files/dam/doc/product/sw_piezo/mic/mems-mic/data_sheet/inmp441.pdf)：电源范围、I²S、L/R 和 SD 下拉建议。

软件需按本表配置。当前表情程序只驱动屏幕，不包含音频固件。先单模块验证，再联调；供电分支改变后应复测屏幕 POWER 状态与可视输出。
