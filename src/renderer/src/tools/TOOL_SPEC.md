# 内置工具设计规范

> 适用范围：以后新增或改动的一切内置工具。规范与现有代码一一对应；两者冲突时先改这里的对应条目，再动代码。

## 1. 工具的两种形态

动笔前先判定形态，它决定了要不要动 src/main/server/：

| 形态 | 例子里 | 判定 |
| --- | --- | --- |
| 纯前端工具 | json / qr / scan | 渲染进程自己能完成：纯计算、纯 JS 库、剪贴板、摄像头 |
| 带主进程的工具 | files / translate | 需要 Node 能力：子进程、文件系统、不受 CORS 的网络请求、密钥、settings 表 |

判定标准只有一条：**需要 Node API、密钥或跨域请求，就必须走主进程**。渲染进程没有 Node 环境（硬性规则 1），qrcode / @zxing 这类纯 JS 库则直接留在前端。

## 2. id 与注册（唯一事实来源链）

新增工具时更新以下位置，并在首页与搜索中验证图标和名称。

1. `src/main/server/schemas.ts`：`TOOL_IDS` 尾部追加 id（小写短词）。工具别名按 `toolAlias:<id>` 存库，id 词汇必须前后端共享，所以事实来源在 schemas 而非 registry。带主进程的工具把请求/配置的 zod schema 也写在这里。
2. `src/renderer/src/tools/registry.ts`：`TOOLS` 数组追加一条 `ToolMeta`。`Icon` 使用 `lucide-react` 的图标组件，首页、工具菜单、搜索、设置与停靠标签共用。
3. `src/renderer/src/i18n/zh.ts` 与 `src/renderer/src/i18n/en.ts` **同时**补 `tool.<id>.name` / `tool.<id>.desc`。英文由 `Record<MessageKey, string>` 校验键名。
4. `src/renderer/src/index.css` 用 `[data-tool]` 选择器为工具指定 `--tool-color`，浅色主题会加深图标线条。

`textActionKey` 指向搜索框「带入文字」分组中的动作文案。只有接受文字的工具填写。工具首页与工具集菜单按 `TOOLS` 的顺序展示，搜索优先级由 `src/renderer/src/components/SearchBox.tsx` 决定。

## 3. 组件契约（src/renderer/src/tools/）

- 文件放 `src/renderer/src/tools/<Name>Tool.tsx`：语义名 + Tool 后缀（先例：id 是 `files`，文件叫 `src/renderer/src/tools/FileSearchTool.tsx`），**默认导出**组件（React.lazy 的要求）。
- props 签名固定为 `{ initialInput?: string | null; openSettings?: () => void }`——registry 的 `ToolMeta.Component` 类型就是它，多传的 props 没人给你传进去。
  - `openSettings` 由 App → DockZone 透传，供「缺配置」类状态直达设置页；用不上的工具不接。
- 停靠面板组件在 registry 里一律 `lazy(() => import(...))`，工具的重依赖在组件文件里**静态 import** 即可。页面会复用已加载的模块，组件卸载时应主动释放编辑器、订阅和临时图片地址。
- **关闭标签会卸载组件**。切换标签时面板状态保留，切换工作区时隐藏整个停靠区。重开工具从初始状态开始，已明确保存的业务数据独立于面板生命周期。
- API 测试（`api`）在每个工作区只有一个面板。接口树只接收显示与排序字段，操作按标识读取最新内容。切换叶子时，草稿、在途请求和最近一次响应按节点标识隔离。新建的未命名请求恢复初始值后撤下草稿。未保存时跳过临时工作区自动关闭，手动关面板需要确认。工作区删除成功后才移除其面板。退出或切换数据目录前，等待已提交的集合写入完成，并统一确认所有工作区的未保存修改。
- 面板所在的工作区 id 经 `ToolWorkspaceContext`（`src/renderer/src/tools/toolInput.ts`）提供：`App.openTool` 把它放进面板 `params`，`DockZone` 用 context 包住工具组件。工具代码不用感知，`useToolInput` 与 `useToolFocus` 自己从 context 读。
- 终端支持多开。注册表只提供入口信息，`Component` 为 `null`，由 App 每次新建独立会话和独立 dock 面板（xterm 实例归 termStore，见 components/DockTerm.tsx）。工具菜单、首页卡片和工具搜索共用该入口。面板挂载前仅暂存当前页面已登记会话的最近 1,048,576 个字符。关面板结束对应会话，主页面重载或崩溃时回收该页所有终端。切换工作区和隐藏窗口继续接收输出。
- 浏览器（`browser`）同样可多开、`Component` 为 `null`：`App.openTool` 遇到它就调 `openWeb()` 新开一块空白网页面板（`web:<号>`，组件 `src/renderer/src/components/WebPanel.tsx`），不走 `tool:<id>` 面板，不注入素材。网页收藏也开成同样的面板。
- 唯一例外（同为用户决策，2026-08）：AI 助手的会话经模块级内存 store（`src/renderer/src/tools/aiSessions.ts`）在关 tab 后保留、流继续推进、重开恢复；应用重启仍从空开始（不落盘）。

