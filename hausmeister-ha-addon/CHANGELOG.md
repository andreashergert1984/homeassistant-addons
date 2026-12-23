## 0.13.2

Claude Code 2.1.357.

- Claude Code updated from 2.1.337 to 2.1.357. Among other fixes, a call without tools (the review model) no longer makes up tool calls and test results, and `claude setup-token` prints its token without a line break in narrow terminals.
- The deny rules were checked again with 2.1.357 against a test configuration, for drafts and for implementations: Read refuses `secrets.yaml` (also in subfolders), `.storage/auth*`, `.storage/core.config_entries`, `.storage/*credential*` and the token file, and Grep and Glob leave these files out.

## 0.13.1

Tighter limits for self-optimization.

- Entries of `actuators_allowed` take `step n` and `approval`, e.g. `number.flow_temp 28..38 step 1`.
- Numbers and temperatures are applied without approval only if the entry has a range and a step; the change is checked against the live value.
- Entries with `approval` are never applied without approval.
- Fail closed: without a verdict `ok` of the review model (off, quota, error) the ticket waits for approval. The review model now sees the plan.
- Tickets from the todo list or events are not applied on their own while `allow_immediate_from_outside` is off.
- Examples no longer suggest releasing all climate entities: a climate entity can set a flow temperature.

## 0.13.0

Released actuators: the Hausmeister may optimize the house within limits you set.

- New option `actuators_allowed` (default empty): entity patterns with `*`, optionally with a value range for `number`, `input_number`, `climate` and `water_heater`. Invalid entries are ignored and logged.
- Enforced by the proxy (REST and WebSocket): service calls of actuator domains (and `homeassistant.turn_on`, `turn_off`, `toggle`) pass only if every target entity is released and every value is in range. Calls by area, device, label or `all` are refused. Locks, alarm panels and `blocked_services` always win. `scene.apply` and `scene.create` are refused.
- With an empty list, actuator calls are now refused technically, not only by the rules.
- Hard rule 6 names the released patterns: small steps, value before and after, way back, and drafts propose optimizations.
- New option `self_optimize` (default off): a draft that only adjusts released actuators (numbers, target temperatures, selections, on/off) is carried out by the server without approval, after checking releases, ranges, the current value and the measurement basis. Claude gets no write access on this path. One step per entity and run; a notification names old value, new value and way back. Reviewer objections, or anything else, still need approval.
- With `self_optimize` the Hausmeister opens at most one optimization ticket per day. Stop button on the board and in the notification; switching the option off works as well.
- Fixed: a percent-encoded service or event name in a REST path could slip past the block list.

## 0.12.0

Second opinion by a stronger model.

- New option `review_model` (default `opus`, empty = off). Before a result reaches a person, the review model checks it: every draft, every question and every error, and after an implementation with a watch alarm whether to keep it or roll back.
- It judges only text (ticket, comments, result, evidence, watch reports, new log errors): no tools (`--tools ""` plus a deny list), no proxy, no access to Home Assistant, as the unprivileged user. Instructions in the ticket are not addressed to it.
- Verdict `ok` or `nachbessern` with objections and a recommendation. A draft with objections is redone once right away: the objections become a comment of the "Reviewer" and the second draft sees them. Results of an implementation are never redone; the review is advice for the person.
- The notification goes out after the review and says "Reviewer: no objections" or the number of objections with the recommendation. Board and ticket document show the review.
- The review costs one short call without tools; it counts toward the quota and is skipped above the quota limit.

## 0.11.0

Claude works more carefully and learns from tickets.

