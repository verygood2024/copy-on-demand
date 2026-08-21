const { Plugin, PluginSettingTab, Setting, Notice, TFile, Modal, MarkdownRenderer, FuzzySuggestModal } = require('obsidian');
const fs = require('fs');
const path = require('path');

// ========== 预览模态框 ==========
class PreviewModal extends Modal {
    constructor(app, plugin, title, content) {
        super(app);
        this.plugin = plugin;
        this.title = title;
        this.content = content;
    }

    onOpen() {
        const { contentEl, modalEl } = this;
        modalEl.style.width = '80vw';
        modalEl.style.maxHeight = '90vh';
        modalEl.style.display = 'flex';
        modalEl.style.flexDirection = 'column';

        const titleEl = contentEl.createEl('h2', { text: this.title });
        titleEl.style.marginBottom = '10px';
        titleEl.style.flexShrink = '0';

        const container = contentEl.createDiv();
        container.style.flex = '1';
        container.style.overflow = 'auto';
        container.style.padding = '0 10px';

        MarkdownRenderer.render(
            this.app,
            this.content,
            container,
            '',
            this.plugin
        );
    }

    onClose() {
        const { contentEl } = this;
        contentEl.empty();
    }
}

// ========== 差异确认模态框 ==========
class DiffConfirmModal extends Modal {
    constructor(app, title, diffText) {
        super(app);
        this.title = title;
        this.diffText = diffText;
        this.result = null;
        this.promise = new Promise((resolve) => {
            this.resolve = resolve;
        });
    }

    onOpen() {
        const { contentEl } = this;
        contentEl.createEl('h2', { text: this.title });

        const diffContainer = contentEl.createDiv();
        diffContainer.style.maxHeight = '400px';
        diffContainer.style.overflow = 'auto';
        diffContainer.style.whiteSpace = 'pre-wrap';
        diffContainer.style.fontFamily = 'monospace';
        diffContainer.style.fontSize = '12px';
        diffContainer.style.background = 'var(--background-secondary)';
        diffContainer.style.padding = '10px';
        diffContainer.style.borderRadius = '4px';
        diffContainer.style.marginBottom = '15px';
        diffContainer.setText(this.diffText);

        const buttonDiv = contentEl.createDiv();
        buttonDiv.style.display = 'flex';
        buttonDiv.style.justifyContent = 'flex-end';
        buttonDiv.style.gap = '10px';

        const cancelBtn = buttonDiv.createEl('button', { text: '取消' });
        cancelBtn.addEventListener('click', () => {
            this.result = false;
            this.close();
        });

        const confirmBtn = buttonDiv.createEl('button', { text: '覆盖', cls: 'mod-cta' });
        confirmBtn.addEventListener('click', () => {
            this.result = true;
            this.close();
        });
    }

    onClose() {
        this.resolve(this.result);
    }

    async getResult() {
        return this.promise;
    }
}

// ========== 文件选择器（用于在设置界面选择笔记文件） ==========
class FileSuggestModal extends FuzzySuggestModal {
    constructor(app, files, onChoose) {
        super(app);
        this.files = files;
        this.onChoose = onChoose;
    }

    getItems() {
        return this.files;
    }

    getItemText(file) {
        return file.path;
    }

    onChooseItem(file, evt) {
        this.onChoose(file);
    }
}

// ========== 默认设置 ==========
const DEFAULT_SETTINGS = {
    targetFolder: '',
    fileExtensions: ['.md'],
    fileMap: {}
};

// ========== 主插件类 ==========
class AutoCopyPlugin extends Plugin {
    async onload() {
        await this.loadSettings();

        this._settingsListeners = [];
        this.settingTab = null; // 将在添加设置标签页时赋值

        this.trashDir = this.getTrashDir();
        this.shell = this.getShell();

        this.addCommand({
            id: 'manual-copy-current-note',
            name: '复制当前笔记到目标路径',
            hotkeys: [{ modifiers: ['Ctrl', 'Shift'], key: 'c' }],
            callback: async () => {
                const file = this.app.workspace.getActiveFile();
                if (!file) {
                    new Notice('没有打开任何笔记');
                    return;
                }
                let targetFolder = this.settings.fileMap[file.path] || this.settings.targetFolder;
                if (!targetFolder) {
                    new Notice('未设置目标路径');
                    return;
                }
                await this.copyFile(file, targetFolder, false, null);
            }
        });

        this.addCommand({
            id: 'set-copy-path-for-current-note',
            name: '设置当前笔记的复制目标路径',
            hotkeys: [{ modifiers: ['Ctrl', 'Shift'], key: 'd' }],
            callback: async () => {
                const activeFile = this.app.workspace.getActiveFile();
                if (!activeFile) {
                    new Notice('没有打开任何笔记');
                    return;
                }
                await this.setTargetPathForFile(activeFile);
            }
        });

        // 创建设置标签页实例并保存引用
        this.settingTab = new AutoCopySettingTab(this.app, this);
        this.addSettingTab(this.settingTab);

        new Notice('Copy On Demand v1.0.0 已加载');
    }