笔记（`notebook`）的 `Component` 为 `null`，通过 `mp:open-book` 唤起独立窗口。窗口入口为 `notebook.html`，仅加载笔记界面和按需使用的编辑器。主进程按窗口和主框架校验请求，笔记页只调用 `notebook` 开头的业务接口。画板子帧只通过消息与宿主通信。

截图（`screenshot`）的 `Component` 为 `null`。首页卡片调用 `startShot`，使用独立全局热键。工具集、搜索和托盘还提供图片识字。截图编辑器支持识字和贴图。独立窗口使用 `shot.html`，预加载只暴露主题和限定当前窗口的 `mp:shot` 操作。配置和启动走 `MpApi`，窗口消息的类型和校验在 `src/main/shot/protocol.ts`。截图不加入工作区布局或历史记录。

- 发起截图时同步启动各屏的隐藏遮罩和取屏任务。取屏完成前不显示遮罩，所有屏幕首帧就绪后统一显示。开始框选时加载标注工具栏，长截图、图片识字和贴图按需加载。截图结束时销毁遮罩。
- 每个遮罩只接收本屏图像和所有屏幕的位置，跨屏合成时通过 `screen` 按需获取相交屏的定格图。Windows GDI 定格和滚动采样传递带物理宽高的 BGRA 位图，其他取屏路径传递 PNG。单屏遮罩首帧就绪后释放主进程的 GDI 位图，多屏保留到截图结束。合成结果使用 PNG，贴图操作通过 `pinOutput` 复用主进程持有的原图。
- 拖动时只同步选框或笔迹预览，提交标注时同步撤销记录。放大镜按原图物理坐标取色，预览与导出共用裁剪边界。仅在「窗口和控件」模式下发起子控件查询。
- 滚动截图按需扩充画布，预览和导出只使用已拼接的区域。完成前等待当前帧并补采一次静止画面。无法对齐时，选择「仅完成预览」会立即保存点击时的画面，忽略仍在返回的帧。

## 4. 搜索与素材注入

「带入文字」使用呼出时限内复制的文本或手动输入的文字。

主进程在启动和保存设置时更新剪贴板时限。时限为零时停止监视，开启时以当前文本为基准。后台每 500 毫秒检查系统变化标记，标记变动或不可用时再比对文本。呼出时直接读取文本，覆盖两次检查之间的复制操作。

