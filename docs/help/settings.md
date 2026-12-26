---
summary: Every section of the Settings page in plain words, in the order the page shows them, the account menu, and the phone app's own Settings.
group: using
order: 110
---

# Settings

## How the page works

Settings has one page per section, listed in three groups: Preferences, Work and tracking, and Data and account. On a narrow screen it is a "Section:" menu at the top.

Each section says how it saves. Profile and region, Units and format, Tracking and privacy and Help pages share one Save bar. It names the sections with unsaved changes; Save keeps them all, Discard drops them. Mileage rate and Platforms save each change at once. Account and security has its own buttons.

Some sections appear only when their module runs on your server. They are marked below.

## Profile and region

- **Name**: shown in the account menu.
- **Country**: decides which mileage rates and tax rules apply. Canada, the United States and Great Britain have country packs.
- **Province or state**: optional. Without it only the national rules apply, and the page says so.

There is no tax section: the Tax page works from these answers.

"Run setup again" asks the first-run questions again. Your answers stay until you change them.

## Mileage rate

The rate your mileage deduction uses. The first line says which is in use today.

- **Country rate** or **Your rate**: your rates replace the country's from the day each starts. Shown when your country has rates in MileWage; without them your rate is used anyway.
- **Your mileage rates**: each with its amount, the day it starts and your note. The "..." menu edits or removes one. "From the start" is a rate you set before rates had days.
- **Add a rate**: the day it starts, the rate in your currency per km or per mile, and an optional note.

A deduction at your rate is always called your rate. See [Your mileage rate](mileage-rates-and-tax.md#your-mileage-rate).

## Units and format

- **Distance unit**: kilometres or miles.
- **Currency**: a three-letter code, such as CAD or GBP.
- **Week starts on**: Monday or Sunday. Dashboards and calendars count the week from it.
- **Time format**: 24-hour or 12-hour.
- **Time zone**: all dates and times are shown in it, and the nightly backup runs at 03:30 in it. A change applies to shifts started afterwards.

## App on this device

Installs the web app so it opens in its own window, like an app. Browsers install only from an https address. If the page says it was opened at an http address, open MileWage at its Tailscale address and install it from there.

## Help pages

Help pages: show or hide the Help screen and its links. The switch "Show help pages" is on by default. Off, Help leaves the sidebar and the help links on screens go. Nothing else changes, and this section stays so you can turn it back on.

## Updates

One switch, "Check for new versions", on by default and saved at once. On, your server asks GitHub's public release list for the newest version once a day and sends nothing about you. A newer version shows a banner. Off, the server makes no daily request. See [Health and updates](health-and-updates.md).

## Platforms

Shown when the platforms module runs. The apps you work for, each with an active switch. An inactive platform drops out of the pickers, and its past labels and earnings stay. "Add a platform" adds your own. The row menu changes the badge colour and deletes a platform you added.

## Tracking and privacy

- **Detect stops and estimate active vs deadhead**: the stops switch. Shifts started afterwards follow it. Past shifts, stops and labels do not change. See [Active and deadhead miles](active-and-deadhead.md).
- **Keep raw GPS points (days)**: at least 7, 90 by default. After that, a finalized shift's points are replaced by a simplified map line. Its totals and trips stay.
- **Diagnostics level**: shown when the diagnostics module runs. Off, Basic (the default) or Verbose, which returns to Basic after 7 days. Diagnostics stay on your server and never carry coordinates.

A link leads to the Privacy page: what the phone and the server record, and who else sees something.

## Your data

Links to the Backups and Exports pages.

## AI assistants

Shown when the `mcp` module runs (on by default). Lets you connect an AI client that speaks the Model Context Protocol (such as Claude Code, Antigravity, Claude Desktop or Cursor) to your server. Nothing can connect until you create a token.

- **Create an assistant token**: give it a name, choose **Read only**, **Read and write**, or **Full access (admin)**, and choose when it expires. Copy the `mwa_...` token when it appears; MileWage keeps only a hash and cannot show it again.
- **Assistant tokens**: shows when each token was last used and when it expires. The "..." menu replaces a token's secret or revokes it at once.
- **Recent changes by assistants**: records every write or admin tool call made with a token, naming the tool, the record touched and the token used. Passwords, recovery keys, full restores and assistant tokens themselves cannot be read or changed by an assistant.

## Health

What the server can check about itself: the database, backups, free disk space, the clock and the update check, each with what to do about a Warning or a Problem, and a "Check now" button for a new version. It cannot see Docker, ports or Tailscale; for those run `infra/doctor.sh`. See [Health and updates](health-and-updates.md).

## Account and security

"Change password" needs your current password and a new one of at least 10 characters, typed twice. Other signed-in browsers are signed out; this one stays.

A link leads to the Devices page. See [Phones and devices](phones-and-devices.md).

## Server modules

A read-only list of what your server runs: each module marked On or Off, and the export formats it offers. It shows why a screen or section is missing. Modules are switched in the server's configuration when it starts, never here. See the [configuration guide](../../infra/docs/configuration.md).

## The account menu

The menu at the foot of the sidebar shows your name and holds:

- **Account**: opens Account and security.
- **Settings**: opens Profile and region.
- **Privacy**: the Privacy page.
- **Sign out**.

## On the phone

The phone app has its own Settings tab. Units, currency, time zone and time format are not set there: they come from your server, and the phone shows them under "Units and formats". Change them on the web.

- **Server**: the server this phone sends to, both its addresses, and Check, which tries the connection now. "Connect to a different server" disconnects this phone; shifts not yet sent stay on it and go only to the server they were recorded for, and it asks you to send them first.
- **Permissions**: the same screen as at first run, to fix location, notifications or battery.
- **"Still on shift?" reminder**: during a shift, asks once when you have not moved for this long: 15, 30 (the default), 45, 60, 90 or 120 minutes, or Off. Keep going carries on; End shift ends it. It never ends a shift by itself.
- **Saving battery while stopped**: always on. After 2½ minutes without moving, MileWage checks your position once a minute instead of every 5 seconds, and records fully again as soon as you move.
- **Sending**: what is not yet on the server, and Send now.
- **Appearance**: Theme (Follow the phone, Light or Dark) and "Use wallpaper colours" (Android 12 or later) instead of MileWage yellow.
- **Help**: these pages, opened on your server in the browser.
- **Diagnostics**: the mileage maths check ("Passed. This phone calculates distances exactly like your server."), versions and states, and "Copy diagnostics summary" for a bug report. The summary never holds a location.
- **About**: the app's version and build, the mileage engine's version, the open-source licences and the source code.
