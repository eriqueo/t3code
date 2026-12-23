# Tracker

The Tracker shows the HWC tracker hub's tasks and projects inside T3 Code. The hub owns the
records; T3 Code reads them through its own server and stores no copy.

## Set the hub

The server reads the hub address from `T3CODE_TRACKER_HUB_URL`, then `TRACKER_URL`, and
otherwise uses `http://hwc-work:8765`. Each environment's server calls the hub itself, so a
remote browser needs no route to it.

## Browse work

Open **Tracker** from the sidebar footer or the command palette. Decisions that wait on you
come first, then live work by domain. Open a work item for its progress, roadmap and runs.
Decisions are answered on the hub; the links there open it.

## See a conversation's work

Open the project name above a linked chat to see the problem, expected outcome and current update.
Use the tagline for the problem people experience and the goal for the result they should see.
The panel shows the three most recent changes recorded in briefs under `fixed`. Give each
a short `title` describing the improvement. In `detail`, explain the previous failure, the
new behavior and any relevant engineering principle or ticket. Ticket watches show the
ticket title and assigned owner when available. Agent instructions stay under Technical details.
The right panel shows what needs your decision, progress and the roadmap. When the
project has a plan, its link appears above the roadmap. Open **Files** for supporting
documents or **Details** for the project ID, folder and conversation controls.

In a conversation, the tracker toggle in the title bar opens the linked work beside the chat.
An unlinked conversation lists active work instead. Pick one, then press **Link This
Conversation**. The linked conversation owns the work, and there is one. Your Link moves
ownership here from the earlier conversation, which then stops receiving your decisions; the
panel names what it replaces. If the hub still refuses, the panel names the conversation that
owns the work.

The **Ask the Agent** buttons send only from the conversation that owns the work. On work with
no conversation (never linked, or released when its conversation was settled) or work another
conversation owns, a press sends nothing and says so: link this conversation first, or open
the owner.

The sidebar shows the project title, including for projects without a conversation. Hover
over the row for its ID. The sidebar replaces a conversation's project ID with its title for display.
Sidebar search finds both the title and ID. Automation retains the stored name. DataX support cases keep the customer and
issue in the conversation name.

## Start an agent

**Launch Agent** on a work item takes an optional note and a model (your most recent composer
pick by default), then asks the hub to start the agent in the work's own workspace. The new
conversation becomes the one that receives your decisions, and opens once it exists.

## Work in Tracker v2

When the server can reach a Tracker v2 hub, **Work** appears in the sidebar footer and the command
palette. Each server reads the hub address from `TRACKER_V2_URL` and otherwise uses
`http://127.0.0.1:8766`, so a machine without its own hub needs the address set. If the hub asks
for a caller key, set `TRACKER_V2_CALLER_KEY` or `TRACKER_V2_CALLER_KEY_FILE`.

Every domain has one list of work. Press a tag above the list to filter it, or the tag on a row to
change it. Finished work stays hidden until you press **Show Done**.

**Inbox** gathers permission requests and open questions from every domain. The recommended choice
is in bold italics. A note you type is sent with the choice you press.

A work item has one plan, shared with your agents. If an agent saves the plan while you are editing
it, T3 Code asks before replacing that version.

A conversation linked to a v2 work item shows that item in its Tracker panel. Any other
conversation keeps the panel described above.