- 文本输入框的值一律来自 `useToolInput(id, initialInput)`（toolInput.ts），它把「挂载吃 pending」与「实时事件」两条通道对组件透明。**不要**自己监听 `TOOL_INPUT_EVENT` 或读模块级 pending——那两个通道的时序坑已经收口在 hook 里。
- **素材按工作区投递**：每个工作区一套独立的停靠区，同一个工具可以在多个工作区同时开着。`ToolInputDetail` 带 `workspaceId`，挂载消费和实时事件两条通道都要比对，素材只给投递时当前工作区里的面板，别的工作区开着同一工具也收不到、更抢不走。
- **挂载通道的读和清分开**：渲染必须是纯的，React 可能把一次渲染丢掉重来；在渲染里就清 pending，重来的那次就拿不到素材（懒加载 chunk 首次下载时实测会丢）。所以 hook 在渲染里只读（`peekToolInput`），提交后的 effect 才清。
- **聚焦事件**：面板已开着时再被「打开」，组件不会重新挂载，也收不到 dockview 的激活事件。`App.openTool` 每次都会发一个按工作区投递的聚焦事件（`dispatchToolFocus`），要在这时聚焦的工具用 `useToolFocus` 接收（目前只有便签）。
- 「直接打开」按名称、英文命令、别名匹配工具，描述不参与。条目字面匹配在前，完整工具名、命令和别名排在条目拼音匹配前。二维码工具支持 `qr` 和 `qrcode`。
- 「带入文字」的操作名说明文字用途。手动输入且没有匹配项时不预选。剪贴板素材优先选中推荐工具。本机路径存在时，路径操作始终在前。
- 「AI 专家」单独成组。单轮专家已配置模型时直接发送，多轮专家或未配置模型时预填草稿。
- 便签（`src/renderer/src/tools/NotesTool.tsx`）是「把草稿和注入管道分开」的先例：像 AiTool 一样用 `seq` 边沿追加到草稿，`handledSeq` 避开 StrictMode 重复执行；已有草稿时换行追加，不覆盖。
- `initialInput` 只是 props 契约的一部分（兼容直接挂载的场景），正常链路下素材走 pending 通道；组件只管把它透传给 `useToolInput` 第二参。没有素材时要显示默认内容就用第三参 `fallback`，不要塞进第二参：第二参非 null 会跳过挂载通道，首次打开就收不到素材。

## 5. 状态分层（三层，别放错层）

| 层 | 放什么 | 例子 |
| --- | --- | --- |
| 组件 state | 输入草稿、结果集、过滤/排序选择、选中行——关闭即丢，不还原 | files 的 `hits` / `exts` |
| localStorage（渲染进程） | 跨会话的个人偏好，键名 `mypage-<tool>-<key>`，读写都 try/catch | translate 的语言方向 |
| settings 表（主进程） | 主进程使用的配置，经 RPC 读写。剪贴板监视器在启动时读取时限，设置保存成功后同步更新 | youdao 密钥、剪贴板时限 |

判断口诀：**主进程需要知道的进 settings，只有界面记得住的进 localStorage，两边都不需要的一律组件 state**。

## 6. 带主进程的工具（src/main/server/）

- 业务模块放 `src/main/server/<name>.ts`，纯函数风格；失败返回判别联合（参考 `src/main/server/youdao.ts` 的 `YoudaoResult`），不抛异常。
- 接口三连是全项目固定动作：`MpApi`（src/main/server/api.ts）→ 同文件 `apiHandlers` → `src/renderer/src/api/client.ts` 转发，三方签名由类型串起来。
- 入参 zod schema 放 schemas.ts，处理器入口 `guard()` 校验；schema 顺带兜住注入面（如 files 的 exts 只放行 `[a-z0-9]`，防注入 Everything 语法）。
- 返回 `ApiResult<T>`。新错误 kind 的命名：依赖名或场景名的小写单词（`everything` / `youdao` / `not-configured`），要附带信息就带字段（`code` / `path`），并在 `ApiError` 的注释里补一行语义。
- **密钥只存 settings 表**，不进渲染包；网络请求一律主进程发（CORS 与密钥安全双重要求）。
- 渲染端需要与 schema 对齐的词汇表（如语言下拉）时**手工复制一份**——渲染进程禁止运行时 import src/main/server/ 的值，zod 在主进程兜底。
- 外部依赖不可用属可预期错误，走工具内的行内引导，不要只 toast：files 的 Everything 引导页（官网 + 重试）、translate 的 `noConfig` 态（`openSettings` 直达设置）是两个范式。
- 平台受限的工具做双层守卫：前端进 `winOnly` 之类的提示态后不再发请求，主进程对非目标平台返回错误兜底。
- 带配置的工具新增设置分节时，在 `src/renderer/src/components/dialogs/settings/` 下加一个分节组件 + `src/renderer/src/components/dialogs/SettingsDialog.tsx` 的 `SECTION_DEFS` 登记一行。

## 7. 交互与 UI 约定

