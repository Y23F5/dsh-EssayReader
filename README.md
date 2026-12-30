# dsh-EssayReader · 论文阅读

在 DeepSeek Harness Desktop 里并排读 PDF 和中文译文。鼠标停在哪一句，另一侧就高亮对应的句子。

[**下载安装包**](https://github.com/Y23F5/dsh-EssayReader/releases)　·　DSH Desktop 0.4.x

![论文原文的 four percentage points 与右侧译文的 4 个百分点同时高亮（操作示意）](./media/overview.svg)

[翻译一页](#翻译一页)　·　[图表与批注](#图表与批注)　·　[保存与导出](#保存与导出)　·　[MIT](./LICENSE)

## 翻译一页

准确率从 80% 变成 84%，作者写的是 *4%* 还是 *4 percentage points*？把鼠标移到译句上，左侧 PDF 就会亮出原句。单击固定这一对句子，点 **改译**，把译文改成「提高了 4 个百分点」，再点 **保存改译**。

<details>
<summary>在 DSH Desktop 中安装</summary>

适用范围为 DSH `>=0.4.0-rc.1 <0.5.0-0`。

在 [Releases](https://github.com/Y23F5/dsh-EssayReader/releases) 找到 `dsh-essay-reader.tgz`，右键复制下载链接，在 Desktop 的 **插件 → 添加插件** 中粘贴并确认。若已下载到电脑，也可以粘贴文件的完整路径。

用命令行安装时，先初始化 Desktop 并从应用菜单退出，在下载目录中运行以下命令，再重新打开 Desktop。

```powershell
dsh plugin --profile desktop add .\dsh-essay-reader.tgz
```

Windows 终端找不到 `dsh` 时，可改用 Desktop 安装目录下的 `resources\runtime\cli\bin\dsh.cmd`。参见 [Desktop 插件管理说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/desktop/README.zh.md)。

</details>

1. **建库**　在 DSH 侧栏打开 **论文阅读 → 创建资料库**。选择数据目录，给首个文献库取名，点 **创建并进入**。
2. **打开 PDF**　拖入一份能选中文字的论文，单击标题。右侧默认打开 **双语对照**。已有整批论文时，可用 **来源目录 → 添加并扫描** 引用文件夹和子目录里的 PDF。
3. **选模型**　在 **翻译本页** 旁选一个已在 DSH 配置的模型，再点 **翻译本页**。如果已经为 DSH 辅助任务「论文逐句翻译」指定模型，可选 **跟随 DSH**。
4. **逐句核对**　悬停对照、单击固定。用 **‹** 和 **›** 逐句阅读，按 <kbd>Esc</kbd> 取消固定。开启 **逐句附原文**，还能在每句译文下直接读到原句。

翻译由你手动发起。只想读一段时，在 PDF 里选中文字，点 **翻译 → 翻译选句**。想多读几页，点翻译按钮旁的箭头选 **页码范围** 或 **全文**。译文分批保存，中断后可继续，默认跳过已译句并保留个人改译。

## 图表与批注

双语栏里的图表和独立公式取自 PDF 原页。裁图缺了一角时，点开图片，选 **调整范围**，在原页重画后点 **保存裁图**。漏掉的图可以用 **手动裁图** 补入。

想把表格和几页后的解释放在一起？

1. 点 **框选**，圈出表格中的一列，点 **批注 → ＋ 添加材料**。
2. 翻到另一页，选中解释这列数据的句子，点 **加入当前批注 → 返回批注**。
3. 写下备注并保存。勾选 **待问**，以后就能从批注栏找回这个问题。

想直接提问时，点 **提问**，在 **问 AI** 里核对材料、写下问题，再点 **发送**。框选的图表、公式和扫描页会以图片发送，需要支持图片输入的模型。启用 ADHDCanvas 后，还能用 **加入画布** 收集多篇论文的材料。

## 保存与导出

PDF 保留在原位置。同一份 PDF 可以归入多个文献库，共享阅读位置、译文和批注。

点 **导出**，选择 **逐句中英**、**逐段中英** 或 **中文全文**，检查译文覆盖情况，再点 **生成 Markdown**。导出使用已有译文，缺译处会标注页码。默认写入资料库的 `Exports/`，也可选 PDF 所在目录或自定义目录。移动 Markdown 时，请一起保留配套图片目录。

<details>
<summary>资料库里有哪些文件？</summary>

| 相对资料库的位置 | 内容 |
| --- | --- |
| `.essay-reader/library.sqlite` | 文献库索引、PDF 来源和阅读状态 |
| `Papers/<PDF 版本 ID>/translation.json` | 原句、译文、个人改译和模型记录 |
| `Papers/<PDF 版本 ID>/笔记.md` | 划线、批注与摘录，可在「我的笔记」区书写 |
| `Papers/<PDF 版本 ID>/note-images/` | 笔记引用的图片 |

</details>

<details>
<summary>源码开发与打包检查</summary>

使用 Node.js 24，在插件的 `package.json` 所在目录运行以下命令。

```sh
npm ci --ignore-scripts
npm test
npm run build
```

开发构建会执行类型检查，并将客户端和宿主代码写入 `dist/`。安装包由 GitHub Actions 的 **Check plugin package** 工作流在托管运行器上构建并检查。

</details>
