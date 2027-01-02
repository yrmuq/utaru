# Error codes

| Code | Meaning / Cause |
| --- | --- |
| `UTR-001` | The web username contains a colon. |
| `UTR-002` | This operation requires a JSON request. |
| `UTR-003` | The request is too large. |
| `UTR-004` | The request contains invalid JSON. |
| `UTR-005` | This page or asset could not be found. |
| `UTR-006` | Sign in to Utaru. |
| `UTR-007` | This request came from another website. |
| `UTR-008` | This request method is not supported. |
| `UTR-009` | Utaru could not complete the request. |
| `UTR-010` | Choose a CLI and enter an account name of up to 64 characters. |
| `UTR-011` | That account name is already in use. |
| `UTR-012` | The account could not be found. |
| `UTR-013` | Enter a valid project folder name. |
| `UTR-014` | The project folder could not be found. |
| `UTR-015` | Close the project’s active terminals after their work finishes. |
| `UTR-016` | This project has an unfinished operation. |
| `UTR-017` | A file or folder already uses that project name. |
| `UTR-018` | Account history could not be loaded. |
| `UTR-019` | Type the project’s exact name to confirm deletion. |
| `UTR-020` | The project operation is incomplete. Retry it from the sidebar. |
| `UTR-021` | The requested operation is already complete. |
| `UTR-022` | Could not set project access. The project filesystem must support access control lists. |
| `UTR-023` | The account limit was reached. |
| `UTR-025` | The legacy and numbered account directories both exist. |
| `UTR-030` | Could not prepare account isolation due to an invalid directory or a conflicting Linux user. |
| `UTR-031` | The account keyring did not start. |
| `UTR-032` | The official CLI could not be installed. |
| `UTR-033` | The terminal process exited with an error. |
| `UTR-034` | The terminal has already closed. |
| `UTR-035` | Choose a terminal action. |
| `UTR-036` | The chat ID is invalid. |
| `UTR-037` | Choose a project for this chat. |
| `UTR-038` | Assign the project to this account to start a new chat. |
| `UTR-039` | This chat does not belong to the selected account and project. |
| `UTR-040` | Webhook is disabled until UTARU_WEBHOOK_TOKEN is set. |
| `UTR-041` | Invalid or missing webhook token. |
| `UTR-042` | Invalid Idempotency-Key. |
| `UTR-043` | Webhook job was not found. |
| `UTR-044` | The webhook message must be a non-empty string. |
| `UTR-045` | Invalid chat identifier. |
| `UTR-046` | Invalid callbackUrl. Use an HTTP or HTTPS URL. |
| `UTR-047` | Invalid jsonSchema. Use a JSON object. |
| `UTR-048` | Provide a model identifier or a non-empty array of model identifiers. |
| `UTR-049` | An automation webhook job failed or Utaru restarted before it completed. |
| `UTR-050` | Idempotency-Key already has a different request. |
| `UTR-051` | Invalid mode for the project’s CLI. |
| `UTR-052` | Use the reasoning field for the reasoning level. |
| `UTR-053` | Invalid or conflicting `allowMcp` or `allowCommands` value. |
| `UTR-054` | Invalid chat ID. |
| `UTR-055` | Enter a single-line chat title of up to 120 characters. |
| `UTR-056` | Invalid archive setting. |
| `UTR-057` | Confirm permanent deletion of the chat. |
| `UTR-058` | Wait for the project’s jobs before editing its chats. |
| `UTR-059` | Disable Remote Control for this project first. |
| `UTR-060` | Could not configure account integrations. If an account cannot start, check the server log for unexpected mounts, links or ownership changes in its skill and memory folders. |
| `UTR-061` | This CLI is being updated. |
| `UTR-062` | Choose whether to enable project Remote Control. |
| `UTR-063` | Assign the project to an account before enabling Remote Control. |
| `UTR-064` | The CLI could not enable native Remote Control for this project. |
| `UTR-066` | Codex could not close this remote connection. |
| `UTR-067` | Could not check the CLI version. |
| `UTR-068` | Choose a supported CLI. |
| `UTR-069` | No update is available for this CLI. |
| `UTR-070` | Wait for the provider’s tasks to finish before updating. |
| `UTR-071` | The CLI update failed. |
| `UTR-072` | Enter a single-line account name of up to 64 characters. |
| `UTR-073` | Type the account’s exact name to confirm deletion. |
| `UTR-074` | Wait for this account’s tasks before deleting it. |
| `UTR-075` | Account deletion is in progress. Retry it from the account menu. |
| `UTR-076` | Account deletion is incomplete. Retry it from the account menu. |
| `UTR-077` | Could not start sign-in. |
| `UTR-078` | This sign-in attempt is no longer available. |
| `UTR-079` | Could not read or save the account theme. |
| `UTR-080` | Choose a theme supported by this account. |
| `UTR-081` | Choose an avatar from the list. |
| `UTR-082` | Shared integrations are disabled. |
| `UTR-083` | Enter a valid MCP name and server configuration. |
| `UTR-084` | An MCP server with this name already exists. |
| `UTR-085` | Authorize this MCP server in Integrations. |
| `UTR-086` | Could not connect to the MCP server. Check its URL and credentials. |
| `UTR-087` | The MCP authorization attempt expired or failed. |
| `UTR-088` | Finish the GitHub sign-in before disconnecting. |
| `UTR-089` | Could not disconnect the shared GitHub account. |
| `UTR-091` | This shared MCP server was not found. |
| `UTR-092` | Remove an MCP server before adding another. |
| `UTR-093` | The shared integration socket failed. |
| `UTR-094` | The shared MCP connection closed or the upstream request failed. |
| `UTR-095` | The shared local MCP command failed to start. |
| `UTR-096` | Shared MCP configuration for Antigravity failed. |
| `UTR-097` | The browser command requires a single HTTP or HTTPS address. |
| `UTR-098` | Choose a sign-in method. |
| `UTR-099` | Close the current sign-in before switching methods. |
| `UTR-111` | Finish the other Codex browser sign-in first. |
| `UTR-112` | Start a Codex browser sign-in first. |
| `UTR-113` | Wait for Codex to get ready for the browser sign-in. |
| `UTR-114` | Paste the full callback address for this Codex sign-in. |
| `UTR-115` | Codex could not complete the browser sign-in. Try again. |
| `UTR-116` | GitHub did not return a sign-in code in time. Try again. |
| `UTR-117` | The account model catalog could not be read. |
| `UTR-118` | None of the requested models supports the requested configuration on the account. |
| `UTR-119` | The projects are no longer in the same account. |
| `UTR-174` | Choose a valid accent color. |
| `UTR-180` | This account does not support manual resets. |
| `UTR-181` | The reset confirmation ID is invalid. |
| `UTR-182` | Could not confirm the reset result. You can retry the same confirmation. |
| `UTR-183` | The provider usage check failed with an unclassified error. |
| `UTR-240` | The CLI did not return a chat ID. |
| `UTR-241` | This chat option is unavailable. |
| `UTR-242` | This command needs the native CLI. |
| `UTR-243` | The installed CLI uses an unsupported chat protocol. |
| `UTR-244` | This CLI cannot load the saved chat in Utaru. |
| `UTR-245` | Enter a message or attach a supported file. |
| `UTR-246` | Wait for the chat to finish switching views. |
| `UTR-247` | The provider could not open this chat in Utaru. |
| `UTR-248` | This confirmation is no longer available. |
| `UTR-249` | Wait for the current chat action to finish. |
| `UTR-250` | Open a saved chat before switching views. |
| `UTR-251` | Choose a supported chat view. |
| `UTR-252` | The chat connection closed. Open the chat to reconnect. |
| `UTR-255` | Enter a valid 24-hour time or timer duration. |
| `UTR-256` | Too many scheduled messages in this chat. |
| `UTR-257` | This scheduled message was not found. |
| `UTR-258` | Could not deliver the scheduled message. |
| `UTR-370` | The name of a new Utaru theme is invalid. |
| `UTR-371` | A Utaru theme has missing or invalid hexadecimal colors. |
| `UTR-372` | A file or folder already uses the new theme's name. |
| `UTR-373` | Could not write the INI file to the themes directory. |
| `UTR-374` | The browser could not load the selected chat font. |
| `UTR-375` | The custom theme to edit could not be found or read. |
| `UTR-376` | Could not save an attachment to the project's downloads directory. |
| `UTR-377` | Could not open the project's downloads directory. |
| `UTR-378` | Choose whether the theme is Dark or Light. |
| `UTR-379` | Choose how the background image should be displayed. |
| `UTR-380` | Choose a PNG, JPG, WEBP, GIF, or AVIF image file for the theme background. |
| `UTR-381` | Theme background images must be 5 MB or smaller. |
| `UTR-382` | Enter a valid SSH entry name, host, port, username, and password or private key. |
| `UTR-383` | An SSH entry with this name already exists. |
| `UTR-384` | This SSH entry was not found. |
| `UTR-385` | Enter a valid secret name and value. |
| `UTR-386` | A secret with this name already exists. |
| `UTR-387` | This secret was not found. |
| `UTR-388` | Remove a vault entry before adding another. |
| `UTR-389` | Vault integration access was denied by the user. |
| `UTR-405` | The provider’s sign-in process ended before Utaru could confirm authentication. |
| `UTR-406` | The authorization code or callback address did not contain a valid code. |
| `UTR-550` | Account setup has already been completed. |
| `UTR-551` | Enter a valid username and a password of at least 8 characters. |
| `UTR-552` | Enter the 6-digit verification code from your authenticator app. |
| `UTR-553` | Invalid username, password, or verification code. |
| `UTR-554` | Too many failed sign-in attempts. Try again later. |
| `UTR-555` | Enter your current password to confirm this change. |
| `UTR-556` | Start two-factor setup before enabling it. |
| `UTR-557` | The verification code is invalid. |
| `UTR-558` | The device or session was not found. |
| `UTR-559` | Enter a valid device name. |
| `UTR-560` | Choose a supported notification channel and detail level. |
| `UTR-561` | Firebase is not configured or `FCM_CONFIG_FILE` is invalid. |
| `UTR-562` | Enter a valid ntfy server URL and topic. |
| `UTR-563` | Failed to send test notification. |
| `UTR-564` | Invalid setup code. Check the container logs for the SAFE_MODE code. |
| `UTR-565` | The emergency 2FA command requires an interactive root terminal inside the container. |
| `UTR-566` | The local administrator socket or the 2FA reset transaction failed. |
| `UTR-567` | The shared skills scanner failed or timed out. The last successful catalog is retained. |
| `UTR-568` | Filesystem notifications for shared skills are unavailable. Periodic scans remain active. |
| `UTR-337` | The provider did not confirm the requested thread revert. Reopen the chat to check history before retrying. |
| `UTR-338` | The edit targets an unavailable turn or the chat changed while editing. |
| `UTR-184` | Antigravity usage is temporarily unavailable. The log records the failure category and retry count. |
| `UTR-185` | Processing a quota snapshot or dispatching a reset notification failed. |
| `UTR-186` | The background quota poll could not complete. |
| `UTR-569` | The minimum weekly balance must be an integer from 0 to 100. |
| `UTR-570` | Utaru could not determine the shared skills mount options or apply read permissions on a writable mount. |
| `UTR-339` | The requested shared skill selection is invalid or no longer in the catalog. |
| `UTR-600` | Bot or task not found. |
| `UTR-601` | Check the bot name, webhook ID and settings. |
| `UTR-602` | Wait for the bot to finish its work. |
| `UTR-603` | This webhook ID is already in use in this project. |
| `UTR-604` | Enter a non-empty bot message under 200,000 characters. |
| `UTR-606` | Check the task schedule, source and message. |
| `UTR-607` | Connect GitHub in Integrations first. |
| `UTR-608` | GitHub request limit reached. |
| `UTR-609` | Cannot read this GitHub repository. |
| `UTR-610` | GitHub did not respond. Retrying later. |
| `UTR-611` | Interrupted. Check existing changes before retrying. |
| `UTR-612` | Could not save the bot task result. |
| `UTR-613` | Could not process the bot queue. |
| `UTR-614` | Could not start isolated bot session. |
| `UTR-615` | Sign in to the bot account again. |
| `UTR-616` | A Git repository with a commit is required for worktree mode. |
| `UTR-620` | Missing or invalid plugin.json. Check the name and metadata. |
| `UTR-621` | Add readable UTF-8 Markdown files under rules. Links are unsupported. |
| `UTR-622` | Plugin rules exceed 1 MiB. |
| `UTR-623` | Check the plugin selection and order. |
| `UTR-624` | Could not scan the shared plugins directory. |
| `UTR-625` | Could not prepare plugin rules for this session. |
| `UTR-630` | The Utaru proxy service is unavailable. Check the proxy Compose configuration. |
| `UTR-631` | Check the proxy profile, format and required fields. |
| `UTR-632` | Check the proxy interval, exclusions and selection policy. |
| `UTR-633` | Could not download or verify the official Xray-core release. |
| `UTR-634` | Install Xray-core or select an available version. |
| `UTR-635` | Xray-core rejected the client configuration or could not start. |
| `UTR-636` | The proxy connection failed its network check. Inspect the reported reason for a timeout, name resolution, TLS, invalid response or connection failure. |
| `UTR-637` | Could not refresh the HTTPS subscription. The previous list was kept. |
| `UTR-638` | Disconnect before changing the active connection or core version. |
| `UTR-639` | Another proxy operation is in progress. |
| `UTR-640` | Could not apply the proxy configuration. Check TUN and network permissions. |
| `UTR-641` | The proxy operation timed out. Check the connection status. |
| `UTR-642` | The background cleanup of expired subagent conversations could not finish. |
| `UTR-643` | An HTML preview could not load its source or exceeded the local preview limit. |
| `UTR-644` | Select a project and resume the suspended bot task before sending a message. |
| `UTR-645` | Project security stopped the current operation after repeated denied calls. Check the security journal before resuming the task. |
| `UTR-646` | Invalid project access list or security settings. Reload the catalog and check the limits. |
| `UTR-647` | Project or task policy denied a Vault integration request. |
| `UTR-655` | Utaru could not apply group permissions to the file exchange. Check that `/shared` is writable and supports POSIX ACLs. |
| `UTR-656` | Utaru could not open the project's private directory. Check for links, conflicting files and directory permissions. |
| `UTR-657` | The shared folder migration could not finish. Check that `public` and `private` are real directories on the writable mount, then restart to resume. |
| `UTR-658` | The chat queue exceeds 64 MiB. |
| `UTR-659` | This queued message changed or was already sent. |
| `UTR-660` | Invalid attachment range. |
| `UTR-661` | Invalid portable hook configuration. |
| `UTR-662` | Invalid package path, link or file. |
| `UTR-663` | A package can contain up to 1,500 entries and 24 MiB of data. |
| `UTR-664` | Add a SKILL.md with a valid YAML name. |
| `UTR-665` | Invalid, encrypted or unsupported ZIP archive. |
| `UTR-666` | The package changed, already exists or was removed. Reload the list. |
| `UTR-667` | The package folder is read-only. Check the mount and permissions. |
| `UTR-668` | Cannot import this GitHub link. Check the repository, ref, folder and GitHub access. |
| `UTR-669` | Could not process package files. Check folder permissions and free space. |
| `UTR-670` | This folder contains other skills. Manage each skill separately. |
| `UTR-671` | The GitHub repository archive exceeds 48 MiB. |
| `UTR-672` | Could not clean the package trash. |
| `UTR-673` | Could not read the chat preview. |
| `UTR-674` | Could not update the chat preview. |
| `UTR-675` | Native API traffic requires HTTPS or WSS. Check the trusted reverse proxy and its forwarded protocol. |
| `UTR-676` | The request does not match the native API schema, contains repeated or unknown query fields, or has an invalid submission key. |
| `UTR-677` | The native API request rate, concurrency or socket limit was reached. Wait before reconnecting. |
| `UTR-678` | This device already submitted the request ID. Refresh the affected state to check the outcome. |
| `UTR-679` | The conversation is already open in CLI mode. Close that session before opening the chat in Utaru. |
| `UTR-680` | Codex reverted the conversation but did not confirm the replacement prompt. Check the latest messages before sending again. |
| `UTR-681` | A build or cache directory is inaccessible, unsafe or owned by another account. |
| `UTR-682` | A build import could not finish. Check disk space and permissions before restarting. |
| `UTR-683` | The server could not check or remove expired build output or cache files. Check storage access. |
| `UTR-684` | The shared tool directory or its local installation service could not start. |
| `UTR-685` | The selected clock time does not exist on this date. Choose another time or use a timer. |
| `UTR-686` | The selected clock time occurs twice on this date. Use a timer to choose the exact occurrence. |
| `UTR-687` | No registered device accepted the test notification. |
| `UTR-688` | This scheduled message has already started sending and cannot be changed or cancelled. |
| `UTR-689` | Could not store the Utaru update check. The server will retry. |
| `UTR-690` | The server is preparing data during startup. Retry after the interval in the response. |
| `UTR-691` | Database access failed while removing expired security events. Cleanup will retry. |
| `UTR-692` | The server could not remove old request and device records. Expired sessions remain invalid. |
| `UTR-693` | The proxy notification monitor could not access its event history. It will retry. |
| `UTR-694` | The automatic chat title could not be saved. The provider title remains available. |
| `UTR-695` | The MCP server may have completed the operation. Utaru did not repeat it. Check the result before retrying. |
| `UTR-696` | The MCP server is reconnecting. The request is no longer queued. Retry once the server is available. |
| `UTR-697` | The storage preview expired or a selected version changed or became busy. Refresh the list before trying again. |
| `UTR-698` | Temporary workspace or migration cleanup could not finish. Check write access and available space. |
| `UTR-699` | The server could not check free disk space or complete a low-space check. Verify the storage mounts. |
| `UTR-700` | Antigravity exited without a final result. Check the project for partial changes before retrying. |
| `UTR-701` | Grok returned an incomplete or invalid result. Check the last turn and any file changes before retrying. |
| `UTR-702` | Check the Home Assistant address, token or command. |
| `UTR-703` | Could not reach Home Assistant. Check the server address and connection. |
| `UTR-704` | Home Assistant rejected the connection or command. Check the token and permissions. |
| `UTR-705` | The dashboard or connection changed. Read it again before retrying. |
| `UTR-706` | Could not read or save private Home Assistant data. |
| `UTR-707` | Home Assistant did not confirm the action. Check the result before retrying. |
| `UTR-708` | Response too large. Request one entity or a smaller dashboard. |
| `UTR-709` | Grok did not provide a valid sign-in link within 45 seconds. |
| `UTR-710` | Home Assistant could not find the requested device, dashboard or command. |
| `UTR-711` | Home Assistant rejected the submitted command parameters. |
| `UTR-712` | An account limit interrupted a bot after it sent an action to Home Assistant. Verify the result before continuing manually. |
| `UTR-713` | The project permissions or Home Assistant connection changed. Reopen settings and verify access before saving. |