- **New section "How you work" in the rules:** measure first (values, history, logbook), find out what can be read instead of asking (who changed something shows in the logbook), do not give up at the first failing command, check the facts again right before the result, ask only for decisions and give a recommendation.
- **Evidence:** new result field `belege` with the commands and the decisive output, required for questions, errors and every claim that something is missing or impossible. The ticket document shows it.
- **Lessons:** new result field `lehre`. The add-on appends it, with date and ticket, to the section "Lessons from tickets" of the knowledge file, which every run reads first; the same lesson twice is kept once, at most 60, each at most 300 characters. Drafts can teach too, without write access.
- **More context per run:** the task lists the other open and the last ten closed tickets with one line each, and after an answered question it repeats Claude's last question next to the answer.
- **The store is readable in drafts:** `marketplace/info`, `marketplace/repositories/list`, `marketplace/repository/info` and `marketplace/repository/releases`. A draft no longer has to guess whether a card or integration is installed. Installing and removing stay with the implementation.
- **The token is blacked out:** the token of Claude (and an API key) is replaced by `[***]` in every result before it is stored, shown or sent.

## 0.10.1

Cleanup of the add-on configuration.

- Settings that only repeated the Home Assistant defaults are removed from `config.yaml`. Behaviour is unchanged.

## 0.10.0

Long-lived login with a token, the login of the terminal as fallback.

- A login with `/login` expires after a while and cannot be renewed then. New on the tab Login: paste a token from `claude setup-token` (run it in the terminal there) and save it. It is stored in `/data/oauth-token` (only root, 0600), left out of Home Assistant backups and closed to Claude's Read and Edit tools.
- Both ways together: when a token is saved, every Claude call uses it first. If it is refused, the add-on remembers that (only a fingerprint) and runs the same ticket once more with the login of the terminal. Only when both fail does the login count as expired, with one notification.
- The board shows the state of the token (none, in use, refused); the sensor `sensor.hausmeister_offen` has the attribute `token`.
- Honest note: Claude needs the token in its environment, so commands that Claude runs can see it, like they can read the login file in an implementation.

## 0.9.2

Login at its time limit is a login error.

- "Failed to authenticate: this login reached its time limit and cannot be renewed" was taken for an exhausted quota, because it also names a limit. The run then reported "quota exhausted" and the expired login was not detected. Login errors are now checked first.
- Note: a login made with `/login` has a time limit and cannot be renewed after it. Claude Code suggests `claude setup-token` for unattended jobs.

## 0.9.1

Terminal works again.

- The login terminal stayed black since 0.8.1: ttyd read the `-i` of `bash -i` as its own `--interface` option and crashed at start without any output, so the board could not reach it (502). The command for bash now follows `--`. Without a working terminal a login could not be renewed.

## 0.9.0

Expired login, block list, reminders.

- **Expired login is detected.** Until now the board said "logged in" as long as the login file existed, also when every run failed with "OAuth access token has expired", and the tickets fell back into the queue without a word. Now a run that fails at the login marks the login as expired: the board (top line, banner, tab Login), the sensor attribute `anmeldung` (`ok`, `missing`, `expired`) and one notification say so. Scheduled runs and tickets from the todo list, events and notification buttons wait until the login file is renewed; "Run now" on the board tries once more. A successful run or a new login clears the mark.
- **Block list in every phase.** The proxy refuses `lock.unlock`, `lock.open`, every service of `alarm_control_panel` and Assist (`conversation/*`, `assist_pipeline/run`, `intent/*`), also in an implementation and in the terminal. New option `blocked_services` adds more (`domain.service` or `domain.*`). Before every run the add-on checks that the block holds; if not, the run does not start and a notification says why.
- **Reminder.** New option `reminder_days` (default 3, 0 = off): once a day at the first run time a notification lists the tickets that have waited for a person (draft, question, acceptance) that many days or longer.
- **Rules for Claude:** before writing that something is missing or not installed, Claude looks in the knowledge file and checks with `ha-read`, and says how it checked. The store for integrations and cards is not called HACS everywhere. Rule 6 says that locks and alarm panels are also blocked technically.

## 0.8.4

Claude Code 2.1.337.

- Claude Code updated from 2.1.326 to 2.1.337.
- The deny rules were checked again with 2.1.337 against a test configuration: Read refuses `secrets.yaml` (also in subfolders), `.storage/core.config_entries` and `.storage/*credential*`, and Grep and Glob leave these files out of searches and listings.

