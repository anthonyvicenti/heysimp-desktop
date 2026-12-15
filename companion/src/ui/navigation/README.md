# Conversation navigation

Import `navigation.css` with the renderer styles. Construct `ConversationNavigation(nav, main, { act, backup: backup.choose, phone: phone?.launch })` once. Pass each host view to `beforeUpdate` before removing the previous page and to `update` after rendering the new page. Dispose at shutdown. A same-scene return restores scroll, keyboard focus and selection offsets. Draft content stays in the host. Switching scenes never copies these offsets or sends a message.

| Start | Action | Destination |
| --- | --- | --- |
| Conversation | Portrait or Character | Local editor. Scenes, Facts and notes, and Writer jump to their sections. Private notes are separate from writer facts. |
| Header | Connect phone | Existing phone panel for the selected conversation. |
| Menu | Assistant | Local activity status, permission request, Stop or recovery for the exact run. The sheet has no connector or personal session access. |
| Menu | Settings | Local AI in Setup, Privacy, Voice, Stories, Devices, Import setup, Library and Personal backup with export and restore. |
| Settings | Stories | Existing story choices and manual exchange. The existing writer review and transfer flows still own consent. |
| Welcome | Settings | Same secondary destinations with the existing import action and setup controls. |
| Secondary page | Conversation | Current thread and draft. Stop is available during a turn. |

The disclosures use native keyboard controls. Escape closes Settings then Menu. Assistant and backup use their own dialogs. A running turn or activity postpones personal backup until Stop is reachable. The host still enforces the operation at use time.

Run `npm run test:area -- src/ui/navigation` in the companion package. Tests use synthetic snapshots and matching view components. They do not launch a connector, grant device access or exercise file dialogs.
