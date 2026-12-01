# Memory

Your agent remembers you across conversations, in plain notes you can open, read and correct, in your Obsidian vault
if you like (on your phone too). It ships with Pi-Personal, turned off, and is offered first by `pp setup`. Turn it on
with `/ext on memory` from your phone, or `pp ext on memory` at the machine.

Try it: tell your agent something about you, send `/new` (a fresh conversation), then ask "what do you know about me?".
"Forget that" removes it, and the agent says what it removed.

## Its home

The agent keeps everything in one folder, its home: `memory/`, in its own folder.

```
memory/
  SOUL.md      who the agent is, the house rules, and what it never reads
  MEMORY.md    the summary: one line per note
  HOME.md      your dashboard: what waits for you, what is moving
  notes/       one note per thing remembered
  sessions/    one note per piece of work that spans several conversations
  shared/      what you, the agent and its helpers exchange
```

A note is a small Markdown file with a few properties at the top (`type`: fact, decision, lesson, rule or reference;
`created`, `updated`, `source`), one idea, a title you would search for, and `[[links]]` to related notes. The agent
searches before it writes, and updates a note rather than adding one. A session note has `type: session`, a `status`
(open, paused, done), `where` it happens, and a dated history. `HOME.md` stays short (40 lines at most); a block in it
between `<!-- helpers:start -->` and `<!-- helpers:end -->` belongs to the `helpers` extension, and memory never
writes there. Who you are (what to call you, how you like answers) stays where it always was, in "About my person" at
the end of `AGENTS.md`.

At the start of each conversation, and again after pi summarises a long one, the agent is given the house rules,
`SOUL.md` and `MEMORY.md`, and reads a note when it needs it. You can change any file yourself: the agent sees your
change from its next conversation (`/new`), or at once if you tell it. `MEMORY.md` is given up to 200 lines (or 20,000
characters); past 150 lines the agent is asked to tidy it. The file itself is never cut.

## In your Obsidian vault

`/ext memory vault <your vault's folder>` (the folder you open in Obsidian, on this machine, for example
`/ext memory vault ~/Documents/My Vault`) moves the home into the vault, in a folder named after your agent, and leaves
`memory/` in the agent's folder as a link to it. It checks first that the folder is a vault (it holds `.obsidian`),
and never writes over a folder of that name. The notes then appear in Obsidian, and on your other devices through
the sync you already use. `/ext memory` says where the home is and how many notes it holds, or what is wrong (the vault's folder missing, or no longer a vault). A vault that holds the agent's own folder is refused. `/ext memory vault off`
moves it back into the agent's folder.

With a vault, the agent may read all of it when you ask ("look in my notes for what I wrote about…"), and writes only
in its home. List in `SOUL.md`'s property `never-read` what it must never read: a note or a folder, relative to the
vault, one per line (`Private/diary` covers `Private/diary.md`, as Obsidian shows it).

The vault must be on this machine. If it lives only on your phone or in iCloud, set up once, at this machine, a sync
that brings it here (Obsidian with Obsidian Sync, or a folder sync such as Syncthing). Two things stay out of the
vault, in the agent's folder: `AGENTS.md` (so a vault that is away never stops the agent from starting) and
`scratch/`, its throwaway files (nothing heavy or disposable is synced to your phone). If the vault's folder goes
missing (a drive unplugged), `/ext memory` says so, and the agent tells you and writes nothing to its home until it is
back.

## The guard

Before each tool the agent uses, memory checks five things, and refuses:

1. a change to the home, or to `AGENTS.md`, in a conversation that is not yours (a guest, a program, a note from
   Herdr Core);
2. a write in your vault outside the home, whoever asks;
3. a note that looks like a password, a key or a token (these files may be synced to other devices);
4. reading what `never-read` lists, whoever asks;
5. reading your vault outside the home, in a conversation that is not yours. Guests' conversations can still read the home:
   `SOUL.md` and `MEMORY.md` are in every conversation's prompt, a guest's too. The agent is told never to say or
   quote them to anyone but you, and to answer a guest's question about you with "ask them": an instruction, not a
   wall.

For pi's `write`, `edit`, `read`, `grep`, `find` and `ls`, the guard looks at where a path really lands (links
followed). For a command, it reads the paths the command names (quotes, `\ `, `~` and `$HOME` understood), and takes
as written only a redirection's target (`> file`) and the files of a command that changes files (`rm`, `mv`, `cp`'s
last, `sed -i`...): so your own searches of the vault pass. It is a guard against a slip, not a wall. A command that
does not name its paths plainly (a wildcard, a variable, a `cd` first, or a program that writes on its own) gets
through, and so does a search of the whole vault, which may pass through what `never-read` lists.

## Turned off

`/ext off memory`: the agent no longer receives the rules or the notes, and nothing is guarded. Every file stays where
it is (in the agent's folder or in your vault), and "About my person" stays in `AGENTS.md`, so the agent still knows
who you are. Turn it on again and it picks up where it left off. In safe mode (an extension failed to load), memory is
off in the same way until the extension that failed is fixed or turned off.

If you already have an extension or a skill of your own called "memory", `memory` in `pp ext` and `/ext` now means
this one; yours is still listed, and still turned on or off from `pp`'s Extensions screen (or `pp ext off <agent> <its
path>`, or pi's own `pi config`).

## For maintainers

`extension.ts` is the whole pi part: it makes a missing home at each start (never over a file that is there); one
prompt section (`sections.memory`), built at a conversation's first run and after a compaction and kept unchanged in
between, so the provider's cache of the conversation holds; and the guard, on `tool_call`, asking the core whose run
it is (`pi-personal.who`). It adds no tool and keeps no state: the link `memory/` is the only record of the vault.
`memory.ts` answers `check`, `vault <folder>` and `vault off`. The secret patterns follow `@rackrot/pi-memory` 1.3.0.