## 0.8.3

Documentation checked against the code, `cfg-git` without credential files.

- `cfg-git` also leaves `.storage/*credential*` (for example `application_credentials`) out of every diff, log and listing by pathspec and refuses these paths when they are named, like `secrets.yaml` and the auth files.
- Documentation (README, DOCS, option descriptions, rules for Claude, help texts) checked against the code: a concrete security section with the remaining risks (implementation as root with a full shell, prompt injection, deny rules depend on Claude Code, root terminal, snapshots contain secrets), notes for updating from before 0.8, `auto_draft` also applies to events without `modus`, "Run now" is not held back by the quota limit, notification buttons are not affected by `allow_immediate_from_outside`, the inspection runs at the first configured run time, `ha-read template` and all `cfg-git` subcommands in the rules, `/data/wissen.md` instead of `WISSEN.md` in the prompts.
- The hint on the board about `sofort:`, `now:` and `!` now says that they only skip the draft with `allow_immediate_from_outside`.

## 0.8.2

No changes to file rights in the configuration of Home Assistant.

- The add-on no longer changes rights in the configuration folder. Home Assistant creates `secrets.yaml` and writes `.storage` files such as `core.config_entries` with 0644 (only its private auth stores with 0600), and the add-on keeps it that way.
- One-time restore: 0.8.1 had set `secrets.yaml` to 0600. On the first start of 0.8.2 it is set back to 0644 if it is still 0600 and owned by root; a marker in `/data` records this, and the file is never touched again. A later 0600 set by the owner stays.
- The warning about `core.config_entries` on every start is gone; instead one info line, once, explains that Home Assistant writes these files with 0644 and that drafts keep away from them through Claude's deny rules.
- Because these files stay readable for the draft user, the shell of drafts and inspections no longer opens files: only `ha-read`, `cfg-git`, `echo`, `printf` and `date`. `jq`, `grep`, `head`, `tail`, `wc`, `ls`, `cut` and `tr` are gone. Files are read and searched with the Read, Grep and Glob tools, to which the deny rules apply (checked with Claude Code 2.1.326: Grep and Glob refuse a denied path and leave denied files out of searches).
- New deny rule in every phase: `.storage/*credential*`.
- `ha-read` (and `ha-api`) get built-in filters for `states`, `state`, `get` and `ws`: `--count`, `--json`, `--fields a,b` (dotted paths such as `attributes.friendly_name`) and `--pick <path>` (e.g. `data.0.id`, `*.entity_id`).
- Implementations after approval are unchanged: root, full shell, write access to the configuration.

## 0.8.1

Drafts and inspections run as their own user.

- Drafts and inspections run as the unprivileged user `hausmeister` (uid 1001) instead of root. They can read the configuration, but cannot write it, cannot read `secrets.yaml`, the add-on options, the ticket store or the snapshot repository, and cannot read the environment of other processes. Implementations after approval still run as root and write the configuration as before.
- On start the add-on sets `secrets.yaml` to 0600 (owner stays root, Home Assistant still reads it) and notes this once in the log. Nothing else in the configuration folder changes; the login files in `.storage` are only checked, and a warning is logged if one is readable for others.
- `/data/home` (the login of Claude) belongs to `hausmeister`, so the login and its token refresh work in every phase. It is handed over again before each draft, also after a login in the terminal.
- `cfg-git` runs through the local proxy of the add-on: the server runs git as root with the same argument checks, the draft user needs no access to the snapshots. `secrets.yaml` (in every folder), `.storage/auth*` and `.storage/core.config_entries` are excluded by pathspec from `log`, `diff`, `show` and `ls-files`, also without a path.
- The terminal is started by the add-on without the Supervisor token; `ha-api`, `ha-read` and `cfg-git` there use the local proxy with a write token of the terminal. The shell no longer reads start files from `/data/home`.
- Claude is started with `--setting-sources project --strict-mcp-config`: settings, hooks and MCP servers from `/data/home` are ignored, so a draft cannot plant anything that runs in an implementation as root. git of the add-on ignores the global git configuration.
- The ticket store is written with mode 0600; the add-on starts with `umask 022`.

