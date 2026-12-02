# 样式归属

样式以职责和功能为边界。一个功能无论出现在主区、侧栏还是弹窗，其专属样式都由同一份文件拥有。

- `foundation/`：主题令牌、界面字体（`fonts.css` 自带 Geist / Geist Mono）、全局重置、基础排版、共享动画和无障碍偏好。
- `components/`：`controls.css` 拥有控件与共享内容行为，`forms.css` 拥有表单和选择器，`overlays.css` 拥有反馈与弹层，`navigation.css` 拥有导航和工具栏，`panels.css` 拥有面板外壳。
- `features/`：Agent 身份与目录、会话活动、配置、消息、工具调用、输入与待发队列、搜索、技能、偏好、供应商、远程访问、工作区、论坛、文件、Git 与 Agent 统计。
- `content/`：Markdown 正文、代码块和语法高亮，在消息、论坛与文件预览中共用。

`../styles.css` 是唯一聚合入口，按基础、共享组件、功能内容的顺序加载。共享组件拥有默认外观和交互状态；功能文件拥有布局和语义变体，例如输入区的发送按钮、供应商表单的操作栏。

## 尺度

所有功能文件共用一套尺度，新增样式不要再引入新值：

- 字体：拉丁字母用自带 Geist / Geist Mono（`src/assets/fonts`，OFL），CJK 走系统字面；组件里不要再声明其他字体族。
- 字号六档：`--text-xs` 12 / `--text-sm` 14 / `--text-body` 16 / `--text-lg` 18 / `--text-xl` 20 / `--text-2xl` 24；欢迎页大字用 `--text-display`。`.file-glyph`、`.composer-attach` 的 `font-size` 是图标尺寸而非排版字号；`.md code` 的 `0.85em` 是随正文缩放的相对值，不受六档限制。
- 行高六档：`--leading-none` 1 / `--leading-tight` 1.2 / `--leading-snug` 1.4 / `--leading-normal` 1.55 / `--leading-relaxed` 1.7 / `--leading-loose` 2；侧栏行用 `--row-line`（= snug）。px 行高只用于图标/控件垂直居中。
- 字重只有 `--weight-regular` 400 / `--weight-medium` 500 / `--weight-semibold` 600；字距只有 `--tracking-none`、`--tracking-tight`（大标题）与 `--tracking-label`（全大写小标签）。
- 圆角只有 `--r-sm` 4 / `--r` 8 / `--r-lg` 12 / `--r-xl` 16 / `--r-full`；2px 只留给预览缩略图之类的微元素。
- `padding` / `margin` / `gap` 落 2px 网格（0/2/4/6/8/10/12/14/16/18/20/24/32）；1px 只作发丝缝。
- 颜色只走 `src/theme` 的主题令牌；`foundation/tokens.css` 是主题注入前的兜底，改主题色时两处同步。

`npm run lint:styles` 会拦截手写字号、行高、字重、字距、散圆角与奇数间距。

媒体查询与触屏规则放在所属文件中，通常位于该功能的常规规则之后。全局减少动画偏好属于 `foundation/base.css`；导航抽屉属于 `components/navigation.css`；检查器抽屉属于 `components/panels.css`。不另设统一的响应式或页面覆盖文件。

复用以实际职责为依据：多个位置使用同一个控件才抽取共享样式，相同的 `display`、间距或颜色不足以构成新抽象。功能扩展时按独立的改动理由拆分，例如 Agent 文件编辑与工作区文件预览分别维护。

先使用已有的 `.btn`、`.icon-btn`、`.surface`、`.badge`、`.field` 等控件样式，以及以下共享内容行为，再补充功能变体：

