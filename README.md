# Q-Tools

Q-Tools是一个轻量工具集，在保持方便快捷的前提下追求任务完成效果与品质。
![预览](asset/view.png)

## 部署与使用

### 安装依赖：
```bash
conda create -y -n Q-Tools -c conda-forge python=3.11
conda activate Q-Tools
pip install -r requirements.txt
```
### 启动项目：
```bash
cd /home/qunikin/Project/WorkSpace/Q-Tools
./run.sh
```
浏览器打开 http://127.0.0.1:8000。

`run.sh` 通过 `conda run -n Q-Tools` 启动，注意conda环境的命名。

### 加载模型
模型依赖会在启动时自动下载，如果出现问题，请执行以下操作：
```bash
#手动检查或强制重新下载：
python -m manage.dependency
python -m manage.dependency --force
```

### 激活状态
工具采用`manage`下的注册文件加载，未使用的状态下不激活以减少资源占用。`/api/health` 可以看到工具的激活状态：
```json
{"status":"ok","tools":[{"slug":"upscaler","active":false},{"slug":"pic-text-editor","active":false}]}
```

### 上传限制
`apps/limitation.py` 对所有工具的上传文件统一限制 **30 MB**，并检查空文件。


## 工具目录

- [图片超分(UPSCALER)](apps/upscaler/README.md)

- [图片文字编辑(TEXT EDITOR)](apps/pic_text_editor/README.md)

- [二次元人物扣取(ANIME CUTOUT)](apps/anime_cutout/README.md)

## 项目结构

```text
Q-Tools/
├── app.py
├── manage/
│   ├── registry.py              # 注册信息
│   ├── dependency.py            # 模型依赖检查
│   ├── lazy.py                  # 懒加载
│   └── data/
│       ├── <name>.json
│       └── ...
├── apps/
│   ├── limitation.py
│   ├── <name>/
│   │   ├── icon.svg             # 图标
│   │   ├── core.py              # 核心
│   │   ├── web.py               # 应用
│   │   ├── models/              # 模型
│   │   └── page/                # 前端
│   └── ...
├── web/
│   ├── index.html               # 导航页
│   └── static/
└── run.sh
```

## 新增工具
- 在`apps`下新建一个应用工具目录、`manage/data/`下新增JSON文件注册即可完成添加。`应用工具目录`必须文件可在上方项目结构查看，`注册文件`如下示例：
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
<!-- 

文件格式校验由该工具自己负责。
2. 在 `manage/data/` 下新建一个 `<slug>.json`，字段含义： -->
   - `slug`：URL 路径
   - `module`：`apps/` 下的 Python 包名
   - `icon`：图标文件名
   - `order`：首页排序
   - `tags`：工具类型
   - `models`：模型依赖，自动下载校验到`apps/<name>/` 

## 说明
- 许可信息见 `THIRD_PARTY_NOTICES.md`。
