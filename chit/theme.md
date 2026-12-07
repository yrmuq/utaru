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
- **Theme Editor fields:** manual selector for **Тип темы / Theme type** (`Тёмная / Dark` -> `Black`, `Светлая / Light` -> `White`) and an optional **Фоновая картинка / Background image** toggle revealing **Растянуть / Замостить** (`stretch` / `tile`) plus image upload (`UTR-378`–`UTR-381` for invalid type/mode/file/size).
- **Bottom scroll mask under floating composer:** `#web-chat-scroll` uses a bottom `clip-path` (`--chat-scroll-bottom-clip`, preserving the vertical scrollbar width) measured from `#web-chat-input-panel` so scrolled messages never peek beneath its rounded corners while keeping `background` + `background_image` visible seamlessly.
- **Partial custom `.ini` files:** user-created `.ini` files that specify `theme = Black` or `theme = White` may omit optional color keys; omitted keys resolve via the fallback chain below.
- **Legacy / incompatible `.ini` files:** custom `.ini` files missing `theme = Black|White` or still using the removed `panel` key are marked incompatible:
  - Displayed at the bottom of the Utaru theme picker under **Устаревшие / Outdated** as disabled options with a red warning icon and tooltip asking to open and repair the theme in the Theme Editor.
  - If an outdated theme was previously selected, the active theme automatically resets to `dark`.
  - Still selectable in the Theme Editor source dropdown so users can open, migrate old `panel` values / pick `Black` or `White`, and save into the new format.

## 2. Color Fields, Targets, Linked Elements & Fallbacks

When a color field is omitted in a valid partial custom `.ini` (`theme = Black` -> base `Dark.ini`, `theme = White` -> base `Light.ini`), it resolves in CSS / palette resolution as listed below:

| Field key (`INI`) | CSS variable | UI label (RU / EN) | Painted elements & attached parts | Fallback when omitted |
| --- | --- | --- | --- | --- |
| `background` | `--terminal-bg` | Фон чата / Chat background | Main workspace (`#workspace`), Utaru chat area (`#web-chat`), and scrolled bottom clip reveal behind floating composer. Background image (`--utaru-bg-image`) paints over this color. | Base `Black` / `White` `background` |
| `header` | `--header-bg` | Шапка / Header | Top bar (`#topbar`), session bar (`#active-session-bar`), active chat top capsules (`#active-session-identity`, `#active-session-tools` at 75% opacity), header quota cards (`.usage-card`). | Base `Black` / `White` `header` (CSS fallback `--bar-bg`) |
| `sidebar` | `--sidebar-bg` | Боковая панель / Sidebar | Left sidebar (`#sidebar`). | Base `Black` / `White` `sidebar` (CSS fallback `--bar-bg`) |
| `windows` | `--window-bg` | Окна / Windows | Settings (`#settings-popover`), Dev (`#dev-settings-popover`), modals (`dialog`), Theme Editor (`#theme-editor`), quota error popover (`#usage-issue-popover`), sign-in card (`.login-card`), CLI auth bars (`.auth-bar`, `#oauth-callback`). | Base `Black` / `White` `windows` (CSS fallback `--bar-bg`) |
| `status` | `--status-bg` | Статус / Status | Bottom-right status toast (`#status`). | Base `Black` / `White` `status` (CSS fallback `--bar-bg`) |
| `menu` | `--menu-bg` | Фон меню / Menu background | All popup/context/dropdown menus (`.sidebar-menu`, `#account-menu`, `#project-menu`, `.appearance-menu`, `#web-chat-command-list`, `#web-chat-mode-list`, `#web-chat-model-list`, `#web-chat-effort-list`, `.web-mode-badge` default fill). | **`input` (`Поле ввода`)** (CSS fallback `var(--utaru-input, var(--bar-bg))`) |
| `controls` | `--tab-bg` | Элементы управления / Controls | Inputs, selects, `.action` buttons, hover on `.usage-card`, quote/table header backgrounds, page/root base canvas. *(Pending dedicated region review.)* | Base `Black` / `White` `controls` |
| `selected` | `--tab-active-bg` | Выделение / Selection | Selected rows, active/hovered items, hover on `.icon-btn` / menu options, quota track background, `.badge` default fill. *(Pending dedicated region review.)* | Base `Black` / `White` `selected` |
| `text` | `--bar-fg` | Текст / Text | Primary UI & chat text, unread indicator dot. *(Pending dedicated region review.)* | Base `Black` / `White` `text` |
| `muted` | `--subtle` | Второстепенный текст / Secondary text | Secondary labels, timestamps, muted metadata, scrollbar thumbs. *(Pending dedicated region review.)* | Base `Black` / `White` `muted` |
| `accent` | `--accent` | Акцент / Accent | Active focus rings, links, checked states, `+` drop icon, primary borders/highlights. *(Pending dedicated region review.)* | Base `Black` / `White` `accent` |
| `border` | `--border` | Обводка / Border | Panel/card/input/dialog/menu borders and dividers. *(Pending dedicated region review.)* | Base `Black` / `White` `border` |
| `success` | `--ok` | Успех / Success | Positive states and badges. *(Pending dedicated region review.)* | Base `Black` / `White` `success` |
| `warning` | `--warn` | Предупреждение / Warning | Warning borders/icons/badges (e.g. waiting activity dot, approval border). *(Pending dedicated region review.)* | Base `Black` / `White` `warning` |
| `error` | `--danger` | Ошибка / Error | Error text/borders, `.action.danger`, `.usage-issue[data-severity="error"]`, outdated theme warning badge, **transparent red `×` remove button on image preview thumbnails (`.web-file.is-image .icon-btn`)**. *(Pending dedicated region review.)* | Base `Black` / `White` `error` |
| `user_message` | `--utaru-user` | Сообщение пользователя / User message | User chat message bubbles (`.web-message[data-role="user"]`). *(Pending dedicated region review.)* | Base `Black` / `White` `user_message` |
| `agent_message` | `--utaru-agent` | Сообщение агента / Agent message | Agent chat message bubbles (`.web-message[data-role="agent"]`). *(Pending dedicated region review.)* | **`background` (`Фон чата`)** (`var(--utaru-agent, var(--terminal-bg))`) |
| `approval` | `--utaru-approval` | Подтверждение / Approval | Agent permission/approval prompt card (`.web-approval`). | Base `Black` / `White` `approval` (`var(--utaru-approval, var(--window-bg, var(--bar-bg)))`) |
| `code` | `--utaru-code` | Фон кода / Code background | Inline `code` and `pre` code blocks inside messages. *(Pending dedicated region review.)* | Base `Black` / `White` `code` |
| `input` | `--utaru-input` | Поле ввода / Message input | Composer container (`#web-chat-input-panel`) and attachment chips (`.web-file`). | Base `Black` / `White` `input` |

## 3. Special Non-Color Theme Rules

- **Copy icon (`.copy-icon`):** Uses a pure CSS cutout (`clip-path`) on the rear square so the front square is genuinely transparent across all containers without background-color matching hacks.
- **Usage card hover:** Native `title` tooltips on `.usage-card` (including the 1-second hold hint) are disabled; `#usage-issue-popover` remains for failed quota diagnostics (`windows` background).
- **Built-in `Silver`:** Keeps its frosted gradient button chrome and applies its vertical silver gradient (`#f8f9fb` → `#edeff3`) via its packaged `silver.png` (`background_mode = stretch`) over `background = #f0f1f4`.