- `.truncate`：单行文本省略；功能样式负责可用宽度和伸缩约束。
- `.caption`：辅助文字的颜色与字号；上下文中的字号差异由功能变体覆盖。
- `.inline-error` / `.inline-note`：纯文本的行内错误与辅助说明（颜色、字号、长文本折行）；外边距、`role` 与是否加图标由使用处决定。需要边框/底色的说明盒用 `.info-note`，需要 tone 的提示条用 `.notice`。
- `.group-label`：分组上方的大写微标题（eyebrow），只拥有颜色、字号、字重、字距与大写；留白和布局由使用处决定，新代码显式加 `.group-label`。右栏 `h3` 与工作区菜单分组仍在迁移期联合选择器里；react-select 的 `.pipi-select__group-heading` 是库生成 DOM 的永久例外。
- `.content-pane`：可伸缩、允许收缩的主内容列；功能样式负责滚动和内边距。
- `components/ResizeHandle`：左栏、右栏与检查器的唯一分隔条入口。几何与 hover / active / focus 皮肤由 `.resize-handle` 统一拥有；调用点只传上下文类（`sidebar-resize` / `right-rail-resize` / `inspector-resize`）和可访问名称，不要直接渲染 `.resize-handle`。
- `.page-scroll`：页面级滚动主体（统一留白、居中与滚动条占位）；`.page-section` 提供分区之间的默认间距；页头下方的引导文字用 `.page-intro`。
- `.column-header`：左中右三列列头共用的盒子（高度由 `--header-height` 统一，与顶栏同高；左右 16px、底边线）。列头由模板组件渲染，**每个界面三列都必须使用**：左栏 `SidebarPane`（`SidebarSectionHeader`）、中栏 `ScreenHeader`、右栏 `RightRailHead`（`RightRail` 内部也用它）。不要另写工具栏高度/内边距/底边线。
- `.section-heading`：分区标题行（标题 + 计数/提示）；`.section-heading-ruled` 追加细分隔线，`.section-count` 是计数徽标。
- `.stat-card`：概览统计卡的阴影皮肤（label + 2xl value + 可选 detail）。内部结构类沿用 `.stats-stat-label` / `.stats-stat-value` / `.stats-stat-detail`；网格列数、宽窄变体与响应式归功能样式。
- `.sidebar-row`：侧栏单行控件与选中态；行内图标按钮使用 `.icon-btn.compact`。
- `.sidebar-item`：侧栏详细行（hover / 选中 / 焦点），默认横排，`.stacked` 改成两行；`.sidebar-item-title` / `.sidebar-item-meta` 是行内标题与元信息。列表里的加载与无结果用 `.list-status`。
- `.action-menu` / `.action-menu-item`：操作菜单外壳与高亮行。命令面板和文件快开使用 `.quick-picker`、`.quick-picker-input`、`.quick-picker-results` 和 `.quick-picker-item`。
- `.panel-tab`：工具面板切换；文档页签由文件区域维护。面板与页面空态一律用 `components/EmptyState`（`compact` 侧栏/右栏、`fill` 页面主区，结构固定为 `.icon-tile` + 标题 + 说明）。
- `.right-rail-section`：右栏内容分区（`h3` 微标题 + 参数行/列表/说明）；行用 `.right-rail-kv`（左右对齐的参数对）、`.right-rail-list` / `.right-rail-item`（可点的条目行）、`.right-rail-stats` / `.right-rail-stat`（两列指标卡）、`.info-note`（inset 说明框；`.right-rail-note` 是迁移期别名）。标签墙用 `.rail-tags`（带 gap，`.tag` 自身没有外边距）；行内两行主体（名称 + 路径等次级说明）用 `.rail-item-stack`。
- `.segmented` / `.segmented-item`：互斥的视图或范围切换（统计范围、步骤类型、设置分栏、筛选 tab）；选中态统一是 accent-soft。功能样式只保留宽度、网格与密度。
- `.switch` / `.switch-thumb`：开关（40×22 轨道 + 16px 圆钮，`.compact` 为密集网格的 34×20），开启态看 `[data-state="checked"]`（`--switch-on` 蓝色实底）。一律用 `components/Switch`（Radix Switch，`role="switch"` 按钮）渲染；带文字时包 `<label className="switch-row">`（`.settings-row` 是开关靠右的设置行变体）。
- `.notice`：提示条（默认危险色），tone 用 `.warn` / `.ok` / `.info`；`.compact` 是面板内的窄条，`.banner` 是贴容器边缘的整行横幅。
- `.meta-row`：一行灰色元信息，只用 gap 排版，需要 `·` 分隔时加 `.sep`。`.status-dot` 是状态点，tone 用 `.ok` / `.warn` / `.danger` / `.accent` / `.muted`，`.halo` 加光晕。
- `.empty-state` / `.empty-card`：完整空状态（`.icon-tile` + 标题 + `.empty-state-hint` 说明 + 可选操作），一律用 `components/EmptyState` 渲染。默认密度用于页面/主区，`compact` 用于侧栏/右栏/检查器，`fill` 撑满父容器；`variant="card"` 输出带边框的 `.empty-card`（默认 `h3` 标题，`compact` 是横向紧凑变体）。手写 `.empty-card > p` 只是存量迁移兼容。
- `.meter` / `.meter-fill`：细进度条轨道与填充；默认 6px 高、accent 填充，用 `--meter-height` / `--meter-fill` 调整。宽度、ARIA 与动画节奏由使用处拥有。
- `.icon-tile`：方形图标容器；通过 `--tile-size`、`--tile-icon-size` 指定容器和图标尺寸，功能样式负责颜色、边框和圆角。侧栏详细行的 24px 图标用 `.icon-tile sidebar-item-icon`（`--hover` 底、accent 图标，选中行退回 card 底）。
- 标签族只有两个基类：`.badge`（状态/角色，sans）与 `.tag`（等宽标识）；`.pill` 换胶囊圆角，`.mono` 让 badge 用等宽字体，语义色用 `.neutral` / `.ok` / `.warn` / `.danger` / `.accent`。计数用 `.count-badge`。不要再新增 `*-badge` / `*-pill` / `*-tag` 之类的功能级变体。

共享类显式加在组件的 `className` 上，不通过跨功能选择器清单关联。关联紧密的小段样式合并维护，例如模型切换与输入区、Agent 文件编辑与配置、文件树与内容预览；不为每个子组件单独建立 CSS 文件。

移动规则时保持选择器、声明、媒体条件和有效的级联关系。特别留意同一元素上的公共类与功能类、重复的媒体条件，以及相同优先级的简写和长写属性；文件归属改变不应顺便改变界面表现。