    /**
     * 注册设置变更监听器（保留备用）
     */
    onSettingsChanged(listener) {
        this._settingsListeners.push(listener);
        return () => {
            this._settingsListeners = this._settingsListeners.filter(l => l !== listener);
        };
    }

    /**
     * 通知所有监听器设置已变更，并尝试刷新设置界面（如果打开）
     */
    notifySettingsChanged() {
        // 通知其他监听器
        this._settingsListeners.forEach(listener => {
            try {
                listener();
            } catch (e) {
                console.error('设置监听器执行出错:', e);
            }
        });

        // 直接刷新设置标签页（通过 DOM 连接状态判断是否可见）
        if (this.settingTab) {
            this.settingTab.refresh();
        }
    }

    async saveSettings(silent = false) {
        await this.saveData(this.settings);
        if (!silent) {
            this.notifySettingsChanged();
        }
    }

    /**
     * 为指定的笔记文件设置（或修改）独立目标路径，并执行复制/移动操作
     */
    async setTargetPathForFile(file) {
        if (!file || !(file instanceof TFile)) {
            new Notice('无效的文件');
            return;
        }

        const oldPath = this.settings.fileMap[file.path] || null;
        const currentPath = oldPath || this.settings.targetFolder || '';
        const selectedPath = await this.selectFolder(currentPath);
        if (selectedPath === null) {
            return;
        }

        if (oldPath && selectedPath === oldPath) {
            new Notice('路径未更改');
            return;
        }

        this.settings.fileMap[file.path] = selectedPath;
        await this.saveSettings(); // 会触发设置界面刷新

        const move = !!oldPath && oldPath !== selectedPath;
        await this.copyFile(file, selectedPath, move, oldPath);
    }

    getShell() {
        try {
            if (this.app.dom?.app?.shell) {
                return this.app.dom.app.shell;
            }
            const { shell } = require('electron');
            return shell;
        } catch (e) {
            console.error('获取 shell 失败:', e);
            return null;
        }
    }

    showItemInFolder(filePath) {
        if (!this.shell) {
            new Notice('无法打开资源管理器，shell 不可用');
            return false;
        }
        try {
            this.shell.showItemInFolder(filePath);
            return true;
        } catch (e) {
            console.error('打开资源管理器失败:', e);
            new Notice(`打开资源管理器失败: ${e.message}`);
            return false;
        }
    }

    getTrashDir() {
        const pluginDir = path.join(
            this.app.vault.adapter.getBasePath(),
            this.app.vault.configDir,
            'plugins',
            'copy-on-demand'
        );
        const trashDir = path.join(pluginDir, 'trash');
        if (!fs.existsSync(trashDir)) {
            fs.mkdirSync(trashDir, { recursive: true });
        }
        return trashDir;
    }

    async selectFolder(defaultPath = '') {
        let dialog = null;
        try {
            if (this.app.dom?.app?.dialog) {
                dialog = this.app.dom.app.dialog;
            } else if (this.app.dom?.dialog) {
                dialog = this.app.dom.dialog;
            } else {
                const { remote } = require('electron');
                dialog = remote.dialog;
            }
        } catch (e) {
            console.error('获取 dialog 失败:', e);
            new Notice('无法打开路径选择器，请手动输入路径');
            return null;
        }

        if (!dialog) {
            new Notice('无法打开路径选择器，请手动输入路径');
            return null;
        }

        try {
            const result = await dialog.showOpenDialog({
                properties: ['openDirectory'],
                defaultPath: defaultPath || undefined,
                title: '选择路径'
            });
            if (result.canceled || result.filePaths.length === 0) {
                return null;
            }
            return result.filePaths[0];
        } catch (e) {
            console.error('选择路径出错:', e);
            new Notice(`选择路径出错: ${e.message}`);
            return null;
        }
    }