- **状态机**：`"idle" | "loading" | "done" | "error"` 为基线，按需加工具特定态（`winOnly` / `noConfig`），一个 useState 字符串判别联合，渲染按态分支。
- **异步竞态**（输入驱动请求的工具必备）：防抖 300–600ms + `seq` ref 序号，晚归旧包直接丢弃；清理函数取消定时器；输入清空时推进序号并回 idle。可参照 `FileSearchTool` 和 `TranslateTool`。
- **操作反馈**：使用 GaN.UI 的 `useToastManager`。成功通知使用具体文案和 `success` 样式，失败通知使用 `error` 样式。复制走 `navigator.clipboard` + try/catch（`src/main/app.ts` 只放行了写权限，读剪贴板走 `api.clipboardRead`）。
- **工具页布局**
  - 首页由 `src/renderer/src/components/ToolHome.css` 按面板宽度排列。宽度至少 820px 时为四列，小于 480px 时为两列，其余为三列。单个空分组显示工具箱，多个空分组保留分屏布局。
  - 在空搜索框按 `↓` 选中第一个工具，方向键移动，`Enter` 打开，第一行按 `↑` 返回搜索框。弹窗、菜单和其他输入区域单独处理按键。
  - 首页工具名使用 `text-base`，紧凑布局使用 `text-sm`，说明使用 `text-xs`，计数使用 `text-small`。界面字体使用 Outfit，等宽字体使用 IBM Plex Mono，颜色与动效取自 `src/renderer/src/index.css`。
  - JSON 和翻译把清空放在输入一侧，复制放在结果一侧。窄面板上下排列，输入变化后清空旧结果。JSON 输出按键名和值着色，内容超过 50000 个字符或 2000 个值与键名时使用纯文本。二维码内容为空时显示预览提示，扫码识别只处理可见面板内的粘贴或页面空白处的粘贴。
  - 文件后缀筛选按需展开，最多选 20 个。搜索失败和无结果分别提示。
  - 打开文字工具时聚焦输入区。激活已打开的工具时由 `focusPanel` 处理，便签通过聚焦事件定位草稿。扫码工具聚焦选图按钮，AI 未配置模型时聚焦设置入口。
- **控件与颜色**使用 GaN.UI 组件和 `src/renderer/src/index.css` 中的主题变量。深色沿用 GaN.UI 的石墨配色，使用冷灰底和蓝色强调色，浅色使用白底和松绿色。
  - 工具区是 GaN.UI DockLayout 停靠区（components/DockZone.tsx），面板内容铺满标签页：停靠区不提供外围留白，留白由各工具的根容器自己给（见下条），组边框与标签规格归 dock 皮肤；
  - 根容器吃满 `h-full`。工具栏使用 `@/components/ui/toolbar` 的 `Toolbar`（默认高度取 `--size-toolbar`，regular 43px）+ `ToolbarGroup` / `ToolbarSeparator`，搜索框用 `ToolbarSearch`。笔记目录和正文的标题栏与工作区快捷栏等高（`--size-scope-row`，36px），窄栏内正文标题和操作可换行。默认纵向流 `flex flex-col gap-2 p-3`，表单/画布类可 `p-4`（qr 先例）。
  - 结果区独立滚动，工具条使用 `flex-none`。双栏编辑器用 `border-line` 分隔，结果区底色用 `bg-well`。
  - 按钮用 `@/components/ui/button` 的 Button 组件：主操作 `appearance="standard" variant="primary"`（使用主题主色），次操作 `appearance="standard" variant="outline"`；工具内默认 **size sm**（h-22px，紧凑工具栏密度），弹窗底部主/次按钮用 **size default**（25px）。按钮文案直接写动词短语，不加方括号装饰；
  - 清空、复制、打开使用 `Button` 的 `ghost` 样式，保留可点击的内边距。危险动作用 `text-destructive`。
  - 图标动作（工具栏图标按钮、行内小图标操作）用 `Button size="icon"`（25px）或紧凑场景 `className="size-7"`（28px）；用 `active` 表达选中（自动写 `data-active` 与 `aria-pressed`）；悬停文案用 `Tooltip`，不要退回原生 `title`；
  - 文字档位：主 `text-foreground` / 次级 `text-muted-foreground` / 较弱 `text-dim-foreground`；悬停填充 `bg-(--state-hover)`、选中行 `bg-(--state-selected)`（库令牌，不要再引入应用层填充令牌）；
  - 空态用 `Empty` 族，加载用 `Spinner`，计数用 `Badge`，章节分隔用 `Marker structure="separator"` 或 `Separator`，底部固定信息条用 `StatusBar` + `StatusBarItem`，长任务进度用 `Progress`；
  - 表单行用 `Field` + `FieldLabel`（定宽标签列由 `src/renderer/src/components/dialogs/settings/shared.tsx` 的 `FormRow` 提供），`htmlFor`/`id` 必须成对，点标签要能聚焦控件；
  - 表单控件一律复用 GaN.UI 公共组件：普通单行输入用 `@/components/ui/input` 的 `Input`，固定选项使用基于 Combobox 的 `OptionCombobox`，普通多行输入用 `@/components/ui/textarea` 的 `Textarea`——输入面材质、焦点背景与错误态由组件提供，调用处只保留宽度/高度/布局类。多控件组合的复合输入（输入区内嵌按钮等）用 `@/components/ui/input-group` 的 `InputGroup` 系列，焦点与错误只由容器表达。占满整栏的编辑区 `Textarea` 覆盖 `rounded-none shadow-none dark:shadow-none`，避免内嵌卡片观感；隐藏文件入口 `input type="file"` 保留原生写法（另有可见按钮触发）。
