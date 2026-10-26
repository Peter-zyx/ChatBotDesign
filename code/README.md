# 软件开发

此目录目前只有开发边界说明，没有可运行实现或部署结果。

| 目录 | 内容 |
|---|---|
| [firmware](firmware/README.md) | ESP32-S3 音频、Wi-Fi、屏幕、传感器、按钮、舵机 |
| [backend](backend/README.md) | Supabase Edge Functions、设备鉴权、数据库迁移 |
| [dashboard](dashboard/README.md) | 浏览器状态和历史曲线界面 |
| [analysis](analysis/README.md) | 数据质量、融合对照与对话性能评估 |

首个共同里程碑：机器人上传自己的麦克风录音，经部署的云端后端返回 GPT 语音并从自己的喇叭播放；拔掉电脑连接后重复验收。

实现前约定设备ID、turn ID、音频格式/采样率、录音上限、分块方式、错误格式、超时和重试去重；不要各自假定接口。详细架构见 [完整设计](../docs/project-plan.md)。