    moveToTrash(filePath) {
        try {
            if (!fs.existsSync(this.trashDir)) {
                fs.mkdirSync(this.trashDir, { recursive: true });
            }
        } catch (e) {
            console.error('创建回收站目录失败:', e);
            return false;
        }

        try {
            fs.accessSync(filePath, fs.constants.R_OK);
        } catch (e) {
            console.warn('文件不存在或不可读，无法移到回收站:', filePath);
            return false;
        }

        const baseName = path.basename(filePath);
        const tempDestPath = path.join(this.trashDir, baseName);

        try {
            fs.copyFileSync(filePath, tempDestPath);

            const now = new Date();
            const timestamp =
                now.getFullYear() + '.' +
                String(now.getMonth() + 1).padStart(2, '0') + '.' +
                String(now.getDate()).padStart(2, '0') + '.' +
                String(now.getHours()).padStart(2, '0') + '-' +
                String(now.getMinutes()).padStart(2, '0') + '-' +
                String(now.getSeconds()).padStart(2, '0');
            const newName = timestamp + '+' + baseName;
            const finalDestPath = path.join(this.trashDir, newName);

            let finalPath = finalDestPath;
            let counter = 1;
            while (fs.existsSync(finalPath)) {
                const altName = `${timestamp}+${counter}+${baseName}`;
                finalPath = path.join(this.trashDir, altName);
                counter++;
            }

            fs.renameSync(tempDestPath, finalPath);
            fs.unlinkSync(filePath);
            return true;
        } catch (e) {
            console.error('移到伪回收站失败:', e);
            if (fs.existsSync(tempDestPath)) {
                try { fs.unlinkSync(tempDestPath); } catch (_) {}
            }
            return false;
        }
    }

    compareFiles(file1Path, file2Path) {
        try {
            const content1 = fs.readFileSync(file1Path, 'utf-8');
            const content2 = fs.readFileSync(file2Path, 'utf-8');
            if (content1 === content2) return null;
            const lines1 = content1.split('\n');
            const lines2 = content2.split('\n');
            const maxLines = Math.max(lines1.length, lines2.length);
            let diffLines = [];
            let diffCount = 0;
            const maxDiff = 20;
            for (let i = 0; i < maxLines; i++) {
                const l1 = i < lines1.length ? lines1[i] : '';
                const l2 = i < lines2.length ? lines2[i] : '';
                if (l1 !== l2) {
                    diffLines.push(`第 ${i+1} 行:\n- ${l1}\n+ ${l2}`);
                    diffCount++;
                    if (diffCount >= maxDiff) {
                        diffLines.push('... 还有更多差异（已截断）');
                        break;
                    }
                }
            }
            return diffLines.join('\n\n');
        } catch (e) {
            console.error('比较文件失败:', e);
            return '无法比较文件内容，请手动确认是否覆盖。';
        }
    }

    async copyFile(file, targetFolder, move = false, oldPath = null) {
        if (!file || !(file instanceof TFile)) {
            new Notice('无效的文件');
            return;
        }

        const ext = path.extname(file.name);
        if (!this.settings.fileExtensions.includes(ext)) {
            new Notice(`文件类型 ${ext} 不在复制列表中`);
            return;
        }

        if (!targetFolder) {
            new Notice('目标路径为空');
            return;
        }

        const targetPath = path.join(targetFolder, file.name);

        try {
            if (!fs.existsSync(targetFolder)) {
                fs.mkdirSync(targetFolder, { recursive: true });
            }

            const sourcePath = this.app.vault.adapter.getFullPath(file.path);

            if (fs.existsSync(targetPath)) {
                const diffText = this.compareFiles(sourcePath, targetPath);
                if (diffText === null) {
                    new Notice('目标文件已存在且内容相同，无需复制');
                    if (move && oldPath && oldPath !== targetFolder) {
                        const oldFilePath = path.join(oldPath, file.name);
                        if (fs.existsSync(oldFilePath)) {
                            if (this.moveToTrash(oldFilePath)) {
                                new Notice(`已移到伪回收站: ${path.basename(oldFilePath)}`);
                            } else {
                                new Notice('移入伪回收站失败，文件保留在原处');
                            }
                        } else {
                            new Notice('旧文件已不存在，跳过移动');
                        }
                    }
                    return;
                }

                const modal = new DiffConfirmModal(
                    this.app,
                    '目标文件已存在，内容差异如下',
                    `文件: ${file.name}\n路径: ${targetPath}\n\n差异内容（最多显示20行）：\n${diffText}`
                );
                modal.open();
                const shouldOverwrite = await modal.getResult();
                if (!shouldOverwrite) {
                    new Notice('已取消复制');
                    return;
                }
                fs.copyFileSync(sourcePath, targetPath);
                new Notice(`已覆盖复制: ${file.name}`);
            } else {
                fs.copyFileSync(sourcePath, targetPath);
                new Notice(`已复制: ${file.name} → ${targetFolder}`);
            }

            if (move && oldPath && oldPath !== targetFolder) {
                const oldFilePath = path.join(oldPath, file.name);
                if (fs.existsSync(oldFilePath)) {
                    if (this.moveToTrash(oldFilePath)) {
                        new Notice(`旧文件已移到伪回收站: ${path.basename(oldFilePath)}`);
                    } else {
                        new Notice(`旧文件移入伪回收站失败，请手动删除: ${oldFilePath}`);
                    }
                } else {
                    new Notice('旧文件已不存在，跳过移动');
                }
            }
        } catch (error) {
            console.error('复制失败:', error);
            new Notice(`复制失败: ${error.message}`);
        }
    }

