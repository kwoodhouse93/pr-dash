# Release notes

What changed in PR Dash, newest first, with a section for each day that changed something. The pictures are of the demo (`npm run demo`), which runs on invented pull requests. Notes before 24 November were written afterwards from the commit history and have no pictures.

## 23 December 2026

### A calmer Agents page

The Agents page has three groups: what needs you, what is running, and everything else as Idle, with the oldest folded away. Only the ones that need you take more than a line. Point at a session for its tool, tokens, branch and last words; its last two hours are at the top of the session once you open it. The menu at the top right groups by machine or pull request instead.

![The Agents page, with five sessions that need you above the running and idle ones](media/2026-12-23/calmer-agents.png)

### Health of a machine

The Machines page has a Health side, which shows how much agent time went on builds and tests over the last 30 days and how much of it was lost because the machine was busy. Pick a day to see when jobs piled up. Below that is what slows down the most, and how much time a second machine, a bigger one or taking turns would win back. A devbox shows these once its station is updated.

![The Health side of the Machines page, with time lost each day, what slows down and what would help](media/2026-12-23/machine-health.png)

### Agents move where you can see them

When an agent on the Agents page starts, stops or needs you, its line slides to its new place and stays lit for a moment, so you can follow it while several change at once. The list beside an open session does the same.

![A session sliding down to Running once it is answered](media/2026-12-23/agent-moves.gif)

### Going cold

A Claude session is cheapest to reply to within an hour of its last turn, before it has to read the whole conversation again. On the Agents page a session says so in its last ten minutes. Pick Going cold in the menu at the top right to list every one with time left, the most urgent first, with how many tokens it would read again. A devbox shows these once its station is updated.

![The Agents page, with the sessions going cold first](media/2026-12-23/going-cold.png)

### Back and forward between pages

Back and Forward move between the pages of the dashboard, a session, a group of Settings and an open review, in a browser or the desktop app. A review comes back at the line you were reading, with a comment you had begun still in its box, so you can look at the merge queue and return. In the desktop app they also move between tabs, in the order you looked at them: ⌘[ and ⌘], or the arrows at the top.

### Usage

A new page on the rail shows how much of each Claude and ChatGPT plan your agents have used, when each limit resets and what has been billed on top. Below that is where the tokens went over 7 or 30 days, by repository, model, machine, tool or account, valued at API prices, and which account each tool runs on. A devbox is counted once its station is updated.

