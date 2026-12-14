# Q-Tools

本地轻量工具集。一个进程、一个端口、一个导航页，按需加载各个工具。

当前注册：

- **图片超分** `/tools/upscaler/`：Real-ESRGAN + ncnn，提升分辨率与清晰度。
- **图片文字编辑** `/tools/pic-text-editor/`：OCR 识别文字与估计样式，编辑确认后重绘新图。

工具页采用左右两个横向长方形面板，目标分辨率、文字样式、主按钮、更换等控制项统一放在页面底部中央。界面使用系统 `Canvas/CanvasText` 颜色，自动跟随
浅色/深色模式，不使用独立主题色。

## 启动

conda 环境名 **`Q-Tools`**，路径：
`/home/qunikin/miniconda3/envs/Q-Tools`

```bash
cd /home/qunikin/Project/WorkSpace/Q-Tools
./run.sh
```

浏览器打开 **http://127.0.0.1:8000**。

`run.sh` 通过 `conda run -n Q-Tools` 启动，不需要 activation 文件。

`HOST`、`PORT` 可覆盖，例如 `PORT=8010 ./run.sh`。

安装依赖：

```bash
conda create -y -n Q-Tools -c conda-forge python=3.11
conda activate Q-Tools
pip install -r requirements.txt
```

图片文字编辑工具使用系统 fontconfig 字体（Noto CJK、AR PL、DejaVu、Liberation）；如果系统没有这些字体，会回退到 DejaVu Sans。

## 页面

### 导航页

`/` 是简洁的启动页：顶部搜索 + 从左上角开始排布的方形玻璃图标。支持跟随系统的
黑白配色。工具由 `manage/data/*.json` 注册，新增工具不需要改导航页 HTML。

### 按需启动

网关启动时只加载注册表，不导入任何工具代码：

1. 打开 `/`：只有静态导航页和 `/api/tools` 轻量接口。
2. 第一次打开 `/tools/<slug>/`：才导入并挂载对应工具的 FastAPI 子应用。
3. 第一次真正处理图片：才加载模型权重。
4. 没有独立工具端口，也没有常驻的多个 uvicorn 进程。

这样两个工具不会在启动时各自占内存；模型只在被使用后驻留在当前单进程内。

`/api/health` 可以看到工具的激活状态：

```json
{"status":"ok","tools":[{"slug":"upscaler","active":false},{"slug":"pic-text-editor","active":false}]}
```

## 模型依赖

- 各工具的模型统一放在 `apps/<module>/models/`，全部由 `.gitignore` 忽略，不提交到仓库。
- 模型路径、下载地址、文件大小和 SHA-256 写在对应工具的注册 JSON 中。
- 模型目录不需要手工创建；`manage/dependency.py` 在下载前会自动创建缺失的 `models/` 目录。
- 项目启动时由 `manage/dependency.py` 自动检查；缺失或校验失败的文件会重新下载。
- 下载临时文件写入同目录的 `.part` 文件，校验通过后原子替换，避免留下半文件。

手动检查或强制重新下载：

```bash
python -m manage.dependency
python -m manage.dependency --force
```

## 上传限制

- `apps/limitation.py` 对所有工具的上传文件统一限制 **30 MB**，并检查空文件；它不假设文件类型。
- 具体工具在自己的工程代码里校验所需格式。图片工具在解码失败时返回
  `输入的不是图片，无法处理`。

## 工具说明

### 图片超分

- 目标短边：480p / 720p / 1080p / 2K，比例不变。
- 按倍率自动选择 x2 / x3 / x4 模型，Lanczos 精确落尺寸并轻微锐化。
- 透明通道、EXIF 方向、PNG 输出。
- 本机 1280×720 → 1920×1080 约 6 秒。

### 图片文字编辑

- 上传图片后使用 RapidOCR 自动检测文字框，估计横排/竖排、字号、颜色和字重。
- 原图上的识别框带半透明填充和编号；可拖拽框选新增文字框，滚轮缩放，中键平移。
- 右侧以文字卡片确认内容；每处文字可单独设置字体、字号、字重、颜色、斜体和竖排。
- 生成新图时先用 LaMa 清除原文字区域，再用选定字体重新绘制，输出 PNG。
- OCR 对动漫风格、竖排日文等可能不准确，确认面板允许手动修改。

## 目录结构

```text
Q-Tools/
├── app.py                       # 单端口网关
├── manage/
│   ├── registry.py              # 读取 JSON 注册信息
│   ├── dependency.py            # 模型依赖检查/下载
│   ├── lazy.py                  # 按页面访问懒加载/挂载
│   └── data/
│       ├── upscaler.json
│       └── pic-text-editor.json
├── apps/
│   ├── limitation.py            # 共享文件大小限制
│   ├── upscaler/
│   │   ├── icon.svg             # 工具图标
│   │   ├── core.py              # 超分推理
│   │   ├── web.py               # 子应用 + API
│   │   ├── cli.py
│   │   ├── models/
│   │   └── page/                # 工具前端（相对路径资源）
│   └── pic_text_editor/
│       ├── icon.svg
│       ├── core.py
│       ├── inpaint.py
│       ├── web.py
│       ├── models/
│       └── page/
├── web/
│   ├── index.html               # 导航页
│   └── static/
├── requirements.txt
├── run.sh
└── THIRD_PARTY_NOTICES.md
```

## 新增工具

注册信息全部来自 `manage/data/*.json`，一个工具一个文件：

```json
{
  "slug": "example",
  "module": "example",
  "name": "示例工具",
  "subtitle": "Example",
  "description": "工具说明",
  "icon": "icon.svg",
  "tags": ["图片"],
  "order": 10,
  "models": [
    {
      "path": "models/example.onnx",
      "url": "https://example.com/example.onnx",
      "size": 123456,
      "sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
    }
  ]
}
```

新增步骤：

1. 新建 `apps/<module>/`（含 `__init__.py`），提供 `web.py`、`page/`、`models/` 和 `icon.svg`。
   文件格式校验由该工具自己负责。
2. 在 `manage/data/` 下新建一个 `<slug>.json`，字段含义：
   - `slug`：URL 路径，如 `example` → `/tools/example/`
   - `module`：`apps/` 下的 Python 包名
   - `icon`：工具目录内的 SVG 文件名
   - `order`：首页排序
3. 在注册 JSON 的 `models` 中声明所有模型文件；路径必须位于 `models/` 下，启动时自动校验和下载。
4. 无需修改 `app.py`、`manage/registry.py` 或首页 JS，网关自动读取并挂载。

图标统一为 `apps/<module>/<icon>.svg`，首页通过 `/tools/<slug>/icon.svg` 读取；
工具页使用相对路径 `icon.svg`。深色模式下由 CSS 自动反转黑白图标。

## CLI

```bash
python -m apps.upscaler.cli input.jpg -t 1080p -o output.png
```

## 说明

- 单 worker，模型推理串行；这是轻量、低内存优先的取舍。
- 两个工具共用 `Q-Tools` conda 环境和一份 `requirements.txt`。
- 许可信息见 `THIRD_PARTY_NOTICES.md`。
