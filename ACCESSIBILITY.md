# Accessibility

Team Inbox should be usable by everyone on a team, including people who use a keyboard only, a screen reader, screen magnification or reduced motion.

## Our aim

We aim to meet the [Web Content Accessibility Guidelines (WCAG) 2.1](https://www.w3.org/TR/WCAG21/) at level AA. **The app has not been formally audited, so we do not claim conformance yet.** This page describes what has been built and checked, and what we know is missing.

## What is supported

- **Keyboard:** every control can be reached and used with the keyboard, and shows a visible focus ring. A "Skip to content" link is the first stop on the page.
- **Shortcuts:**

  | Keys | Action |
  |---|---|
  | `Ctrl` + `K` (`Cmd` + `K` on a Mac) | Search conversations |
  | `Alt` + `↑` / `Alt` + `↓` | Previous or next conversation |
  | `/` in an empty reply box | Open quick replies |
  | `Esc` | Close a menu or dialog |

- **Screen readers:** controls have names, the main areas of the page are labelled landmarks, toggles report whether they are on, and new messages and status changes are announced.
- **Dialogs and menus:** focus moves into a dialog, stays there while it is open, and returns to the button that opened it.
- **Colour:** light and dark themes that follow the device setting, or can be set in **Account → Appearance**. Status is shown with text as well as colour.
- **Motion:** animations are reduced when the device asks for reduced motion.
- **Zoom and small screens:** the layout adapts down to phone width.

## Supported environments

Team Inbox is a web app for current versions of Chrome, Edge, Firefox and Safari, on desktop and mobile. It is developed and checked mainly in Chromium-based browsers.

## Known limitations

- **No screen reader testing yet.** Names, roles and announcements were checked in the browser's accessibility tree, but not with NVDA, JAWS, VoiceOver or TalkBack.
- **Colour contrast has not been measured** for every text and background pair in both themes.
- **The dashboard chart shows daily values on mouse hover only.** The same figures are available with the **Download CSV** button beside it.
- **Dropping a file onto a conversation needs a mouse.** The **Attach** button and pasting do the same thing.
- **Settings pages** have had less checking than the inbox.
- **Message content comes from WhatsApp contacts.** Images, voice messages and videos they send arrive without text alternatives or captions.

## Reporting a barrier

If something stops you from using Team Inbox, please [open an issue](https://github.com/jamalnasir/team-inbox/issues/new/choose) and tell us:

- what you were trying to do and what happened,
- your browser and operating system,
- any assistive technology you use, with its version.

Accessibility barriers are treated as bugs, not feature requests.

_Last reviewed: December 2026._