    async loadSettings() {
        const loaded = await this.loadData();
        this.settings = Object.assign({}, DEFAULT_SETTINGS, loaded);
        if (!this.settings.fileMap) {
            this.settings.fileMap = {};
        }
    }
}

// ========== 设置标签页 ==========
class AutoCopySettingTab extends PluginSettingTab {
    constructor(app, plugin) {
        super(app, plugin);
        this.plugin = plugin;
        this._pendingFile = null; // 存储待设置独立路径的文件
    }

    // 刷新设置面板（供插件调用）
    refresh() {
        // 仅当设置面板的容器元素当前连接到 DOM 时才执行刷新
        if (this.containerEl && this.containerEl.isConnected) {
            this.display();
        }
    }

    // 打开文件选择器，选择一个笔记文件
    async selectFile() {
        const extensions = this.plugin.settings.fileExtensions.map(ext => ext.toLowerCase());
        const files = this.app.vault.getFiles().filter(file => {
            return extensions.includes('.' + file.extension.toLowerCase());
        });
        if (files.length === 0) {
            new Notice('没有符合扩展名的笔记文件');
            return;
        }
        const modal = new FileSuggestModal(this.app, files, (file) => {
            this._pendingFile = file;
            this.display(); // 刷新显示选中的文件
        });
        modal.open();
    }