- **键盘**：Enter 执行首选项/打开，Ctrl+Enter 绕过防抖立即提交（translate 先例），列表用方向键移动选中。Ctrl+Enter 的含义随工具定：便签是保存，文件搜索是「在文件夹里显示」（Enter 是打开），不是通用的「提交」。新增、改动工具里的快捷键，要同步到设置页「快捷键」一组（`src/renderer/src/components/dialogs/settings/ShortcutsSection.tsx`）。
- **自动处理 + 出错定位**（JSON 先例）：输入停顿约 300ms 自动处理，错了只在状态条提示，**不动光标**——边打边触发的处理一旦把光标挪走，正在打的字就被打断；只有用户点了按钮才把光标带到出错位置。报错用中文说明位置（第 N 行第 M 列），行列按原文自己算，不照搬引擎的英文报错。
- JSON 与翻译的整栏输入区使用聚焦背景色提示，局部覆盖全局键盘焦点轮廓，避免整块面板出现描边；普通表单的 `Textarea` 保留公共组件的焦点提示。

### 笔记的存储和关闭

- 全部工作区共用一份目录、收藏、关联、附件、版本和回收站。笔记窗口独立记忆窗口位置、大小和最大化状态，主题和语言跟随主窗口。工具入口唤回同一窗口。入口加载失败会释放隐藏窗口并提示重新打开。搜索和快捷栏按笔记标识打开目标，已在分栏中显示时将焦点交给目标栏，其余在左栏打开。笔记不接收剪贴板或搜索词作为正文。
- `NotebookTool.tsx` 管理目录、已打开的笔记和左右两栏。点击目录项切换笔记，右键可在右侧打开或关闭笔记。目录项显示待保存状态。切换笔记保留会话，关闭时释放。每篇笔记通过 `notebook/session.ts` 依次提交变更，使用当前修订号防止旧稿覆盖恢复后的版本。切换笔记时保持已打开的画板 iframe。切换语言时文档和导图更新词典，画板保存当前图形和正在编辑的文字，再按目标语言加载最新快照。历史预览使用独立的只读实例。
- 未交互且未修改的电子表格在容器隐藏满 15 秒后释放 Univer 实例，重新显示时从本页快照加载。分栏中可见的两张表和已操作过的表格保留实例，维持编辑框、选区和撤销栈。每个实例按当前界面语言注册词条。
- 同一编辑器内并发读取相同附件时共享一次读取和一个预览地址，编辑器关闭时释放预览地址。
- `notebook_pins` 按笔记和目标保存快捷方式。空目标代表左侧快捷启动，普通工作区按标识分别固定。快捷栏的笔记按标题排在常规条目前面。取消固定只移除当前入口。删除工作区只清理该区的笔记快捷方式。笔记或其上级文件夹放入回收站时清除涉及的全部快捷方式，还原后可重新固定。
- 主窗口和笔记窗口收到 `mp:book-changed` 后刷新目录和固定位置。主搜索匹配全库标题和拼音，同一篇只列一次，最多五篇。正文保存通过回执更新本条笔记及关联。目录读取失败时保留列表和已挂载的页面，支持手动重试，窗口重新获得焦点时补读。关联候选和反向引用在打开关联面板时计算。
- 选择和启用数据目录时检查工作区笔记表。含数据时保留原库，允许另选目录。仅在事务内确认相关表全部为空时初始化共享结构。一次性清理脚本的未完成附件记录与当前数据目录及备份绑定，完成清理后才可迁移。
- 主进程通过 `notebookSchemas.ts` 校验请求并提取快照中的附件标识，`notebook.ts` 管理目录、原生快照、搜索文本、关系和历史。`notebookFiles.ts` 按全库唯一标识核对附件，启动时清理无引用的文件。复制笔记和恢复版本共用相同附件。文档之间可以粘贴引用和附件。图片读取失败的快照只读，可重新加载或恢复完整版本。
- `Ctrl+S` 保存当前栏并按需留版。关闭笔记、关闭窗口、切换数据目录和正常退出前提交编辑框中还未落库的内容。等待结束后复查所有已打开的笔记，仍有新输入或未确认的节点属性时保留窗口。保存失败时定位到相关笔记，显示重试入口。先确认待放弃的接口草稿并检查目标目录。等其他笔记保存后暂停输入，再收齐画板编辑。等待期间新增或再次修改的接口草稿仍需确认，写指针前复核目录。取消或失败时恢复原窗口。窗口位置写入失败不影响正文保存。最小化保留会话，关窗释放编辑器，从工具入口重新打开时显示目录和新建入口。

