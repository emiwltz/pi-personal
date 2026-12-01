# The extensions that ship with Pi-Personal

Each folder here is one extension that comes with Pi-Personal. None is on until its owner turns it on: `pp ext`
lists them with the others pi loads, `pp ext on <agent> <name>` turns one on (and what it needs, first), `pp ext off`
turns it off again, and `pp ext <agent> <name>` says how one is. From a channel: `/ext` in Telegram, or `pp remote
<agent> -- ext [on|off <name>]` and `ext <name> [words...]`. `pp setup`
ends by offering the suggested ones, and `pp`'s Extensions screen lists them all, to turn on or off.

## Write an extension

A folder `kit/<name>/`. `<name>` is its name everywhere (the list, `pp ext on <name>`, its channel): 1 to 9
characters, a-z, 0-9 and `-`, starting with a letter, not the name of a folder of `channels/` nor one of `pp ext`'s
own words (list, on, off, add, rm, update, search, check). Choose a name pi
users rarely give their own extensions or skills: when one shares it, `pp ext on|off` means the shipped one.

**`package.json`**, its identity card: `"private": true`, `"type": "module"`, no `dependencies` (import `node:`
modules and what pi supplies), and a `description`: one plain line for the person, what it gives them ("Talk to your
agent from Discord"). Under `"pi-personal"`, all optional: `needs` (the names of shipped extensions it needs, turned
on first), `channel: true` (its program runs as a channel), `suggested: true` (offered first by `pp setup`). It needs
a `"pi"` key, `channel: true`, or both: a folder with neither is not listed.

**What it brings to pi** (tools, hooks, skills): a `"pi"` key, as in any pi package (pi's own `docs/packages.md`).
On is pi's own `install -l kit/<name>` for that agent; off is `remove -l`. It keeps its files in
`$PI_PERSONAL_STATE/<name>` (what belongs to the person, as `memory`'s notes do, lives in the agent's folder instead).

**Its program**, when it has one: `kit/<name>/<name>.ts`, run by Node, in the environment of a channel
([write-a-channel.md](../docs/write-a-channel.md#running-under-pi-personal)) when `channel` is set; otherwise the same
with `PI_PERSONAL_STATE` set to the in-agent extensions' folder, in the agent's folder. It answers:
- `check`: lines `ok <text>`, `note <text>`, `FAIL <text>`, within 20 s; it never asks, changes nothing outside its
  own state folder, and **never prints a secret's value**, only whether it is there (its lines reach the phone and the model, and `pp doctor` for a channel that is on). A `FAIL` says the one thing to do, from the phone first: `FAIL no token: send it with
  /secret discord-token <token>`. `pp ext on` runs it before anything changes; on success, its `note` lines are said. `pp ext on` of one already
  on changes nothing and runs no check: off then on runs it again (a new pairing code, say).
- `setup` (at a terminal only, when `check` failed): asks for what is missing; exits 0 when done, 3 when skipped.
- anything else: its own commands, while it is on: `pp ext <agent> <name> <words...>` at the machine, `/ext <name>
  <words...>` from its owner's phone (`/ext <name>` alone shows its line and its check's lines; off, it says how to
  turn it on, and nothing of it runs). From a phone it gets no input and 20 s, then it is stopped, and while it runs
  every message to the agent waits: answer at once in plain lines on standard output, refusals and unknown words
  included, under 1,900 characters (Discord shows no more; standard error never reaches a phone, and a crash is told in
  one fixed line). Long work goes on
  detached (`spawn(..., { detached: true, stdio: "ignore" })`, then `unref()`), saying how to follow it. What it
  prints reaches the phone: never a secret's value, never a path of the private area. A request may run twice, even
  at the same time: make it harmless to repeat; a long job takes a lock in its state folder and says it is already
  running. Never a secret in words (they stay in the chat): a key is given with `/secret`. From a phone the core sets
  `PI_PERSONAL_REMOTE_ID`: a word meant only for the program's own use refuses when it is. `setup` is refused from a
  phone. Blank words are dropped; at the machine, words that start with a dash go after `--`. A channel's words while
  it is off: `pp channel <agent> <name> <words...>`.

A channel is on when `pi-personal.json` has `"channels": { "<name>": { "enabled": true } }` (its other keys are its
own and stay; no `command`); off sets `enabled` to `false`, and its state and settings stay.

**Tests**: `kit/<name>/test/*.test.ts`, run by `npm test`; they may use `test/helpers.ts`. The smallest extension, for
reading and for the core's tests, is `test/kit/example/` in the source repository (never installed).
