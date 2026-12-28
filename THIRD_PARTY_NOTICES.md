# Third-party notices

本文件记录敲敲（Knock）实际复制的第三方代码与配色来源。组件源码接入自 GaN.UI（`D:\MyCode\GaN.UI`，源码基线 v1.5.4，提交 `0edf835`），声明条目随复制范围保留。

## 笔记编辑器

许可文本和上游声明随应用保存在 `assets/notebook-licenses/`。编辑器使用发行包提供的代码，敲敲的适配逻辑位于 `src/renderer/src/tools/notebook/`。

| 组件 | 随包内容和来源 | 许可与声明 |
| --- | --- | --- |
| [BlockNote 0.59.0](https://github.com/TypeCellOS/BlockNote/tree/37614ab348dcc7faa830a9a88437b37197a2162d) | 文档使用 `@blocknote/core`、`react`、`shadcn` 和 `code-block` 的开源模块。可从上游版本库获取这些模块的源代码 | MPL-2.0，见 `@blocknote-*-LICENSE` 与 `@blocknote-core-NOTICE.txt` |
| [Univer 1.7.0](https://github.com/dream-num/univer) | 电子表格使用 Sheets 核心、排序、筛选、条件格式、数据验证、查找替换和绘图预设，依赖 [RxJS 7.8.2](https://github.com/ReactiveX/rxjs) | Apache-2.0，见 `@univerjs-core-LICENSE` 和 `rxjs-LICENSE.txt` |
| [React Fancy Grid](https://github.com/ra3orblade/fancy-grid/tree/v0.2.1) 和 [Fancy Menus](https://www.npmjs.com/package/@react-fancy-menus/core/v/0.2.1) 0.2.1 | 多维表格与菜单 | MIT，见 `@react-fancy-grid-core-LICENSE` 和 `@react-fancy-menus-core-LICENSE` |
| [Mind Elixir 6.0.4](https://github.com/SSShooter/mind-elixir-core) | 思维导图使用 Core 和随包样式 | MIT，见 `mind-elixir-LICENSE` |
| [draw.io Web 33.0.9](https://github.com/jgraph/drawio/tree/v33.0.9/src/main/webapp) | `assets/drawio/` 包含本地嵌入页面、脚本、图形库、样式、中英文资源和页面引用的图像 | 源代码采用 Apache-2.0，见 `drawio-LICENSE`。素材与商标另见 `drawio-README.md` |

draw.io 名称用于标明来源。其[上游说明](https://github.com/jgraph/drawio/blob/v33.0.9/README.md#license)列明图标、图形库、模板和商标条款，包括对 Atlassian 产品及相关分发渠道的限制。分发时需核对实际包含的素材及其第三方条款。

## 本地文字识别

PaddlePaddle PP-OCRv5 mobile 模型采用 Apache License 2.0。模型原文件随工具分发，字符表从识别模型的 `inference.yml` 中按原顺序提取。许可文件位于 `assets/PaddleOCR-LICENSE.txt`。

| 文件 | 来源 | SHA-256 |
| --- | --- | --- |
| `det.onnx` | [PP-OCRv5_mobile_det_onnx](https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_det_onnx/tree/e6f4fa85f00e168c862bc462aebca69eef9b3d3d) | `a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d` |
| `rec.onnx` | [PP-OCRv5_mobile_rec_onnx](https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_rec_onnx/tree/ed152b8b495f84de93cda5709d768548a9127622) | `da72dc72ca4dc220df0dfde68c1dedc31c58d3e76a25871122e5056227d50092` |

[ONNX Runtime Web](https://github.com/microsoft/onnxruntime/tree/v1.31.1/js/web) 由 Microsoft Corporation 提供，采用 MIT 许可。随附声明位于 `assets/onnxruntime-LICENSE.txt` 和 `assets/onnxruntime-ThirdPartyNotices.txt`。

## shadcn/ui

`src/renderer/src/components/ui/` 下的界面组件（button / input / input-group / label / textarea / select / switch / dialog / alert-dialog / context-menu / menu / tooltip / kbd / empty / spinner / sonner / tabs / badge / card / field / item / marker / separator / toolbar / statusbar / progress / toggle / toggle-group / alert / titlebar / action-bar / combobox / tree / dock-layout）改自 shadcn/ui 的 Radix Nova 注册表源码。来源：https://github.com/shadcn-ui/ui

GaN.UI v1.5.4 默认使用 MiSans（npm `misans`）与 Geist Mono（npm `@fontsource-variable/geist-mono`）字体；敲敲**未引入**这两套字体，界面仍使用项目自有的 Outfit（可变）与 IBM Plex Mono 本地内嵌 woff2，因此本文件不含相关字体授权条目。若日后改用 MiSans，须按《MiSans 字体知识产权许可协议》署名且不得将字体文件入库。

MIT License

Copyright (c) 2023 shadcn

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Darwin UI

`src/renderer/src/index.css` 中浅色主题的色阶结构承自 GaN.UI v1.5.4 的浅色体系：上游默认浅色「冷灰」的表面、文字、边框、强调与按钮色阶取自 Darwin UI 样式表在固定提交 `17777097f271f779cca380da851ee8f45f559665` 处，本项目采用同体系的「薄雾」配色。仅参考色值；未包含 Darwin UI 的组件、圆角、阴影结构、动画或全局样式。来源：https://github.com/surajmandalcell/darwin-ui

MIT License

Copyright (c) 2025 Suraj Mandal

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## 图标库

条目图标选择器里的图标，图标数据随安装包分发（构建时打进产物，按需懒加载）。除文件类的 Material Icon Theme（npm `material-icon-theme`）外，其余四个以 npm 包 `@iconify-json/<库>` 引入，均在 `devDependencies`。

| 库 | 作者 | 授权 | 来源 |
| --- | --- | --- | --- |
| Material Icon Theme | Material Extensions | MIT | https://github.com/material-extensions/vscode-material-icon-theme |
| SVG Logos | Gil Barbara | CC0 1.0 | https://github.com/gilbarbara/logos |
| Fluent UI System Color Icons | Microsoft Corporation | MIT | https://github.com/microsoft/fluentui-system-icons |
| Material Design Icons | Pictogrammers | Apache License 2.0 | https://github.com/Templarian/MaterialDesign |
| Siemens Industrial Experience Icons | Siemens AG | MIT | https://github.com/siemens/ix-icons |

SVG Logos 里的品牌 logo，商标归各自的所有者；本应用只在启动器里用它标识对应的网站和软件。CC0 授权不要求署名，此处列出仅为说明来源。

Material Design Icons 的图标按 Apache License 2.0 分发（上游 Pictogrammers Free License 的说明），许可证全文见 https://www.apache.org/licenses/LICENSE-2.0 。

以下三个 MIT 授权的库共用同一份许可文本，版权行分别为：

- Copyright (c) 2025 Material Extensions（Material Icon Theme）
- Copyright (c) 2020 Microsoft Corporation（Fluent UI System Color Icons）
- Copyright (c) 2022 Siemens AG（Siemens Industrial Experience Icons）

MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## pinyin-pro

搜索框的拼音匹配（`src/renderer/src/lib/pinyinMatch.ts`）使用 npm 包 `pinyin-pro`，在 `devDependencies`；它的字典随构建打进产物。来源：https://github.com/zh-lx/pinyin-pro

MIT License

Copyright (c) 2022-present zh-lx

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
