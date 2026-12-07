# Utaru Theme Architecture (`chit/theme.md`)

> [!IMPORTANT]
> Update rule: Before making any changes to the color palette, theme regions, fallbacks, or `.ini` format, **always ask the user first before updating this file**.

## 1. INI Format & Theme Storage

- **Built-in system themes** (`Dark`, `Light`, `Silver`) are packaged separately inside `terminal/built-in-themes/<Name>/<Name>.ini` and are never written into the user-mounted `/terminal/themes` directory. All 20 color fields must be explicitly defined in every built-in `.ini`.
- **Custom themes** live in `/terminal/themes/<Name>/<Name>.ini`.
- **First line (`theme`):** must declare `theme = Black` or `theme = White` (manual classification used for grouping, time-based switching, and base preset fallbacks; never auto-guessed from luminance).
- **Optional background image lines** (for built-in e.g. `Silver` and custom themes):
  - `background_image = <filename>` — relative filename inside the same theme directory (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.avif`; served over `/theme-images/built-in/<Theme>/<file>` or `/theme-images/custom/<Theme>/<file>`, up to 5 MB).
  - `background_mode = stretch` | `tile` — how the image is painted over `background` (`stretch` = `100% 100%`, `no-repeat`; `tile` = `auto`, `repeat`; defaults to `stretch` when `background_image` is present).
- **Theme Editor fields:** manual selector for **Тип темы / Theme type** (`Тёмная / Dark` -> `Black`, `Светлая / Light` -> `White`) and an optional **Фоновая картинка / Background image** toggle revealing **Растянуть / Замостить** (`stretch` / `tile`) plus image upload (`UTR-378`–`UTR-381` for invalid type/mode/file/size). Reviewed fields sit above the **Не разобранные / Unreviewed** divider (`accent_old` starts below the divider).
- **Bottom scroll mask under floating composer:** `#web-chat-scroll` uses a bottom `clip-path` (`--chat-scroll-bottom-clip`, preserving the vertical scrollbar width) measured from `#web-chat-input-panel` so scrolled messages never peek beneath its rounded corners while keeping `background` + `background_image` visible seamlessly.
- **Partial custom `.ini` files:** user-created `.ini` files with `theme = Black` or `theme = White` and `accent_old` (and without removed keys like `panel` or `user_message`) may omit optional color keys; omitted keys resolve via the fallback chain below.
- **Legacy / incompatible `.ini` files:** custom `.ini` files missing `theme = Black|White`, missing `accent_old`, or still using removed keys (`panel`, `user_message`) are marked incompatible:
  - Displayed at the bottom of the Utaru theme picker under **Устаревшие / Outdated** as disabled options with a red warning icon and tooltip asking to open and repair the theme in the Theme Editor.
  - If an outdated theme was previously selected, the active theme automatically resets to `dark`.
  - Still selectable in the Theme Editor source dropdown so users can open, migrate old `panel` / `user_message` / `accent` values, choose `Black` or `White`, and save into the new format.

## 2. Color Fields, Targets, Linked Elements & Fallbacks

When a color field is omitted in a valid partial custom `.ini` (`theme = Black` -> base `Dark.ini`, `theme = White` -> base `Light.ini`), it resolves in CSS / palette resolution as listed below:

| Field key (`INI`) | CSS variable | UI label (RU / EN) | Painted elements & attached parts | Fallback when omitted |
| --- | --- | --- | --- | --- |
| `background` | `--terminal-bg` | Фон чата / Chat background | Main workspace (`#workspace`), Utaru chat area (`#web-chat`), and scrolled bottom clip reveal behind floating composer. Background image (`--utaru-bg-image`) paints over this color. | Base `Black` / `White` `background` |
| `header` | `--header-bg` | Шапка / Header | Top bar (`#topbar`), session bar (`#active-session-bar`), active chat top capsules (`#active-session-identity`, `#active-session-tools` at 75% opacity), header quota cards (`.usage-card`). | Base `Black` / `White` `header` (CSS fallback `--bar-bg`) |
| `sidebar` | `--sidebar-bg` | Боковая панель / Sidebar | Left sidebar (`#sidebar`). | Base `Black` / `White` `sidebar` (CSS fallback `--bar-bg`) |
| `windows` | `--window-bg` | Окна / Windows | Settings dialog (`#settings-dialog`), Dev (`#dev-settings-popover`), modals (`dialog`), Theme Editor (`#theme-editor`), quota error popover (`#usage-issue-popover`), sign-in card (`.login-card`), CLI auth bars (`.auth-bar`, `#oauth-callback`). | Base `Black` / `White` `windows` (CSS fallback `--bar-bg`) |
| `status` | `--status-bg` | Статус / Status | Bottom-right status toast (`#status`). | Base `Black` / `White` `status` (CSS fallback `--bar-bg`) |
| `menu` | `--menu-bg` | Фон меню / Menu background | All popup/context/dropdown menus (`.sidebar-menu`, `#account-menu`, `#project-menu`, `.appearance-menu`, `#web-chat-command-list`, `#web-chat-mode-list`, `#web-chat-model-list`, `#web-chat-effort-list`, `.web-mode-badge` inside menu options). | **`input` (`Поле ввода`)** (CSS fallback `var(--utaru-input, var(--bar-bg))`) |
| `approval` | `--utaru-approval` | Подтверждение / Approval | Agent permission/approval prompt card (`.web-approval`). | Base `Black` / `White` `approval` (`var(--utaru-approval, var(--window-bg, var(--bar-bg)))`) |
| `input` | `--utaru-input` | Поле ввода / Message input | Composer container (`#web-chat-input-panel`), text attachment chips (`.web-file`), `.web-mode-badge` shield corner backing. Also acts as fallback for `menu`. | Base `Black` / `White` `input` |
| `code` | `--utaru-code` | Фон кода / Code background | Inline `code` and `pre` code blocks inside messages. | Base `Black` / `White` `code` |
| `accent` | `--utaru-accent` | Акцент / Accent | Send button (`#web-chat-send` with auto-contrast arrow `--utaru-accent-fg`), user message bubbles (`.web-message[data-role="user"]`), and Antigravity provider badge (`.badge[data-provider="antigravity"]` with auto-contrast `--utaru-accent-fg`). | Base `Black` / `White` `accent` |
| `warning` | `--warn` | Предупреждение / Warning | Account deleting label (`.account-deleting`), Remote Control starting/stopping state, quota warning button (`.usage-issue[data-severity="warning"]`), waiting activity dot (`.activity-dot[data-activity="waiting"]`), approval card border (`.web-approval`), warning tool outcome circle (`.web-tool-outcome[data-outcome="warning"]` with auto-contrast `--warn-fg`), Unrestricted shield icon (`.web-mode-shield[data-mode-tone="free"]`), and Stop response button (`#web-chat-interrupt` with shaded border, lighter hover, and auto-contrast `--warn-fg`). | Base `Black` / `White` `warning` |
| `success` | `--ok` | Успешно / Success | Auto-edits shield icon (`.web-mode-shield[data-mode-tone="edits"]`), completed tool outcome circle (`.web-tool-outcome` with auto-contrast `--ok-fg`), CLI update button (`.cli-update` with shaded border, lighter hover, and auto-contrast `--ok-fg`), and Codex provider badge (`.badge[data-provider="codex"]` with auto-contrast `--ok-fg`). | Base `Black` / `White` `success` |
| `error` | `--danger` | Ошибка / Error | Error messages (`.web-message[data-role="error"]`), form/dialog errors, `.action.danger`, `.icon-btn.danger:hover`, `.sidebar-menu button.danger`, Remote Control failure state, quota error button (`.usage-issue[data-severity="error"]`), error status border (`#status[data-error="true"]`), outdated theme badge, transparent red `×` remove button on image preview thumbnails (`.web-file.is-image .icon-btn`), and failed tool outcome circle (`.web-tool-outcome[data-outcome="failed"]` with auto-contrast `--danger-fg`). | Base `Black` / `White` `error` |
| `accent_old` | `--accent` | Акцент-олд / Accent-old | Legacy UI highlight tokens: focus outlines, links, checked states, active picker items, default `.badge`, Plan shield icon (`.web-mode-shield[data-mode-tone="plan"]`), drop `+` icon, `#sidebar-resizer` hover/drag, primary borders. *(Pending dedicated review.)* | Base `Black` / `White` `accent_old` |
| `controls` | `--tab-bg` | Элементы управления / Controls | Inputs, selects, `.action` buttons, hover on `.usage-card`, table header backgrounds, page/root base canvas. *(Pending dedicated review.)* | Base `Black` / `White` `controls` |
| `selected` | `--tab-active-bg` | Выделение / Selection | Selected rows, active/hovered items, hover on `.icon-btn` / menu options, quota track background, `.badge` default fill. *(Pending dedicated review.)* | Base `Black` / `White` `selected` |
| `text` | `--bar-fg` | Текст / Text | Primary UI & chat text, unread indicator dot. *(Pending dedicated review.)* | Base `Black` / `White` `text` |
| `muted` | `--subtle` | Второстепенный текст / Secondary text | Secondary labels, timestamps, muted metadata, scrollbar thumbs. *(Pending dedicated review.)* | Base `Black` / `White` `muted` |
| `border` | `--border` | Обводка / Border | Panel/card/input/dialog/menu borders and dividers. *(Pending dedicated review.)* | Base `Black` / `White` `border` |
| `agent_message` | `--utaru-agent` | Сообщение агента / Agent message | Agent chat message bubbles (`.web-message[data-role="agent"]`). *(Pending dedicated review.)* | **`background` (`Фон чата`)** (`var(--utaru-agent, var(--terminal-bg))`) |

## 3. Special Non-Color Theme Rules

- **Auto-contrast foreground tokens:** `UtaruChatTheme.contrastInk(hex)` computes `#ffffff` vs `#111319` using W3C relative luminance threshold `0.179` (`--utaru-accent-fg`, `--accent-fg`, `--ok-fg`, `--warn-fg`, `--danger-fg`) for solid colored buttons, badges, and tool outcome circles.
- **Copy icon (`.copy-icon`):** Uses a pure CSS cutout (`clip-path`) on the rear square so the front square is genuinely transparent across all containers without background-color matching hacks.
- **Usage card hover:** Native `title` tooltips on `.usage-card` (including the 1-second hold hint) are disabled; `#usage-issue-popover` remains for failed quota diagnostics (`windows` background).
- **Built-in `Silver`:** Keeps its frosted gradient button chrome and applies its vertical silver gradient (`#f8f9fb` → `#edeff3`) via its packaged `silver.png` (`background_mode = stretch`) over `background = #f0f1f4`.