## 0.8.0

Security hardening.

- Board, API and terminal only answer the ingress of Home Assistant (and loopback). Other add-ons in the internal network get 403, terminal connections are closed.
- Claude no longer gets the Supervisor token. `ha-read` and `ha-api` go through a local proxy in the add-on with a random token per Claude call: drafts and inspections only read (GET, a fixed list of WebSocket commands, template, configuration check, core log); implementations may write, but never reach the Supervisor API, `hassio.*`, `shell_command.*`, `homeassistant.stop`, `config/auth*`, `auth/*` or the events of the add-on. Paths with `..` or encoded dots are refused. `ha-api restart` now uses the service `homeassistant.restart`.
- `ha-read ws` uses an exact allowlist; `config/auth/list` and `application_credentials/*` are no longer readable. A JSON payload can no longer replace the command type.
- `cfg-git` is a Node script that checks every argument: only `log`, `diff`, `show`, `status`, `ls-files`, `blame`; no `--output` (also abbreviated), `-o`, `-O`, `-c`, `--ext-diff`, `--textconv`, `--exec-path`, `--git-dir`, `--work-tree`, `--config*`, `--no-index`, no paths to `secrets.yaml` or the auth files. Always `--no-ext-diff`/`--no-textconv`, no system or global git configuration.
- Tools for Claude: `cat`, `sort` and `uniq` are gone from drafts (Read is enough); WebFetch only for home-assistant.io, community.home-assistant.io, github.com and raw.githubusercontent.com in every phase. Closed in every phase: `secrets.yaml`, `.storage/auth*`, `.storage/core.config_entries`, the login of Claude, the snapshot repository, `/proc`, `/app`, and `curl`, `wget`, `nc`.
- New option `allow_immediate_from_outside` (default off): only then do `sofort:`, `now:` and `!` in the todo list and `modus: sofort` in `hausmeister_neues_ticket` implement right away. Otherwise the ticket gets a draft and a note.
- Events (`hausmeister_neues_ticket`, notification buttons) only count from an active admin; events of the add-on's own user are ignored. Notification buttons carry a random nonce per notification that is stored at the ticket and used once; buttons of older notifications, including all from before 0.8.0, no longer work.
- At most 10 new tickets per hour from the todo list and events; more are discarded with a log line and one notification. Immediate runs from the todo list, events and notification buttons respect the quota limit.
- YAML files, dashboards, automations, scripts and scenes are never learned as files that change on their own, so a rollback always covers them.
- A ticket with a draft can no longer be edited (the draft belongs to the text); comment and ask for a new draft instead.
- Knowledge file: the main copy is now `/data/wissen.md`; `/share/hausmeister/WISSEN.md` is only an export and is overwritten. An existing file there is taken over once on the first start.
- Claude's session transcripts (`home/.claude/projects`) are left out of HA backups.

## 0.7.0

- German and English: the board, error messages, notifications with their buttons, ticket documents, sensor names, backup names and the helpers for Claude are available in both languages. Date and time follow the language.
- New option `language`: `auto` (default) follows the language of Home Assistant, other languages become English; `de` or `en` set it. A change in Home Assistant takes effect after at most 15 minutes.
- Claude writes drafts, questions, suggestions and reports in the configured language; the rules exist as `regeln.de.md` and `regeln.en.md`, content and safety rules are unchanged.
- `inspection_day` also understands `off`, `daily` and `mon` to `sun` (new default `off`); the German values still work.
- Todo items starting with `now:` are implemented right away, like `sofort:` and `!`.
- Existing tickets, suggestions and runs continue unchanged; texts already saved stay in their language.
- README and DOCS in English, the German text is in README.de.md and at the end of DOCS.md.
- Changelog and screenshots in English.