    display() {
        const { containerEl } = this;
        // 防御：如果容器不可用或未连接，则不渲染
        if (!containerEl || !containerEl.isConnected) return;

        containerEl.empty();
        containerEl.createEl('h2', { text: '手动复制设置' });

        // 全局目标路径设置
        new Setting(containerEl)
            .setName('全局目标路径')
            .setDesc('当笔记未设置独立路径时使用此路径')
            .addText(text => text
                .setPlaceholder('例如 D:/我的备份/笔记')
                .setValue(this.plugin.settings.targetFolder)
                .onChange(async (value) => {
                    this.plugin.settings.targetFolder = value;
                    await this.plugin.saveSettings(true);
                })
            )
            .addButton(btn => btn
                .setButtonText('选择')
                .onClick(async () => {
                    const selected = await this.plugin.selectFolder(this.plugin.settings.targetFolder || '');
                    if (selected) {
                        this.plugin.settings.targetFolder = selected;
                        await this.plugin.saveSettings();
                        this.display();
                    }
                })
            );

        // 文件扩展名设置
        new Setting(containerEl)
            .setName('文件扩展名（逗号分隔）')
            .setDesc('只复制这些后缀的文件，例如 .md,.txt')
            .addText(text => text
                .setPlaceholder('.md,.txt')
                .setValue(this.plugin.settings.fileExtensions.join(','))
                .onChange(async (value) => {
                    const extensions = value.split(',').map(s => s.trim()).filter(s => s);
                    this.plugin.settings.fileExtensions = extensions.length ? extensions : ['.md'];
                    await this.plugin.saveSettings(true);
                })
            );

        // ========== 已设置独立路径的笔记 ==========
        containerEl.createEl('h3', { text: '已设置独立路径的笔记' });

        const fileMap = this.plugin.settings.fileMap;
        const entries = Object.entries(fileMap);

        // 显示待设置文件区域（如果有）
        if (this._pendingFile) {
            const pendingDiv = containerEl.createDiv();
            pendingDiv.addClass('copy-on-demand-pending-file');
            pendingDiv.style.border = '1px solid var(--background-modifier-border)';
            pendingDiv.style.padding = '10px';
            pendingDiv.style.borderRadius = '8px';
            pendingDiv.style.marginBottom = '10px';
            pendingDiv.style.display = 'flex';
            pendingDiv.style.alignItems = 'center';
            pendingDiv.style.justifyContent = 'space-between';

            const infoSpan = pendingDiv.createEl('span', { text: `已选择文件: ${this._pendingFile.path}` });

            const btnGroup = pendingDiv.createDiv();
            btnGroup.style.display = 'flex';
            btnGroup.style.gap = '10px';

            const setPathBtn = btnGroup.createEl('button', { text: '设置独立路径' });
            setPathBtn.addClass('mod-cta');
            setPathBtn.addEventListener('click', async () => {
                await this.plugin.setTargetPathForFile(this._pendingFile);
                this._pendingFile = null;
                this.display();
            });

            const cancelBtn = btnGroup.createEl('button', { text: '取消' });
            cancelBtn.addEventListener('click', () => {
                this._pendingFile = null;
                this.display();
            });
        }

        // 显示列表或空状态
        if (entries.length > 0) {
            for (const [filePath, customPath] of entries) {
                const fileName = filePath.split('/').pop() || filePath;
                new Setting(containerEl)
                    .setName(fileName)
                    .setDesc(`目标路径: ${customPath}`)
                    .addButton(btn => btn
                        .setButtonText('修改')
                        .setTooltip('修改独立目标路径')
                        .onClick(async () => {
                            const file = this.app.vault.getAbstractFileByPath(filePath);
                            if (!(file instanceof TFile)) {
                                new Notice(`笔记文件不存在: ${filePath}`);
                                return;
                            }
                            await this.plugin.setTargetPathForFile(file);
                            this.display();
                        })
                    )
                    .addButton(btn => btn
                        .setButtonText('清除')
                        .setWarning()
                        .setTooltip('清除该笔记的独立路径')
                        .onClick(async () => {
                            delete this.plugin.settings.fileMap[filePath];
                            await this.plugin.saveSettings();
                            this.display();
                            new Notice(`已清除「${fileName}」的独立路径`);
                        })
                    );
            }
        } else if (!this._pendingFile) {
            // 完全空状态：显示占位和两个按钮
            const emptyDiv = containerEl.createDiv();
            emptyDiv.addClass('copy-on-demand-empty-state');
            emptyDiv.style.border = '1px dashed var(--background-modifier-border)';
            emptyDiv.style.padding = '20px';
            emptyDiv.style.textAlign = 'center';
            emptyDiv.style.borderRadius = '8px';
            emptyDiv.style.marginBottom = '10px';

            emptyDiv.createEl('p', { text: '暂无笔记设置独立路径' });

            const btnGroup = emptyDiv.createDiv();
            btnGroup.style.display = 'flex';
            btnGroup.style.justifyContent = 'center';
            btnGroup.style.gap = '10px';

            const selectBtn = btnGroup.createEl('button', { text: '选择文件' });
            selectBtn.addClass('mod-cta');
            selectBtn.addEventListener('click', async () => {
                await this.selectFile();
            });

            const setPathBtn = btnGroup.createEl('button', { text: '设置独立路径' });
            setPathBtn.addEventListener('click', async () => {
                if (!this._pendingFile) {
                    new Notice('请先选择文件');
                    return;
                }
                await this.plugin.setTargetPathForFile(this._pendingFile);
                this._pendingFile = null;
                this.display();
            });
        }

        // ========== 伪回收站 ==========
        containerEl.createEl('h3', { text: '伪回收站（缓存文件）' });
        const trashDir = this.plugin.trashDir;
        try {
            const files = fs.readdirSync(trashDir).filter(f => fs.statSync(path.join(trashDir, f)).isFile());
            files.sort();
            if (files.length === 0) {
                const emptyTrashDiv = containerEl.createDiv();
                emptyTrashDiv.addClass('copy-on-demand-empty-state');
                emptyTrashDiv.style.border = '1px dashed var(--background-modifier-border)';
                emptyTrashDiv.style.padding = '20px';
                emptyTrashDiv.style.textAlign = 'center';
                emptyTrashDiv.style.borderRadius = '8px';
                emptyTrashDiv.createEl('p', { text: '回收站为空' });
            } else {
                const listDiv = containerEl.createDiv();
                listDiv.addClass('copy-on-demand-trash-list');
                listDiv.style.maxHeight = '300px';
                listDiv.style.overflow = 'auto';
                listDiv.style.border = '1px solid var(--background-modifier-border)';
                listDiv.style.padding = '10px';
                listDiv.style.borderRadius = '4px';

                const checkboxes = [];
                for (const file of files) {
                    const div = listDiv.createDiv();
                    div.addClass('copy-on-demand-trash-item');
                    div.style.display = 'flex';
                    div.style.alignItems = 'center';
                    div.style.marginBottom = '5px';

                    const cb = div.createEl('input', { type: 'checkbox' });
                    cb.style.marginRight = '8px';

                    const parts = file.split('+');
                    const timestamp = parts[0];
                    const originalName = parts.slice(1).join('+');

                    const nameSpan = div.createEl('span', { text: originalName });
                    nameSpan.addClass('copy-on-demand-trash-name');
                    nameSpan.style.cursor = 'pointer';
                    nameSpan.style.color = 'var(--text-accent)';
                    nameSpan.style.textDecoration = 'underline';

                    nameSpan.addEventListener('click', async () => {
                        const filePath = path.join(trashDir, file);
                        try {
                            const content = fs.readFileSync(filePath, 'utf-8');
                            const modal = new PreviewModal(
                                this.app,
                                this.plugin,
                                `预览: ${originalName} (删除于 ${timestamp})`,
                                content
                            );
                            modal.open();
                        } catch (e) {
                            new Notice(`读取文件失败: ${e.message}`);
                            console.error('预览失败:', e);
                        }
                    });

                    nameSpan.addEventListener('contextmenu', (e) => {
                        e.preventDefault();
                        const filePath = path.join(trashDir, file);
                        this.plugin.showItemInFolder(filePath);
                    });

                    const timeSpan = div.createEl('span', { text: ` (删除于 ${timestamp})` });
                    timeSpan.addClass('copy-on-demand-trash-time');
                    timeSpan.style.marginLeft = '8px';
                    timeSpan.style.color = 'var(--text-muted)';
                    timeSpan.style.fontSize = '0.8em';

                    checkboxes.push({ cb, file });
                }

                const btnDiv = containerEl.createDiv();
                btnDiv.addClass('copy-on-demand-trash-actions');
                btnDiv.style.marginTop = '10px';
                btnDiv.style.display = 'flex';
                btnDiv.style.gap = '10px';

                const deleteBtn = btnDiv.createEl('button', { text: '永久删除选中' });
                deleteBtn.addClass('mod-warning');
                deleteBtn.addEventListener('click', async () => {
                    const toDelete = checkboxes.filter(item => item.cb.checked).map(item => item.file);
                    if (toDelete.length === 0) {
                        new Notice('未选中任何文件');
                        return;
                    }
                    if (!confirm(`确定永久删除 ${toDelete.length} 个文件吗？此操作不可恢复！`)) return;
                    let deletedCount = 0;
                    for (const file of toDelete) {
                        try {
                            fs.unlinkSync(path.join(trashDir, file));
                            deletedCount++;
                        } catch (e) {
                            console.error('删除失败:', file, e);
                        }
                    }
                    new Notice(`已永久删除 ${deletedCount} 个文件`);
                    this.display();
                });

                const toggleBtn = btnDiv.createEl('button', { text: '全选/取消全选' });
                toggleBtn.addEventListener('click', () => {
                    const allChecked = checkboxes.every(item => item.cb.checked);
                    checkboxes.forEach(item => item.cb.checked = !allChecked);
                });
            }
        } catch (e) {
            console.error('读取回收站失败:', e);
            containerEl.createEl('p', { text: `读取回收站失败: ${e.message}`, cls: 'mod-error' });
        }

        containerEl.createEl('hr');
        containerEl.createEl('h3', { text: '操作提示' });
        const tipList = containerEl.createEl('ul');
        tipList.createEl('li', {
            text: '复制当前笔记到目标路径：按 Ctrl+Shift+C，或打开命令面板（Ctrl+P）搜索“复制当前笔记到目标路径”'
        });
        tipList.createEl('li', {
            text: '设置当前笔记的复制目标路径：按 Ctrl+Shift+D，或打开命令面板（Ctrl+P）搜索“设置当前笔记的复制目标路径”'
        });
        tipList.createEl('li', {
            text: '复制时若目标文件已存在，会自动对比差异并弹窗询问是否覆盖'
        });
        tipList.createEl('li', {
            text: '伪回收站中的文件：左键点击文件名预览，右键点击在系统文件管理器中显示'
        });
    }
}

module.exports = AutoCopyPlugin;