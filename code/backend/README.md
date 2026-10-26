# Supabase 后端

尚未创建项目、迁移或部署函数。计划使用 TypeScript Edge Functions 协调语音识别→GPT→语音合成，并将传感器特征和状态事件写入数据库。

后续在本目录初始化 Supabase CLI 工程，函数、数据库迁移和配置随代码版本管理。生产部署独立于开发电脑；本地开发服务不满足电脑关机验收。

- 外部 API 密钥存 Supabase Secrets，不写入固件或仓库。
- 设备需要鉴权与限流，数据库按访问角色设置策略；不能用公开的 publishable key 代替设备身份验证。
- 每轮独立请求，限制录音和回复长度并实现超时；不在 Edge Function 本地运行语音模型。
- 明确音频临时处理和清理策略；默认不长期保存原始音频或转写文字。
- 先实测运行限制、延迟、音频响应和费用，再扩大功能。

参考：[Edge Functions](https://supabase.com/docs/guides/functions)、[运行限制](https://supabase.com/docs/guides/functions/limits)。
