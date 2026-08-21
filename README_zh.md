# Copy On Demand

【[English](./README.md) | 简体中文】

一键将当前文件复制到对应目标路径。支持为每个文件单独设置路径。

## 安装

把 `main.js` 和 `manifest.json` 放入 `.obsidian/plugins/copy-on-demand/`，启用插件。

## 使用

- `Ctrl+Shift+C`：复制当前笔记
- `Ctrl+Shift+D`：设置当前笔记的复制目标文件夹

首次使用需要先设置目标文件夹（全局或当前笔记）。

## 设置

- **全局目标文件夹**：未单独设置路径的笔记默认复制到这里
- **文件扩展名**：默认 `.md`，可改为 `.md,.txt` 等
- **独立路径**：为单个笔记指定路径，修改路径时旧文件移入伪回收站
- **伪回收站**：位于插件目录 `trash/`，左键预览，右键在文件管理器显示，可勾选永久删除

## 注意

- 修改笔记的独立路径时，如果目标路径已有同名文件，会弹出差异确认，选择是否覆盖
- 修改独立路径后，旧文件进伪回收站而非直接删除
- 快捷键冲突时在 Obsidian 设置里重新绑定

仓库地址：[https://github.com/verygood2024/copy-on-demand](https://github.com/verygood2024/copy-on-demand)