![The Usage page, with two plans' limits and what each repository used](media/2026-12-23/usage.png)

### What spends the GitHub budget

Settings, under Sync, says what the GitHub budget went on: each kind of thing PR Dash reads, and everything else signed in as you, such as agents and other machines. Below that are the busiest hours of the last day, so an hour that ran out can still be looked into once it is over.

![The Sync settings, with points spent by PR Dash and by everything else](media/2026-12-23/github-budget.png)

### Page names

Drag the line to the right of the page icons, or double-click it, to show each page's name beside its icon. Do the same again to go back to icons alone. Settings has the same choice, as Show page names under Appearance. A narrow window always shows only the icons.

![My PRs, with each page named beside its icon down the left edge](media/2026-12-23/page-names.png)

### From a machine to its sessions

On the Machines page, click an agent in what runs on a machine to open its session on the Agents page.

![An agent's line on the Machines page, lit under the pointer](media/2026-12-23/machine-session-link.png)

### Codex conversations

Open a Codex session that is running in a terminal on this Mac to read its conversation, send it a message or stop it, from the Agents page. When it asks to be allowed something, answer in its terminal. Codex on another machine is still read there.

![A Codex session open in PR Dash, with a box to message it](media/2026-12-23/codex-session.png)

### Today's counts, on every page

What you have merged and reviewed today, and the agents you have started, are back at the top right, and now on every page rather than only the two lists. Click a count to open its side of Activity.

![The top bar, with today's merges, reviews and agents counted at the right](media/2026-12-23/today-counts.png)

### Images in conversations

A T3 Code conversation shows its images: the ones you attached and the ones the agent took. Click one to see it in full. They show for sessions on this machine, as long as the file is still there.

![An open session with a picture of the page the agent worked on](media/2026-12-23/session-images.png)

### Also

- A devbox's instance type and hourly price now update by themselves after it is resized, once the devbox reports them. Read again, in Settings, is only for when you do not want to wait.
- With Christmas snow on, the snowplough button is now in the bottom-right corner, so it no longer covers the Settings cog.

## 22 December 2026

### Start things from ⌘K

The ⌘K box now does things as well as finding them. Type `start` and a machine's name, `merge` and a number, or `cut` for a release train; merging, cutting a train and stopping a machine ask first. Press Tab on a pull request, or type its number and a space, to see what can be done there: merge it, or start an agent on its conflict, failing checks or threads. Anything else you type becomes the agent's prompt.

![The command box narrowed to one pull request, with a prompt typed for an agent](media/2026-12-22/command-actions.png)

### Inspect and Grok Build conversations

Open an Inspect or Grok Build session on the Agents page to read its conversation, send it a message or stop it, the same way as a T3 Code session. A message also starts a finished one again. Grok Build shares what was said but not the commands it ran, so those are left out.

![An Inspect session open in PR Dash, with its steps folded between messages](media/2026-12-22/cloud-conversation.png)

### Tokens for cloud sessions

Inspect and Grok Build sessions show how many tokens they have used, on the Agents page and in its History. Inspect's cost stays beside its count.

### Recent T3 Code threads

The Agents page ends with a Recent group: the T3 Code threads that stopped in the last three days, with the last thing each one said. Open one to read it, and send it a message to start it again.

![The Recent group at the end of the Agents page, with three stopped threads](media/2026-12-22/recent-threads.png)

### Pages down the left edge

The tabs and buttons along the top are now icons down the left edge, in the same place on every page. My PRs and Review each have their own, and hovering an icon names it. An amber dot means something there waits on you, and a red one means something has failed; the status bar says the rest in words. Keyboard shortcuts are at the bottom of the menu in Settings, or press `?`.

![My PRs, with the pages down the left edge and the status bar along the bottom](media/2026-12-22/page-rail.png)

### The rail stays beside your tabs

In the desktop app, a GitHub or Linear tab opens inside the rail and the status bar, so both stay in view and up to date. The sidebar has moved to the right and lists open tabs only, agents' tabs among them; its links and its list of agents are on the rail and the Agents page now. The button at the top right swaps it for tabs along the top. This is part of the app itself, so the app has to be installed again to get it.

![The desktop app, with the pages at the left and the open tabs at the right](media/2026-12-22/desktop-tabs.png)

### A status bar

A line along the bottom of every page says how your agents, releases, merge queue and machines are doing. It is dim when nothing is going on, amber when something waits on you and red when something has failed. Click one to open its page. The refresh button has moved to its right-hand end.

![The status bar, with agents waiting, trains held, two merges going and a busy machine](media/2026-12-22/status-bar.png)

### A page for your machines

Machines has a page of its own, with what runs on each machine already open and what they have cost today between them. Start and stop a machine from it. It is on the rail at the left once you add a devbox in Settings, and it replaces the Machines popup.

![The Machines page, with a busy devbox, a stopped one and what runs on each](media/2026-12-22/machines-page.png)

### Answer, message and stop sessions

An open T3 Code session can be answered, messaged and stopped from PR Dash. Its questions show under the conversation with their options, or write your own answer. At any other time there is a box to send it a message, which also starts a finished session again. Stop, at the top, stops it and any agents it started. Sessions that run with full access need PR Dash to have it too: press Connect again under Agents in Settings, and pick Full access on T3 Code's page.

![A session's question, with an option picked](media/2026-12-22/answer-session.png)

### Go anywhere with ⌘K

Press ⌘K, or Ctrl+K off a Mac, to open a box that goes to a page, a pull request or a setting by name. It starts with what is waiting on you. Type a title, a number, a Linear issue or a setting, move with the arrow keys, and press Enter to go there.

![The command box, with a few pull requests and agents waiting on you above the pages](media/2026-12-22/command-box.png)

### Read a session's conversation

Click a line on the Agents page to open the session, with the others listed beside it. A T3 Code thread shows its conversation as it happens: your messages, the agent's replies, and the commands and edits between them. Esc goes back to the list.

![An open session, with its conversation and the other sessions beside it](media/2026-12-22/open-session.png)

### The Agents page, a line for each session

Each session on the Agents page is one line: what it is doing now or asking you, its pull request and checks, a strip of its last two hours, where it runs, how long it has been at it, and its tokens. Group the lines by state, machine or pull request with the buttons at the top right.

![The Agents page, with sessions waiting, running and between turns on several machines](media/2026-12-22/agents-rows.png)

### Cut a train now

You can cut a release train from the Releases page instead of waiting for the next slot. Open a repository's card and press Cut train now: it lists what is ready and says if it replaces a train that is waiting for approval. The new train still needs approval before it deploys. If nothing could ship, a line at the top says so and links to the run that says why.

![The dialog for cutting a train, listing what is ready and the train it replaces](media/2026-12-22/cut-train.png)

### Videos in descriptions play

A video dropped into a pull request description on GitHub now plays in the description on the review page, with the usual play, seek and full-screen controls, instead of showing as a bare link. If it can't be loaded, its link is shown as before.

![A pull request description with a video player under its testing steps](media/2026-12-22/description-video.png)

### Machines in the top bar

Once you add a devbox in Settings, the top bar has a Machines button, with a pip when a machine is busy, struggling or not answering. It opens a list of your machines with their CPU, memory and disk over the last two minutes and what each has cost today, and the round button on each starts or stops it.

![The Machines popover, with one devbox struggling and one stopped](media/2026-12-22/machines-popover.png)

### What runs on each machine

Under each running machine in the Machines popover, a line opens to what runs on it, with how much memory and CPU each thing uses: its agents with their pull request, the machine's other worktrees, and Docker. The agents are the ones you started from PR Dash and every T3 Code thread that is going, wherever it was started. A thread between turns has a grey dot and is not counted as running. A machine other than this one needs its T3 Code connected and paired in Settings → Agents for its threads to show. It opens by itself when a machine is struggling, and whatever uses the most memory is marked in red.

![A busy devbox with what runs on it open](media/2026-12-22/machine-sessions.png)

### Every T3 Code thread on the Agents page

The Agents page lists every thread going in T3 Code, not only the ones you started from PR Dash, and including those with no pull request yet. Each agent shows the machine it runs on, or Cloud, and one that is only between turns, such as while it watches a pull request, has a group of its own instead of saying it needs you. T3 Code has to be connected in Settings → Agents, and another machine's T3 Code paired there.

![The Agents page, with a thread waiting on a devbox, another between turns on the Mac, and a finished Inspect session with its cost](media/2026-12-22/agents-page.png)

### Inspect and Grok Build sessions on the Agents page

The Agents page also lists your own Inspect and Grok Build sessions, wherever you started them, while they run and for three days after. Inspect's show how long they took and what they cost, and Grok Build's how long the last run took. A provider shows up once its key is set and it is switched on in Settings → Agents.

### Claude Code and Codex sessions opened in a terminal

Claude Code and Codex sessions you start yourself in a terminal now show on the Agents page and under their machine in the Machines popover, with whether each is working, waiting for you or done with its turn. They show for the Mac PR Dash runs on and for each devbox in Settings → Machines, once the devbox's station is updated.

![A Claude Code session waiting for an answer and a Codex one at work, both in terminals on a devbox](media/2026-12-22/terminal-sessions.png)

### History on the Agents page

The Agents page has a History side, with how long agents worked and waited for you on each of the last 30 days. Pick a day to see its timeline: what ran on each machine and in the cloud, and how busy the machine was meanwhile. Point anywhere along it to read everything at that moment. It is recorded once a minute while PR Dash is running, so it starts from when you get this version, and time while PR Dash is closed is left blank.

![A day of agents on two devboxes, a Mac and in the cloud, under a chart of the last 30 days](media/2026-12-22/history.png)

### Tokens for each session

Claude Code and Codex sessions, and T3 Code threads running them, show how many tokens they have used, subagents included, on both sides of the Agents page. Open one to see how much was read for the first time, read again from the cache and written, and by which model. It is a count and not a cost, since a subscription may cover it. A thread that shares its worktree with another shows none, and a devbox shows them once its station is updated.

![A T3 Code thread opened to show the tokens it has used](media/2026-12-22/session-tokens.png)

### Machines in Settings

Settings has a Machines page under Workspace, after Agents, for the devboxes your agents run on. Add a devbox by its name on your tailnet, or pick one PR Dash finds there, and each machine gets a card showing what it supports, whether it alerts you when it's struggling, and when its manifest was last read. The Mac PR Dash runs on is always listed.

![The Machines page in Settings, with one devbox opened](media/2026-12-22/machines-settings.png)

### Also

- An open session keeps its state, time, machine, tokens and branch at the top as you scroll its conversation.
- Christmas snow settles on top of the status bar, and the snowplough drives along it.
- A devbox's readings, sessions and start and stop link are given only to the devbox's owner on Tailscale, once its station is updated. To let someone else watch it, add their Tailscale login to `STATION_ALLOW` on the devbox.
- Connecting to T3 Code with Full access works. T3 Code used to turn down the pairing code PR Dash gives you for it.
- The Releases page opens straight away with the trains as they were last read, and says how old that is until GitHub answers.
- The robot button in the top bar no longer has a yellow dot, which covered its count. Hover the button to see how many agents wait for you.
- A notification when a machine starts struggling, switched per machine in Settings → Machines.
- The Machines popover lists the worktrees in use on the Mac PR Dash runs on, with their memory and CPU, as it does for a devbox.
- Settings → Machines ticks the tools a machine runs, such as T3 Code and Orca. They showed as not there.

## 21 December 2026

### Releases in the desktop app's sidebar

Once release trains are set up, the desktop app's sidebar has a Releases link at the bottom, between Agents and Merge queue. It opens the same Releases page as the train button in the toolbar.

## 18 December 2026

### Clicking a row selects it

Clicking a row, or opening a menu or popup from it, now selects that row, the same way `j` and `k` do. When a drawer or menu closes you can see which row you came from, and `j`, `k`, Enter and `.` carry on from there.

![The row whose menu was opened is selected](media/2026-12-18/row-marked.png)

### Also

- Snow settles across a split Merge button as one drift, instead of two lumps with a dip where the halves meet.

## 17 December 2026

### Sounds across Settings

With Button sounds on, the rest of Settings now sounds too: moving between its pages, picking a search result, choosing a theme or a merge method, and opening a menu. Switches, segmented choices and the lines that open and shut already did.

### Search settings

A search box sits above the list of pages in Settings. Type a setting's name, or another word for it such as "squash" or "fallback", and the matches are listed with the page each is on. Pick one, or press Enter, to go to it; the setting is marked for a moment so you can see where it is. Repositories and agent providers can be found by name too, and by other names: "cursor" finds Grok Build, and "merge requests" finds Pull requests.

![Searching Settings for merge](media/2026-12-17/settings-search.png)

### Switch an agent provider off

Each provider's card in Settings, under Agents, has a switch. Off, that provider starts no agent: it can't be the default, it isn't offered when another fails, and nothing started by hand reaches it. A repository set to it keeps its choice and uses the default meanwhile; its line under Repositories says so, and the settings cog shows a dot until you pick another provider for it or switch the first back on. The provider agents start with can't be switched off until you choose another, and only a provider that is ready and switched on can be chosen.

![Agents in Settings with Orca switched off](media/2026-12-17/provider-switches.png)

### A card for each agent provider

Agents in Settings starts with the defaults: which provider starts agents, and which to offer when it can't. Below that each provider has its own card, with its settings inside. A provider nothing starts with is shut and says what it is set to on one line; click it to open. The defaults card says how many repositories use something else and takes you to them.

![Agents in Settings, with a card for each provider](media/2026-12-17/agent-cards.png)

### One line per repository

Repositories in Settings is one list. Each repository's line says how many approval checks and review bots it has and which agent it uses, coloured when that differs from the default. Open a line to change them, set its icon, or remove it. Approval checks, Bot reviewers and the agents table no longer list the repositories again. Every bot seen has a card of its own below the list, which opens to show them in groups.

![Repositories in Settings, with one repository opened](media/2026-12-17/repository-rows.png)

### Settings regrouped

The Settings rail is in three groups. Workspace is how you work: Repositories, Pull requests, Agents, Initiatives and Releases, each now a page of its own where they shared one long one. PR Dash is how the dashboard behaves: Appearance and Notifications. Status holds Sync. A line above each page says where you are.

![The Settings rail in its groups, open on Pull requests](media/2026-12-17/settings-rail.png)

### Notifications in groups

The events under Notifications in Settings are grouped by what they are about: your pull requests, things you do, and the dashboard. Each is one line, named for what happens, with an (i) where a name needs more.

![Notifications in Settings, in three groups](media/2026-12-17/notification-groups.png)

### Appearance in three cards, with Christmas in its own

Appearance in Settings is now Theme, Motion and sound, and a Christmas card with its switch in the heading and a string of lights along the top. Fairy lights picks its pattern from a menu with the colours beside it. In the desktop app, Dress it opens the sidebar scene's choices. Seasonal themes is a switch under Theme, and says when the next season starts if none is on.

![Appearance in Settings: Theme, Motion and sound, and the Christmas card](media/2026-12-17/appearance-cards.png)

### Explanations in Settings moved behind an (i)

Settings is shorter. The paragraphs under Approval checks, Bot reviewers and the pull request switches now sit behind an (i) beside each name, shown when you hover, focus or tap it. How syncing works is behind one beside Sync. Merge method lists its three choices with a line on what each does. Train config is the exception: under Releases it now spells out what the file holds, with an example.

![Pull requests in Settings, with each merge method described and an explanation open beside Allow merge without approval](media/2026-12-17/setting-explainers.png)

### Start agents in Inspect

Inspect joins Grok Build, T3 Code and Orca as a place to run agents. Pick it under Agents in Settings, for every repository or just one, and start agents from a row as before. Each runs in Inspect's cloud and opens there in a tab, while its progress and reply show in the Agents column. It needs `INSPECT_API_KEY` set on the server and the repository added in Inspect.

![Agents in Settings, with Inspect among the providers and chosen for one repository and as the one to offer when another can't start](media/2026-12-17/inspect-provider.png)

### Choose which agent is offered when yours can't start

When an agent can't start because its provider is not answering or not set up, the message offers another provider. It now does so too when Grok Build or Inspect refuses to start one, such as over a usage limit. You can also pick which is offered, with If it can't start, offer, under Agents in Settings (pictured above). If your pick isn't ready either, you are offered one that is. Nothing starts until you press the button.

### Try a failed run again with another agent

A run that started and then failed, such as one that met a usage limit in T3 Code, now has Try again with, naming the fallback you picked in Settings, or the repository's usual agent if you picked none. Open the failed run on the Agents page or from its row to find it. It starts a new agent on the same work. Orca doesn't say when a run has failed, so its runs don't have the button.

![A failed T3 Code run opened on the Agents page, with Try again with Inspect](media/2026-12-17/try-again.png)

### See what the next train will carry

Click a repository's card on the Releases page while no train is running and it lists the changes that go out with the next one, in place of saying only how many are not live. Newer changes that have not passed staging are listed below, under On staging, with how their checks are going. While a train waits or deploys, the same list is folded under it as Next train. In every train, your own changes say You.

![A repository with no train running, opened to show the next train's changes and two still on staging](media/2026-12-17/next-train.png)

![A train waiting for approval, with the next train opened below it](media/2026-12-17/next-train-folded.png)

## 16 December 2026

### Approve, hold and rerun from the Releases page

When a train waits for approval and GitHub says you may review it, Approve sits on its line at the top and in its card's panel, with Reject beside it there. If the train config names a hold workflow, Hold trains and Lift hold are in the same panel, which now gives a hold's full reason, and the card shows the change at once while GitHub makes it. A failing staging job's line has Run again when the newest commit is the one to rerun. Everything is done by GitHub as you.

![Approving a train, with its pull requests listed](media/2026-12-16/approve-train.png)

![A held repository opened, with who holds its trains, why, and Lift hold](media/2026-12-16/held-trains.png)

### Choose what you are notified about, and where

Every toast can now come as a desktop notification too, so a merge, a merge held in the queue or an agent that failed to start reaches you while you are in another app. They work with the dashboard's tab hidden or its window minimised, and are not sent while the dashboard is in front. Settings has a new Notifications group with a row for each event and a switch for each place. Everything starts on. In a browser, press Allow there first.

![The Notifications table in Settings: a row for each event, with a switch for the dashboard and one for the desktop](media/2026-12-16/notification-settings.png)

### Also

- Settings that are only on or off are now switches. Hidden comments, under Workspace, is now called Show hidden comments.

## 15 December 2026

### Changes on GitHub show within seconds

Both lists now keep up with GitHub by themselves. A finished check, a new pull request, a push, a review or a merge shows within about ten to twenty seconds, where it used to take a minute or more, and Review stays current while you are on My PRs. Switching between the two no longer starts a refresh. The dot on the Refresh button is green while this is working. If it cannot, because GitHub is not answering or its request budget is low, the open list goes back to refreshing about every minute.

The page also shows each change the moment the server has it, rather than looking every four seconds. Agents that finish and merges moving through the queue show sooner too.

### Follow release trains and your merged pull requests to production

For a team that ships with release trains in GitHub Actions, a new Releases page answers when your work will be live and whether you need to do anything. At the top, a line appears only when something wants you: a train with your work in it waiting for approval (with a link to review it in GitHub), a staging job failing on your work (one line for each failing job, naming the pull requests it holds back, with a link to the latest run), or a hold keeping yours back. Below, a card for each repository says the one thing to know with a status dot (deploying, waiting for approval, held, or up to date), what is live and when the next train is cut, with a stop for each of today's train times, coloured by the train that ran. Click a card for the train's changes, its deploy progress and recent trains. Your pull requests merged in the last week are grouped by where they are, each saying when it will ship, such as "Ships at 16:00, in 57m" or "Waiting 24m for approval". One merged into another pull request goes where that one goes. While a train deploys, its timers tick and the page reads GitHub every ten seconds; when one of yours goes live you get a toast, and a desktop notification if the window is in the background. Set the train config in Settings, under Workspace.

![The Releases page: lines for what needs you, a card for each repository with today's trains, and your pull requests with their ship times](media/2026-12-15/releases-page.png)

### Also

- When something merges, the pull requests it leaves behind show the rebase cross within about 20 seconds. Before, one that was also blocked, or had an optional check failing, could go on saying it was up to date.
- Review lists up to 200 open pull requests, where it used to stop after the 120 that changed most recently plus any that involve you. The ones that ask for your review, and the ones you have reviewed, still come first if there are more.
- A required check that was skipped counts as passed everywhere, as it does on GitHub. Merge without approval is offered again when a required check only runs for some changes, and the list of checks shows it as Skipped.
- When a required check fails and a later run of it on the same commit is skipped, the dashboard goes by the skip, because GitHub does. This replaces yesterday's note about approval checks, which had it the other way round.
- Refreshing a pull request from its row menu, or marking it ready for review, no longer leaves its Merge button missing while GitHub works out whether it can merge. The row is read again by itself and the button shows once GitHub has an answer.
- Terraform files (`.tf`, `.tfvars`) and other HCL files (`.hcl`) are now coloured in diffs.

## 14 December 2026

### Choose whether a single pull request is updated before it merges

A single pull request now follows the merge method in Settings, renamed from Stack merges to Merge method. With One at a time, the queue brings the branch up to date with the trunk if it is behind, as before. With Skip rebases or Top-down, it merges the pull request as it stands and only updates the branch when the trunk requires an up-to-date branch, which saves a CI run. Use the arrow beside Merge to pick Update first or As it stands for one merge.

![The arrow beside Merge, offering Update first and As it stands](media/2026-12-14/single-merge-methods.png)

### See the whole stack from any part of it

When a stack is split across sections, such as pull requests that close different issues, each of its rows shows the whole stack as segments at the end of the title. Segments for pull requests in this section are filled, and those listed elsewhere or hidden by a filter are outlined. Click the segments for a map of the stack: point at a pull request to light up its row, or press Go to open its section and scroll to it. The map also has the stack's actions: merge up to the top of this section, review the stack, and fix all threads in the stack. Draft segments are now faded rather than outlined, so an outline always means elsewhere.

![A stack map open over the list, listing three pull requests across two issues with Go beside each](media/2026-12-14/stack-map.png)

### Also

- In a split stack, the “… 2 pull requests below” line now opens to show those pull requests in place, dimmed and marked with their own issue. Press it again to fold them away. The line is set in the normal text font rather than code type.
- The dashboard calls Cursor by its new name, Grok Build, in Settings, the row menu, the agents list and Activity. Agents start as before, with the same `CURSOR_API_KEY`.
- Go and Python diffs keep their colours when a hunk starts partway through a raw string or docstring. Before, the closing quote read as an opening one and the rest of the hunk showed as one long string.
- GraphQL files (`.graphql`, `.graphqls`, `.gql`) are now coloured in diffs.
- Merge without approval stays on offer when an approval check failed and a later edit to the pull request added a skipped run of it. The dashboard used to read the skip as the check no longer applying, though GitHub still holds the pull request on the failure.
- The side panel in a diff no longer has its own close cross, which was easy to mistake for the one that closes the diff. Press the About, Tour or Comments button in the top bar again to hide it.
- An approval check that was skipped counts as passed, as it does on GitHub. Merge without approval no longer asks you to bypass a ruleset whose check was skipped, such as Probation for someone not on probation.

## 10 December 2026

### Choose how a stack merges

A stack can now merge three ways. One at a time works as before. Skip rebases merges each pull request as it stands once the one below it lands, and only rebases when GitHub won't merge it that way. Top-down merges the upper pull requests into the bottom one, which runs CI once and lands as one commit. Pick the default under Settings → Stack merges, or use the arrow beside a stack's Merge button to pick a different way for one merge.

![The arrow beside Merge 2 PRs, listing the three ways to merge the stack](media/2026-12-10/stack-merge-methods.png)

### Also

- Fix all threads now starts on pull requests and stacks with dozens of long threads. When they would make too long a message, the agent gets a shorter list and reads each thread from GitHub itself.
- Vercel's deployment comments no longer start with a `[vc]: #…` line. Hidden link definitions like it are left out, as on GitHub.

## 9 December 2026

### Tours for a whole stack

When a pull request in a stack has no tour, its Tour tab also offers the whole stack. That starts one agent for this pull request and one for each other pull request in the stack that has no tour, and skips any that already have one. Make a tour is now a quieter button, so Finish review stays the main one on the page.

![The Tour tab with Make a tour and the whole stack beside it](media/2026-12-09/stack-tours.png)

### Code tours on the review page

The review page has a Tour tab (T). Make a tour there and an agent reads the pull request and writes a walk through it: a short summary, the files in the order that makes sense of the change, and steps that stop on the lines that matter. Each step shows as a card under its lines, with N and P moving between them and Comment on this starting a comment on those lines. While a tour exists the file list follows its order, with files to skim at the end. The agent only reads, the tour stays after you send the agent a follow-up, and a tour written before the branch moved says so.

![The review page on a tour's first step, with the steps listed in the Tour tab](media/2026-12-09/code-tour.png)

### Review bot comments look as they do on GitHub

Comments from CodeRabbit and other review bots no longer show raw HTML such as `<picture>` or `<dl>`. Their icons, links, code, lists and collapsed sections are drawn as on GitHub, with the dark or light icon to match the theme. Comments from anyone can also use `_italic_`, `- [ ]` task boxes and `> [!NOTE]` callouts.

![A CodeRabbit finding with its severity icon and a collapsed prompt](media/2026-12-09/coderabbit-comment.png)

### See how a running agent is getting on

A running agent now shows its latest note on what it is doing, such as "Reading the diff", in the agents list, on the pull request's agent rows and in the Tour tab while a tour is being written. Agents in T3 Code also show the step they are on, such as the command they are running or the file they are reading. Cursor and Orca agents show their notes only.

![A running agent with its latest note and the command it is running](media/2026-12-09/agent-progress.png)

### Also

- A finished agent, such as one writing a code tour, shows here within a few seconds of finishing, instead of up to a minute later.
- A code tour written by an agent on another machine now shows, instead of saying the agent finished without writing one.
- An agent writing a code tour is called Code tour in the desktop sidebar, instead of Agent.
- A code tour agent in T3 Code settles its thread once it has written the tour, so the thread no longer waits for you in T3 Code. This needs PR Dash connected to T3 Code under Settings > Agents.
- Images written in markdown, such as the priority badges on Codex's review comments, now show as images instead of links.
- Graphite's stack comment shows its logo at icon size, and its closing line is plain text instead of a heading.
- The Finish review box has room between the summary, the line comments and Submit.
- The View on GitHub link on a comment is small and muted, at the right of the card, instead of standing out in full size.
- A focused comment box has a single accent border instead of a ring outside its border.
- With button sounds on, the review page's tabs, toolbar buttons, file tree, find bar, tour steps and stack strip now make a sound like the rest of the dashboard, and opening or closing a file sounds wherever its header is clicked.

## 8 December 2026

### Agents in Orca

Orca is now a third place to run agents, next to Cursor and T3 Code. Choose it under Settings > Agents, for every repository or for one, and pick which of Orca's agents starts, such as Claude or Codex. The repository has to be a project in Orca.

When your Orca is paired with a server, such as a devbox, Start agents on chooses whether agents run on this machine or on that server, again for every repository or for one. The repository has to be a project in the Orca that runs it.

![Orca in Settings > Agents, with one repository running Codex on a paired server](media/2026-12-08/orca-settings.png)

When you already have an Orca worktree on the pull request's branch, the agent starts there, beside your own work. Otherwise it gets a new worktree made from the branch and linked to the pull request. Orca shows a new worktree's card as in progress, then in review with the agent's answer once it finishes.

Once a pull request merges, the worktrees made for its agents are removed from Orca, along with their branches when Git can tell they merged. Your own worktrees are never removed, and nor is one with changes in it. Turn this off under Orca in Settings > Agents.

The Agents list follows an Orca run as it works and shows its last reply. Open in Orca shows the run's worktree in the Orca app.

![A finished Orca run with Open in Orca](media/2026-12-08/orca-agent.png)

When an Orca agent asks a question, answer it from the Agents list. The reply goes to the agent through Orca.

![An Orca agent asking a question, with a reply written under it](media/2026-12-08/orca-reply.png)

### Find on the review page

⌘F on the review page opens a find box in its header, in the browser and the desktop app. It searches the code, the file paths and the comments under the lines, including files that are folded or not yet opened, and opens the file a match is in. Enter and ⇧Enter, or ⌘G and ⇧⌘G, move between matches, Aa matches case, and Esc closes it.

![The review page with matches for "card" highlighted](media/2026-12-08/find-in-review.png)

### Open pull requests in PR Dash

Settings > Workspace > Open pull requests in has a third choice, PR Dash, and it is the default for new browsers. Clicking a pull request's title in the list opens its changes on the review page; on a stack, it opens the first one waiting for your review. ⌘-click still opens it on GitHub in a new tab, and the GitHub and Graphite buttons in the Open column are unchanged.

![Open pull requests in, with PR Dash chosen](media/2026-12-08/open-prs-in-dash.png)

### Hidden comments and clearer links in markdown

Descriptions and comments no longer show `<!-- comments -->`, such as the notes a pull request template leaves, matching GitHub. To see them, faded, choose Show under Settings > Workspace > Hidden comments. Links in descriptions, comments and agent replies are now in the theme's accent colour and underlined, so they stand out from the text around them.

![A pull request description with its link in the accent colour](media/2026-12-08/description-links.png)

### Review any pull request

The review page now opens from every pull request link, not only the list: the merge queue and its history, the Agents page, the feedback and agent drawers, and the pull requests under a stack that are not on your lists. A pull request on neither list is read from GitHub first, so any one your token can see opens, and one that has merged or closed says so beside its title.

![The review page for a merged pull request, opened from the merge queue's history](media/2026-12-08/review-merged.png)

### GitHub link on the review page

The GitHub button at the top of the review page opens the pull request on GitHub in a new tab. It goes to GitHub even when links are set to open in Graphite, and the title still follows that setting.

![The top of the review page, with the GitHub button beside the description and comments buttons](media/2026-12-08/review-github-link.png)

### Needs Engineering review

A pull request whose approval check failed, such as Engineering review, now says so in amber beside its title, on both lists and on a folded stack. A pull request still needs a person's review while its check has failed. The same mark shows at the top of the review page, and its About tab gives the check's state. Needs Engineering review in the filter bar lists only those pull requests, with a count. The chip is named after your approval check and shows once a repository has one, set in Settings > Workspace > Approval checks.

![The Review list filtered to Needs Engineering review](media/2026-12-08/needs-engineering-review.png)

### Reviewers and checks on the review page

The review page's About tab now lists the reviewers, as GitHub's sidebar does: who approved or asked for changes and when, who is still asked to review, people and teams alike, and how each AI reviewer did. Under them, Checks shows any failed or running check with a link to its run, and folds the passed ones under a count.

![The About tab with its Reviewers and Checks sections](media/2026-12-08/review-page-about.png)

### Threads open where they are

In the feedback drawer, a thread's file and line opens the review page scrolled to that thread in the diff, and Show in review on a comment opens the review page's comments with that comment showing. A thread on lines the diff no longer has, such as an outdated one, is shown in the comments instead. ⌘-click still opens them on GitHub.

![The review page scrolled to a thread, opened from the feedback drawer](media/2026-12-08/thread-in-review.png)

### Also

- The dashboard uses much less CPU. Reading the merge queue no longer slows down as merges pile up, an empty queue is checked less often, and the Christmas snow is cheaper to draw.
- An open dashboard sitting idle now uses a fraction of the CPU it did, and its server about half the memory. Switching lists and filtering are quicker, and the ring around running checks and agents now pulses as it was meant to.
- The Christmas lights, candles and fireplace scene use about half the CPU and GPU they did, in the dashboard and the desktop sidebar, and look the same. The desktop app also stops re-reading the dashboard's data when nothing has changed.

## 7 December 2026

### Markdown styled as you type

Replies, line comments, the review summary and agent prompts now style markdown as you write it: bold is bold, headings are larger, code is in the code font and links are blue. The markers stay visible but faded, so what you see is exactly what is posted. Enter continues a list, and ⌘↵ still sends.

![The Finish review panel with a summary written in markdown](media/2026-12-07/markdown-editor.png)

### Emoji by name

Type a colon and the first letters of an emoji's name, such as `:ta`, for a list of matching emoji. Arrow keys move through it, and Enter or Tab puts in the emoji. The names are GitHub's own, so `:+1:` and `:tada:` work as they do on GitHub. Comments written with names such as `:rocket:` now show the emoji.

![The emoji list under a reply, offering :tada: for :ta](media/2026-12-07/emoji-shortcodes.png)

### AI review in the Review column

The Review column has a fourth mark, a lens, that turns amber when an AI reviewer that should have looked at a pull request did not: CodeRabbit was rate limited, or Graphite AI or Codex left nothing after the latest push. A reviewer counts as expected when it reviewed the other open pull requests in the repository, or the author's own for Codex.

Hover the column for the Reviews card, now a grid with a row for each pull request in the stack: its approval checks, who approved it, and its AI reviewers, each as a short tag such as ER for Engineering review or CR for CodeRabbit. Green has passed or reviewed, amber did not run, red failed, and a plain outline is still waiting. Hover a tag for its full name and state, including a review of an older commit.

![The Reviews card for a stack, with CodeRabbit rate limited on one pull request](media/2026-12-07/review-bots.png)

Settings > Workspace > Bot reviewers chooses which AI reviewers count in each repository. It lists the ones that posted there, with how many pull requests each reported on and how often CodeRabbit was rate limited. Turn one off to stop it being flagged, or use Add a reviewer for one you have just installed. Every bot seen, at the bottom, says which bots are reviewers and which are not. Request support opens a prefilled GitHub issue for a bot the dashboard cannot read yet, and Report a problem does the same when it reads one wrong.

![Bot reviewers in Settings](media/2026-12-07/bot-reviewers-settings.png)

### Hide whitespace changes on the review page

The space bar button at the top of the review page, or W, hides changes that only touch whitespace, so re-indented code reads as unchanged. A file whose only change is whitespace says so. The choice is remembered.

The stack's tabs now run along the bottom of the review page, which leaves the top for the pull request and its controls. Finish review's buttons are now Submit and Submit & view next. ⌘↵ submits from anywhere in the panel, and ⌘⇧↵ submits and opens the next pull request in the stack.

![The review page with the stack along the bottom and the Finish review panel open](media/2026-12-07/review-page-stack-below.png)

### Bot comments in the feedback list

The feedback list and the review page's Comments tab now show comments and reviews from bots, such as CodeRabbit's walkthrough, each with a bot tag beside the name. Hover the tag to see what the bot does. Bots at the end of the filters shows every bot, review bots only, or none, and the choice is remembered. Bot comments still don't count towards Awaiting you or Comments. A long comment, from anyone, opens folded to its first lines, with Show all to read the rest.

![The feedback list with CodeRabbit's walkthrough folded and the Bots filter](media/2026-12-07/bot-comments.png)

### Also

- Merge N PRs is no longer offered on a stack when a pull request above the bottom one has an approval check that has not passed, so the merge queue no longer gets stuck waiting on it after the bottom one merges.
- A stack listed under more than one heading now opens one hover card at a time, instead of a second card behind the first.
- With Christmas snow on, the snowplough button now shows over the review page instead of behind it.

## 4 December 2026

### Review changes without leaving the dashboard

Click a row's file count, or choose Review changes (D) from its menu, to read the pull request across the whole window: the changed files as a folder tree down the side, and the diff side by side or in one column, set in JetBrains Mono and coloured by language in a palette after GitHub's, with the words that changed picked out and review threads on the lines they belong to. The arrows on a hunk's heading open the unchanged lines around it, twenty at a time. Tick Viewed to fold a file you have read; J and K move between files and V marks the one you are on. Hover a line and press + to comment on it, or drag from the + down or up to take in several lines. Send a comment at once, or add it to a review you finish with a summary and Comment, Approve or Request changes.

![A pull request read side by side, with review threads under their lines](media/2026-12-04/review-changes.png)

### Approval checks

When a repository asks for approval through a required check, such as an Engineering review check, rather than a review rule, mark that check in Settings > Workspace > Approval checks. It then counts towards the review column, not CI, so a pull request waiting for approval no longer shows CI as running or failing, and the Reviews card says whether the check is waiting or passed.

![Marking Engineering review as an approval check](media/2026-12-04/approval-checks-settings.png)

![An approval check in the Reviews card](media/2026-12-04/approval-check-review.png)

With Allow merge without approval on, Merge without approval also works for these pull requests: it merges past the approval check when you may bypass the ruleset that requires it, and every other required check still has to pass.

### Every open pull request on Review

Review now lists every open pull request someone else wrote in your repositories, not only the ones that ask for your review. Turn on Requested in the filter bar to narrow it back to the ones that request your review, by name or through a team, and the ones you have already reviewed. The Review count in the tab still counts only those.

![The Requested filter on Review](media/2026-12-04/review-requested-filter.png)

### Pull requests from forks

A pull request whose branch is on a fork has a Fork tag beside its title. It always stands on its own rather than in a stack, and agents and Rebase explain that they cannot work on a fork's branch instead of failing or picking up a branch of the same name.

![A pull request from a fork](media/2026-12-04/fork-pill.png)

### Review a stack one pull request at a time

When the pull request you are reviewing is part of a stack, a strip under the review page's header lists the stack from the bottom up, each marked reviewed, pushed to since your review, or not reviewed, with its CI, reviews, open threads and size underneath and a line along the top in the same colours as the list's stack segments. Hover one for who approved and which checks failed. Click one, or press [ and ], to move down and up, and finish a review with Submit and open the next to go straight on to the pull request stacked above. To start from the list, choose Review stack (S) from a stacked row's menu, or click a folded stack's file count: it opens at the lowest pull request still waiting on you. A tab shows how many comments you have written there and not sent, closing the page reminds you of any, and pull requests the stack sits on that are not on your lists still get a tab, which opens them on GitHub. Files marked Viewed stay viewed when a stack is restacked and only the line numbers move.

![The stack strip on the review page](media/2026-12-04/review-stack.png)

### What a pull request is for, and its comments, beside the diff

The review page has a panel on the right with two tabs, About and Comments, opened with the ⓘ and speech-bubble buttons at the top, or I and C. About has the pull request's description, who opened it, its CI, reviews and Linear issues, and a pull request you have not reviewed yet opens on it; Comments has the threads, to reply to, resolve, or click to go to their lines in the diff. Drag the edge of the panel or the file tree to resize it, and close either when you want the room; F hides and shows the tree. R opens Finish review, and pressing A, C or N straight after picks Approve, Comment or Request changes.

![A pull request's description beside its files](media/2026-12-04/review-description.png)

![Comments in a panel beside the diff](media/2026-12-04/review-comments.png)

### Christmas decorations

Through December a small present appears in the header. Click it and the page dims, the fairy lights are plugged in and light up along the top, and snow starts to fall. Snow settles on the Merge buttons and falls off when you press one. Merge buttons are gift-wrapped and lose their bow when pressed, project headings get baubles you can knock, today's merges grow Christmas trees, today's agents become candles, a countdown sits by the tabs, a sleigh flies over when a merge lands, and merges jingle with sleighbells. In the desktop app a fireplace, a tree or both sit at the foot of the sidebar. None of it changes what anything does.

Once snow has built up along the bottom of the window, a small plough button appears in the bottom-left corner. Press it and a snowplough drives across and clears the snow away.

![The snowplough clearing the bottom of the window](media/2026-12-04/christmas-snowplough.png)

![Plugging in the fairy lights](media/2026-12-04/christmas-lights-on.gif)

![The dashboard with its decorations up](media/2026-12-04/christmas.png)

Once they are up, Settings > Appearance lists them: the lights' pattern and colours, how much snow, and each trimming on its own. Sounds follow Button sounds. The decorations come down by themselves after December. Turn Seasonal themes off to take them down and stop the present appearing.

![The Christmas choices in Appearance](media/2026-12-04/christmas-settings.png)

In the desktop app, Sidebar scene in the same list chooses the fireplace, the tree or both, and dresses them: the fireplace's surround, mantel and what hangs above it, what stands on the mantel, the garland, stockings, fire and hearth, with a sleeping cat or dog and clocks that keep the time; the tree's topper, bead garland, stand, presents, lights and their colour. Hang baubles by clicking the tree in the preview there, and click one to take it down. When your tabs grow into the scene they fade out over its top, and it hides once they cover most of it.

![The fireplace and tree under the tabs](media/2026-12-04/christmas-sidebar-scene.png)

![Dressing the scene in Settings](media/2026-12-04/christmas-sidebar-scene-settings.png)

### Also

- A resolved thread in the feedback drawer stays folded until you open it.
- Merge without approval no longer refuses because of a ruleset you cannot bypass when that ruleset's approval check has already passed.

## 3 December 2026

### Agents in Activity

The Activity tab has a switch between Pull requests and Agents. Agents counts every agent you started from the dashboard: how many this week, the share that finished, the median time to finish, and how many pull requests they were started for. A chart shows each day's agents by how they ended, with your records beside a split by task, by where they ran and by repository.

![The Agents side of the Activity tab](media/2026-12-03/agent-activity.png)

### Agents started today

The header counts the agents you started today beside your merges and reviews, with an amber tick for each. Click it for the Agents side of Activity; the merged and reviewed counts open the Pull requests side.

![The header's counts for today](media/2026-12-03/agents-today.png)

### Agents follow T3 Code's inbox

A T3 Code agent you settle or snooze in T3 Code no longer shows as unread in the desktop sidebar's Agents list, and one you archive there leaves the list. The sidebar picks this up within a refresh. It reads from T3 Code only: nothing you do in PR Dash changes a thread in T3 Code.

### Also

- The merge queue no longer stops a stack when GitHub turns down an update or a merge only because it has not caught up, such as saying a branch is behind just after the one below it merged. It waits and tries again a few times, and still stops at once on a conflict or a missing permission.
- Rebase now works on a pull request while a merge is running in the same repository. Only the pull requests in the merge queue still wait for it.
- The desktop sidebar no longer names an agent “undefined” when the app is older than the dashboard it runs. An agent of a kind the app does not know is named by what was asked of it.

## 2 December 2026

### Fix all threads

One agent can now work through every unresolved review thread on a pull request. It checks each finding, fixes the ones worth fixing, pushes back on the rest, and replies on and resolves each thread. Start it from **Fix all threads** in a row's ⋯ menu, under the agent beside **Work on this…**, or from **Fix all** at the top of the feedback drawer when a pull request has more than one unresolved thread.

![Fix all threads in a row's menu](media/2026-12-02/fix-all-menu.png)

![Fix all at the top of the feedback drawer](media/2026-12-02/fix-all-drawer.png)

### Fix all threads in a stack

One agent can now work through every unresolved review thread across a stack. It reads the whole stack first, so it can reply that a finding is already handled by a pull request higher up, or push back on a change that would fight where the stack is going. It fixes each finding on the branch it belongs to, restacks the branches above, and replies on and resolves each thread. Start it from **Fix all threads in stack** in a stack row's ⋯ menu. When more than one pull request on a row has unresolved threads, **Fix all threads on a pull request…** beside it opens a list to choose one from.

![Fix all threads in stack in a stack row's menu](media/2026-12-02/fix-stack-threads-menu.png)

![Choosing a pull request to fix all its threads](media/2026-12-02/fix-threads-picker.png)

## 1 December 2026

### Also

- When an agent fails to start, the notice now has Retry, beside the choice to use another provider when one is ready.
- Rebase now works on a pull request whose parent was squash-merged: only its own commits are moved onto the base. When a rebase does hit a conflict, the notice names the branch and the commit.

## 30 November 2026

### A demo with invented pull requests

`npm run demo` serves the dashboard on a made-up company's pull requests, with stacks, Linear issues, agents, a merge queue, review threads and activity. It reads no token and asks GitHub, Linear and the agent providers nothing, so it is safe to show to anyone. `npm run capture` takes a screenshot or a short recording of it.

### Release notes

This page. A change you would see or do differently gets a note here on the day it lands.

### Also

- "Merge without approval" is offered for a pull request that has an approval but still needs one from a team its changed paths require.

## 27 November 2026

### Agents page

A robot button in the top bar opens a page that lists every agent session on both lists: the ones waiting for your answer first, then the ones at work, then the failed and the finished. A line opens to its pull request, prompt, reply and links. The button counts the agents at work and shows a yellow mark when one is waiting for you.

![The Agents page, with one agent waiting, one running and one finished](media/2026-11-27/agents-page.png)

### Colour themes

Settings → Appearance has five themes: Ember, Graphite, Ink, Moss and a light one, Paper. The choice is kept in the browser, and the desktop window follows it.

![The theme choices in Settings, with Paper chosen](media/2026-11-27/themes.png)

### Merges and agent tasks fly to where they are going

Pressing Merge folds the button into a small parcel that flies to the merge queue button once the queue has taken the merge. Starting an agent sends the same parcel to the agents button. If the queue refuses the merge, the parcel fades where it is.

![A merge folding into a parcel and flying to the queue button](media/2026-11-27/merge-send-off.gif)

### One choice for everything that moves

Settings → Appearance has an Animations choice of System, On and Off. System follows the computer's reduce motion setting. Off stops the flights, confetti, sliding rows, folding sections and spinners.

### Settings in four tabs

Settings is now Workspace, Agents, Appearance and Sync, one on screen at a time. The Sync card is one grid that stays the same height whether a sync is running or not. A yellow dot on Settings now means something needs fixing: an agent provider that is not ready, or list refreshes that are paused.

![The Sync tab of Settings](media/2026-11-27/settings-sync.png)

### T3 Code threads on another machine

A repository can run its T3 Code agents on a machine T3 Code is linked to, such as a dev box. Settings → Agents chooses where threads start, for every repository or for each one, once PR Dash is connected to T3 Code. Pair, beside an environment, takes an SSH login and pairs the browser with the T3 Code there, so a thread on that machine opens in a tab.

![The Agents tab of Settings, with one repository running on another machine](media/2026-11-27/agents-settings.png)

### Group by issue, section by section

Each Linear project, and the band of issues with no project, has its own Group by issue switch on its heading. A section now folds from its name or arrow only, so a stray click on the heading no longer closes it.

### Also

- A pull request that is behind its base, as well as missing its approval, is offered merge without approval.
- A stack is refused by the queue when a branch is not built on the head of the one below it.
- An agent appears in the list from the moment it is started.
- A conflict agent is asked to restack the pull requests above the one it resolves.
- Merge when ready is gone. Merge goes through the queue, which waits for checks.

## 26 November 2026

### Merge without the required approval

With the option turned on in Settings, a pull request's menu offers "Merge #N without approval" when the approval is the only thing missing. It takes a second press, goes through the queue, and is never offered for a stack. The queue refuses if you are not allowed to bypass the review rule.

### Copy a review chase for Slack

A pull request's menu has "Copy review chase", and a stack's has one for the whole stack. It copies a message that lists each pull request with its number, size and what it is waiting for, with links that survive a paste into Slack.

### One layout for every popup

Every popup has a head with its title and a close button, then its body, then its actions, and they all close the same way.

### Also

- The merge queue rebases only the next pull request in a stack after each merge, so a stack of five no longer starts CI fifteen times.
- An agent sent to a review thread checks the finding before fixing it.
- Agent tabs stay out of the desktop tab strip and live in the Agents menu.

## 25 November 2026

### Activity page

A third tab looks back at what you have merged and reviewed: this week against the same point last week, the median time from ready for review to merged and to your first review, a chart of each day or week, your records, and a split by repository. A notice with confetti says when a day or week beats your best.

![The Activity page in the Paper theme](media/2026-11-25/activity.png)

### Sounds

Buttons click when pressed, a notice chimes when it appears, and a landed merge plays a chord and throws confetti. Button sounds in Settings turns them off.

## 24 November 2026

### Resolve a conversation comment

GitHub cannot resolve a conversation comment or a review summary, so one you had not answered stayed highlighted. Resolve on that comment in the feedback drawer now settles it on the dashboard only.

![The feedback drawer, open on two threads that are waiting for an answer](media/2026-11-24/feedback.png)

## 20 November 2026

### Agents in T3 Code

Agents can start in T3 Code on this machine as well as in Cursor. Settings picks the default provider and lets a repository use the other one. Once the browser is paired with T3 Code, a thread opens in a tab.

### A record of what merged

The dashboard keeps the pull requests that merged or closed, and the header counts what you merged and reviewed today.

### The dashboard moves

A merge that lands turns its row green before it goes, and the rows under it slide up. Sections fold open and shut.

### An icon that says whether to look

The browser tab's icon and the desktop app's Dock icon take the list's most urgent colour: red for a failed required check or a held merge, amber with a count when something is waiting for you.

### Desktop app

- The sidebar can be resized, and has links to the merge queue and Settings with the queue's status beside its link.
- Tabs in the sidebar follow the dashboard's order, with a rail drawn through a stack.
- Linear pages stay in a tab instead of opening Linear's own app, grouped by project.
- The tab strip has Copy link, and tabs have a right-click menu.

### Also

- The Agents column shows a count, which opens a list of sessions and a sidebar with the detail.
- A pull request can be open on GitHub and in Graphite at once.

## 19 November 2026

### Desktop app for Mac

PR Dash runs as a Mac app. The dashboard is the first tab, and a link it opens becomes another tab in the same window. An optional sidebar lists open tabs grouped as the dashboard groups pull requests, with each one's check status. The app updates itself from each push to `main`.

### One way to merge

Every Merge goes through the merge queue. The queue runs one line per repository, so a merge waiting in one does not hold up another, and a failed merge is held aside with a Retry while the ones behind it carry on. The queue page is laid out as now, next and earlier.

### A quieter table

Passed checks read as plain text, conflict and behind share one Branch column, drafts are dimmed, and a collapsed stack shows a segment for each pull request. The age colours with the time since a pull request became ready for review.

### Filter bar

Filters are labelled chips with counts, and the address keeps them, so a filtered list can be bookmarked. Initiatives are managed in Settings.

### One feedback drawer

Any feedback count opens the same drawer, with a filter for each count and All at the top. A stack row loads every pull request in it.

### Also

- The header is list tabs on the left and icon tools on the right, and the table heading stays in place while scrolling.
- A stack with branches shows as one stack with a lane for each branch.
- The server refuses requests from pages on another site.

## 5–17 November 2026

- Copy a pull request's id from the number column or its menu.
- A collapsed stack shows as approved, and as ready to merge, only when every pull request in it is.
- The open list stays fresh without rereading every check list.
- A cancelled duplicate workflow run that blocks a queued merge is rerun.

## 22–30 October 2026

### Choose which repositories to sync

Settings lists the repositories a refresh reads, picked by owner. Nothing is read until some are chosen. It also shows GitHub's GraphQL budget.

### Fix a review thread with an agent

A review thread can start an agent that fixes what was raised, replies on the thread, and resolves it when the fix is complete.

### Also

- Open links go to GitHub or Graphite, chosen in Settings.
- Filters are remembered for each list, and the Review list can include or leave out pull requests you approved.
- A draft has a Mark as ready button.
- A pull request can be linked to a Linear issue from its menu.
- A full sync or a ruleset sync waits its turn behind the one running.

## 20–21 October 2026

### The dashboard

A local page for the pull requests you wrote, with stacks collapsed to one row and CI, review and review threads on the row. Pull requests are grouped by Linear project, initiative and issue, and an issue's status and assignee can be changed from its row.

### Review list

A second tab lists other people's pull requests that want your review.

### Merge queue

A ready pull request merges from its row, and a stack merges one pull request at a time through a local queue that waits for checks.

### Agents for conflicts, CI and prompts

A Cursor agent can be started from a pull request to resolve a merge conflict, fix a CI failure or follow a prompt. Every agent on a pull request is tracked in an Agents column.

### Feedback in the dashboard

Review threads open in the app, where they can be read, answered and resolved.

### Also

- An Up-to-date column rebases a pull request and restacks the ones above it.
- Alerts are toasts that stack and dismiss.
- The CI check list opens on click, with rerun actions above it.