### API 测试的存储和请求

- `api_collections` 按工作区存储已保存的接口和目录。身份验证、请求头经 Electron `safeStorage` 加密后写入 `settings` 的 `apiCredentials:<工作区 id>`，集合与密文在同一事务提交。删除工作区由外键和触发器清理两者。
- `Ctrl+S` 只提交当前接口。仅在请求编辑区通过 `Ctrl+Enter` 发送，`Ctrl+F` 搜索响应，接口树通过 `F2` 改名。文件行保留路径，主进程按发送时的内容读取。查询参数行用 `emptyKey` 区分网址中的显式空键与表格待填行。注入查询型 API Key 时保留其他参数的原始编码和顺序。
- 请求头计数和发送共用 `src/httpHeaders.ts` 的判断。手填的 `Content-Length` 和 `Transfer-Encoding` 行显示停用和说明。空正文保留媒体类型和 HTTP 状态，显示空正文提示。
- `httpSend` 只访问 HTTP 和 HTTPS，不使用浏览器的会话。每次发送有独立标识和 30 秒总超时，首个响应直接返回，包括 3xx、4xx、5xx。HTTP 101 只返回握手状态和响应头，立即关闭升级连接。gzip、deflate、br、zstd 逐层逆序解压。空正文保留 HTTP 状态，压缩数据损坏或 zstd 帧不完整时提示解码失败。遇到未知编码时 `rawEncoding` 表示按原始大小与字节提供下载。界面接收最多 2 MiB 的预览，超出的完整正文由主进程临时保管，`httpRelease` 负责取消或释放。关闭面板、替换响应和删除节点都释放关联资源。

## 8. i18n 约定

- 文案键以 `src/renderer/src/i18n/zh.ts` 为准，`src/renderer/src/i18n/en.ts` 必须同步更新。
- `tool.<id>.name` 和 `tool.<id>.desc` 分别提供本地化显示名与用途。英文命令使用工具 ID。工具内部文案使用 `<id>.<用途>`，例如 `files.placeholder`、翻译的错误码 101。
- 错误码多的外部依赖可以配一个 `<id>Err.ts` 映射模块（code → MessageKey，未收录返回 null 由调用方兜底），参考 `src/renderer/src/tools/youdaoErr.ts`。
- 面向用户的错误文案给「原因 + 出路」，如 翻译的错误码 202 提示用户检查应用密钥。

## 9. 新增工具收尾清单

- [ ] `TOOL_IDS` / registry `TOOLS` / zh+en 的 name & desc 三处都加了
- [ ] `pnpm typecheck` + `pnpm format` 通过
- [ ] `pnpm dev` 手过：打开 → 使用 → 关闭 → 重开（回初始态）；配置了 `textActionKey` 的工具要验证首次打开和再次激活时能带入文字
- [ ] 带主进程的：zod 校验生效、错误态有行内引导、密钥没进渲染包
- [ ] 平台受限的：非目标平台显示提示页且不发请求
