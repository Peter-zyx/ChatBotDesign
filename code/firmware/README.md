# ESP32-S3 固件

已有独立的 [MiniMate_Faces 表情原型](MiniMate_Faces/README.md)，使用 Arduino ESP32 和 Adafruit GFX；本机编译通过，动画实机验收待完成。完整机器人固件尚未实现。

职责：2.4GHz Wi-Fi及重连；I²S录音/播放；SPI屏幕；I²C ToF；按钮；PWM舵机；本地融合与有界日志缓存。

先核对 Flash/PSRAM、板级引脚和供电，不直接套用其他板子的 pin map。录音时暂停转头，播放时不开始新录音；将播放/运动标记写入日志。开发配置不提交真实 Wi-Fi 密码或设备凭据。
