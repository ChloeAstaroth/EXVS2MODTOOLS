# EXVS2MODTOOLS

EXVS2 机体 MOD 工作台 —— 本地运行的网页界面工具，用于查看、解包、导出、替换、导入、编辑并重新打包《机动战士高达 EXTREME VS 2》系列机体相关资源。

界面标题为 `EXVS2MODTOOLS`，副标题 `ChloeAstaroth`，顶部内置背景音乐播放器，右下角有 ModWiki 按钮（跳转到 exvs2mod.online）与 GitHub 图标（跳转到本仓库）。

## 功能

| 资源 | 支持的操作 |
| --- | --- |
| 机体脚本 `040msc` | 解包成 `2.c` / 把 `2.c` 打包回 `2.dscex` |
| 机体动作 `003motion` | 导出单个动作（原始 NUANMB 或带主体模型、蒙皮及动画的 FBX） / 替换 / 导入新动作 / 打包动作包 |
| 特效 `006effect` | 分组查看 / 导出 / 替换 / 导入 / 打包特效包 |
| 机体模型 `002chara` | 静态 FBX 与 PNG 预览和导出 / MATL 1.6 材质参数编辑 / 替换 / 导入 / 打包模型包 |
| Param 参数 `041cpm` | 8 种参数表字段级读写、条目复制/新建/删除、chrsysparam 动作系统表浏览编辑、导出·替换、打包参数包 |
| 镜头 `公共镜头包` | 浏览 / 编辑 4 张镜头表 / 导出·导入镜头 JSON / 替换镜头表 / 打包镜头包 |

所有生成文件（索引、导出、备份、日志、打包输出、临时解包）都写在所选工作区的 `EXVSMOD` 文件夹内，不会写到其它位置。

## 快速开始

### 方式一：直接运行成品

从 [Releases](https://github.com/ChloeAstaroth/EXVS2MODTOOLS/releases) 下载 `EXVS2MODTOOLS.exe`，双击即可，无需安装 Python。程序在后台启动本地服务，并用系统的 Microsoft Edge 或 Google Chrome 以「应用模式」弹出独立窗口；两者都没有时回退到默认浏览器。关闭窗口约 40 秒后自动退出，也可点右上角「退出」立即结束。

### 方式二：从源码运行

需要 Python 3.10+（开发时使用 3.13），仅依赖标准库；`pycparser` 已随源码附带。

```bash
cd app
python server.py            # 自动打开浏览器
python server.py --no-browser  # 只启动服务，手动访问 http://127.0.0.1:<端口>
```

## 使用流程

1. 点击顶部「索引全部机体」，填入工作区路径（例如解包后的 `NEW` 目录）。
2. 工作区可以直接是解包好的文件夹（`040msc/`、`003motion/`、`006effect/`、`002chara/`、`041cpm/`，旁带 `<包名>_structure.json`），也可以直接放官方 `.fhm2d` 文件；`.fhm2d` 会在首次打开对应机体时自动解包到 `EXVSMOD/work/`。
3. 索引完成后，首页统计卡显示各类资源数量，从列表进入对应机体即可查看、导出、替换与打包。

更详细的操作说明、目录约定与常见问题见 [`docs/README_使用说明.txt`](docs/README_使用说明.txt)。

## 目录结构

```
app/
  server.py           HTTP 服务与全部后端接口
  preview.py          模型/动作预览
  camera.py           镜头表读写
  msclang.py          MSC 脚本语言解析
  msclang_msc.py      MSC 反编译/编译
  msc_core*.py        MSC 核心逻辑
  exvs_native_truth.py
  xml_info.py
  pycparser/          随附的 C 解析器（解包 .c 用）
  tools/              exvs2-json.exe / fhm2d_tool.exe / mscdec.exe
  data/units.json     机体清单
  web/                单页前端（index.html / app.js / style.css / viewer.js / previewui.js）
  web/music/          两首背景音乐
dist/
  EXVS2MODTOOLS.exe   成品（PyInstaller 打包）
build_exe.py          一键重新打包脚本
release/gh_api.py     GitHub Release 发布辅助脚本
交接文档.md           面向后续 AI / 开发者的交接说明
docs/
  README_使用说明.txt  完整使用说明
```

## 说明

- 本项目为个人爱好性质的非官方工具，与游戏开发商、发行商无关；使用者需自行确保拥有相关资源的合法使用权。
- `app/web/music/` 下两首背景音乐仅用于本地界面演示，版权归各自权利人所有；公开发布/再分发时请自行评估或移除该目录。
- `app/tools/` 下的 exe 为第三方命令行工具，仅在本机由后端调用。

© 2026 ChloeAstaroth