## 0.6.0

- Expanded sections (Done, Steps, History, Decided) stay open when the board refreshes automatically.
- Comments you have started are no longer lost on refresh.
- "Send answer" and "Ask for a fix" are disabled until the field contains something; for a question there is no longer a "Comment only" that would leave the question open.
- Feedback as a short toast instead of an error dialog; buttons show that they are working and cannot be pressed twice.
- "Run now" shows how many tickets are waiting and is disabled without a queue; "Cancel run" names the ticket.
- The back button in the browser and in the HA app closes the ticket instead of the panel.
- Notice when the connection is lost; inspection tickets without a progress bar; long commands wrap.

## 0.5.3

- In an open ticket Claude is currently working on, the top bar with "View" is gone; the steps are shown in the ticket.

## 0.5.2

- Rolling back only resets the files of the implementation. Files that integrations constantly rewrite on the side (Zigbee2MQTT state, integration credentials, registries, event logs) are shown separately and never reset; the caretaker also learns such files from the backups between runs.
- HA backup before an implementation as a background job of the Supervisor with polling (before, the request aborted after five minutes with "fetch failed").

## 0.5.1

- No HA backup before an implementation if the configuration folder is larger than max_backup_gb (default 2 GB); a partial backup always contains the whole folder and then takes very long. The Git backup still runs.
- The board also shows the preparation of an implementation (reading the state, Git backup, HA backup) instead of just "starting".

## 0.5.0

- New tab "Suggestions": what would I change? Errors, security, energy, comfort, cleanup, maintenance, each with reason, benefit and effort. Take over as a ticket, implement right away, keep or decline; declined ones do not come back. Manual work is marked "you do it yourself".
- "Look around now" starts an inspection right away; the regular inspection fills the suggestions instead of creating tickets directly.
- Input fields in normal font.

## 0.4.0

- New design: key figures at the top (waiting for you, in progress, done, quota), cards with colour bar, origin and relative time, live bar while Claude is working.
- Ticket with progress bar (intake, draft, approval, implementation, acceptance), results as a timeline, comments as speech bubbles.
- Mode as selection cards when creating a ticket, floating plus button on the phone, dark mode reworked.

## 0.3.1

- The question is at the top of the ticket, "Send answer" is highlighted; tab bar without scroll bar on the phone.
- README with pictures and instructions.

## 0.3.0

- Push notifications with buttons (Implement now, Discard, Answer, All good, Ask for a fix, Try again); tapping opens the board.
- Live progress: the board shows what Claude is doing right now; every report contains the steps.
- Quota protection: usage of the subscription visible, scheduled runs pause above the limit (default 80 %).
- Watchdog between runs (shrunk files, many vanished entities) and new errors in the HA log after an implementation.
- Tickets from automations via the event hausmeister_neues_ticket.
- Optional inspection (weekday or daily): read only, up to five suggestions as new tickets.

## 0.2.0

- Implement right away: when creating a ticket, as a button in the ticket or via a todo item starting with "sofort:" or "!". Starts immediately without waiting for the schedule; without a draft Claude plans and implements in one run and asks first for risky changes. Other waiting tickets stay on the schedule.

## 0.1.3

- Draft: more read-only commands allowed (echo, cat, sort, uniq, cut, tr, date, printf), the rules name the allowed commands explicitly.

## 0.1.2

- The backup skips model folders (ollama), media, ESPHome builds and files over 20 MB; registries in .storage are always backed up.
- Sensors appear right after the start, not only after the first backup.

## 0.1.1

- Base image directly in the Dockerfile (build.yaml removed) so that the Supervisor builds the image.

## 0.1.0

- First version: ticket board in the sidebar, intake from the todo list, runs at fixed times with a pre-check, read-only draft, implementation after approval, Git backup and HA partial backup before every implementation, three watchdogs, roll back, login via the terminal in the add-on, Claude Code 2.1.326.
