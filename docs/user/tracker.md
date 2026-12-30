# Tracker

The Tracker shows the HWC tracker hub's tasks and projects inside T3 Code. The hub owns the
records; T3 Code reads them through its own server and stores no copy.

## Set the hub

Work, plans and questions come from the hub at `TRACKER_V2_URL`, which defaults to
`http://127.0.0.1:8766`, so a machine without its own hub needs the address set. If the hub asks
for a caller key, set `TRACKER_V2_CALLER_KEY` or `TRACKER_V2_CALLER_KEY_FILE`.

Permission requests, conversation links and agent launches come from the hub at
`T3CODE_TRACKER_HUB_URL`, then `TRACKER_URL`, and otherwise `http://hwc-work:8765`. While the
first hub is out of reach, Tracker shows this hub's work in a simpler page.

Each environment's server calls the hubs itself, so a remote browser needs no route to them.

## Browse work

Open **Tracker** from the sidebar footer or the command palette. Every domain has one list of
work. Press a tag above the list to filter it, or the tag on a row to change it. Finished work
stays hidden until you press **Show Done**.

Press **New Work** to add an item. Hide the domain list with the button above it when you want the
room.

**Inbox** gathers permission requests and open questions from every domain. The recommended choice
is in bold italics. A note you type is sent with the choice you press. **Open Tracker Inbox** in
the command palette goes straight there.

## Read a work item

An open item answers four questions, from the top down:

- **Needs you** holds the permission requests and questions waiting on you, or the line in which the
  item says it waits on you. An orchestrator's item also lists questions on other work in its domain. When nothing waits, one line says so, and why if the item looks stuck.
- **Now** says what is true at the moment and when that was written. Press **More** for the whole
  summary.
- **What changed** lists results and decisions by day, newest first. **New** marks what arrived since
  you last had the item open, on any device; your own decisions are never marked. The first time you
  open an item, nothing is marked. Press a result for its detail, or **Show earlier** for older ones.
- **Next** says what happens next, and whether you or the agent does it.

**Plan** and **Full log** are folded below. The log holds every entry, including the routine ones
that **What changed** leaves out.

A work item has one plan, shared with your agents. If an agent saves the plan while you are editing
it, T3 Code asks before replacing that version. An unsaved plan stays unfolded until you save or
cancel it.

The **More actions** button beside the title changes the status or tag, starts a plan, unlinks the
conversation and archives the work. **Archive Work** marks the item Done, and changing its status
brings it back.

A machine whose T3 Code is too old for this view says so in place of the item. Update T3 Code there.

## See a conversation's work

When a work item is linked to the conversation, the Tracker panel shows that item. Otherwise, search
there for work to link, or create some that starts out linked. **Unlink Conversation** under **More
actions** undoes it.

Your answer to a question goes to the linked conversation right away and starts its agent if it is
idle. Archived conversations are not woken. A hub that takes answers elsewhere, such as from a phone,
can pass them on by posting to `/api/tracker/wake` on the T3 Code server of the same machine.

The work's status also moves the conversation in the sidebar:

| Work becomes         | The linked conversation                                                                  |
| -------------------- | ---------------------------------------------------------------------------------------- |
| **Done**, **Parked** | Settles after its current turn ends.                                                     |
| **Waiting**          | Snoozes with no end time. Its pull request watches keep running, and an answer wakes it. |
| Anything else        | Comes back if it was settled or snoozed.                                                 |

It stays where it is while other open work is linked to it, when it belongs to a standing
orchestrator, or when you pinned it or set **Auto-settle behavior** to **Never**. If you write in it,
un-settle it or wake it after the status changed, that wins. Linking open work to a
conversation that is settled, or snoozed for waiting work, brings it back.

Inactivity and merged pull requests do not settle a conversation that open work is linked to. While
the hub is out of reach, they settle none.

## While the hub is out of reach

Conversations then get the older panel, described here.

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
