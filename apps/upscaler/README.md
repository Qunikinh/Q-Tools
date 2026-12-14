# 图片超分（UPSCALER）

## 功能

使用 Real-ESRGAN animevideov3 模型提升图片分辨率，按目标短边输出 480p、720p、1080p 或 2K 图片，保持原始比例，并支持透明通道、EXIF 方向和 PNG 输出。

## 操作方法

1. 打开 `/tools/upscaler/`，点击上传或拖入图片。
2. 在底部选择目标分辨率：`480p`、`720p`、`1080p` 或 `2K`。
3. 点击“开始处理”。
4. 处理完成后在右侧查看结果，点击右下角“下载”保存 PNG。

## 使用模型

- 模型：Real-ESRGAN `realesr-animevideov3` ncnn 模型
- 规格：x2 / x3 / x4，根据所需放大倍率自动选择
- 路径：`models/realesr-animevideov3-x*.bin` 与 `models/realesr-animevideov3-x*.param`
- 下载：模型文件不提交到仓库，启动时按 `manage/data/upscaler.json` 中的来源自动下载并校验
- 回退：模型推理异常时使用 Lanczos 缩放
