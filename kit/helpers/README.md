# helpers

Your agent opens working sessions for long work, and stays free to talk.

Without it, while your agent writes a program or goes through a hundred files, it hears nothing else until it is done.
With it, the agent opens a session for that work (pi, Claude Code or Codex, as if you had opened it yourself), answers
you at once ("I opened a session for the club page, I'll tell you when it has done its first round"), and goes on
talking with you. Each time the session finishes a round of work, your agent tells you where it is, in its own words,
and asks whether it should go on.

Turn it on from your phone with `/ext on helpers` (or `pp ext on helpers` at the machine), then try: "open a session
to build a small web page for my club".

## What you can ask

- Long work: the agent decides to open a session for it, or you ask it to. "In my club's project folder" makes it
  work there; otherwise it works in a disposable folder.
- "Tell it to keep the old logo": your words go to the session.
- "How are my sessions doing?": each one, what it is doing and since when, and the closed ones that can be reopened.
- "Close the club page session": it closes. "Reopen it" later picks up its last conversation.
- `/stop`: stops what the agent is doing, and the current round of every session, and says how many. The sessions stay
  open.

When a session asks for a permission (Claude Code wants to run a command, or to trust a new folder), you get the exact
question with two buttons, **Yes, once** and **No**. Only you can answer. Without an answer in 5 minutes, the session
keeps waiting and your agent tells you.

With the Herdr app, each session is a terminal named `<agent>-<session>`: you can watch it, and take over by typing.

## Where sessions work

- **A disposable folder**, `scratch/<name>/` in your agent's folder. A folder there in which nothing changed for 48
  hours, and whose session is not open, is deleted. Nothing outside `scratch/` is ever deleted.
- **A folder you already have**, a project: the agent names it, and nothing there is ever deleted.

A session is a normal pi (with your agent's model and sign-ins), Claude Code or Codex (with their own accounts and
settings, when they are installed). It is told to do the work itself, never to write in your agent's `memory/` folder, and not to open sessions of its
own.
A session opens only when the machine has at least 1.5 GB of memory free; otherwise the agent tells you to close one,
or to wait.

## With memory

When your agent has a home, a `memory/` folder (the `memory` extension makes it), each session also gets a note in `memory/sessions/<name>.md` (what it is, where it
works, a dated line for each round, permission and closing), and the list of sessions is kept up to date in your
`HOME.md`, between the two marks `memory` put there. Without `memory`, nothing of this is written, and nothing is
missing.

## The rules

- Only you, the owner, can open, see, talk to or close sessions. A guest's request, or a program's message, is refused.
- What looks like a secret (a key, a token) is written as `[secret]` in those notes.
- Each event is told once: a round that ends, a session that ends by itself (with the last lines of its screen), a
  question nobody answered. A session you closed says nothing more.
- Sessions go on through your agent's restarts; the agent finds them again when it starts.

## Off, and safe mode

Before turning it off, ask your agent to close its sessions: it is told to do so when you ask it to turn helpers off.
`/ext off helpers` removes its tools and their rules from your agent. A session still open keeps running (you can see
and close it in the Herdr app), but nobody tells you about it any more, and `/stop` no longer reaches it; its folder
stays. Turned on again, helpers finds it and follows it as before. In safe mode the extension is not loaded: the same,
until it loads again.

## What it never does

It never gives a session your agent's port or secrets, never answers a permission question for you, never deletes
anything outside `scratch/`, and never opens a session for anyone but you.
