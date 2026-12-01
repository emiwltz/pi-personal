# The extensions that ship with Pi-Personal

Each folder here is one extension that comes with Pi-Personal. None is on until its owner turns it on: `pp ext`
lists them with the others pi loads, `pp ext on <agent> <name>` turns one on (and what it needs, first), `pp ext off`
turns it off again. From a channel: `/ext` in Telegram, or `pp remote <agent> -- ext [on|off <name>]`. `pp setup`
ends by offering the suggested ones, and `pp`'s Extensions screen lists them all, to turn on or off.

## Write an extension

A folder `kit/<name>/`. `<name>` is its name everywhere (the list, `pp ext on <name>`, its channel): 1 to 9
characters, a-z, 0-9 and `-`, starting with a letter, not the name of a folder of `channels/`. Choose a name pi
users rarely give their own extensions or skills: when one shares it, `pp ext on|off` means the shipped one.

**`package.json`**, its identity card: `"private": true`, `"type": "module"`, no `dependencies` (import `node:`
modules and what pi supplies), and a `description`: one plain line for the person, what it gives them ("Talk to your
agent from Discord"). Under `"pi-personal"`, all optional: `needs` (the names of shipped extensions it needs, turned
on first), `channel: true` (its program runs as a channel), `suggested: true` (offered first by `pp setup`). It needs
a `"pi"` key, `channel: true`, or both: a folder with neither is not listed.

**What it brings to pi** (tools, hooks, skills): a `"pi"` key, as in any pi package (pi's own `docs/packages.md`).
On is pi's own `install -l kit/<name>` for that agent; off is `remove -l`. It keeps its files in
`$PI_PERSONAL_STATE/<name>`.

**Its program**, when it has one: `kit/<name>/<name>.ts`, run by Node, in the environment of a channel
([write-a-channel.md](../docs/write-a-channel.md#running-under-pi-personal)) when `channel` is set; otherwise the same
with `PI_PERSONAL_STATE` set to the in-agent extensions' folder, in the agent's folder. It answers:
- `check`: lines `ok <text>`, `note <text>`, `FAIL <text>`, within 20 s; it never asks, changes nothing outside its
  own state folder, and **never prints a secret's value**, only whether it is there (its lines reach the phone and the model, and `pp doctor` for a channel that is on). A `FAIL` says the one thing to do, from the phone first: `FAIL no token: send it with
  /secret discord-token <token>`. `pp ext on` runs it before anything changes; on success, its `note` lines are said. `pp ext on` of one already
  on changes nothing and runs no check: off then on runs it again (a new pairing code, say).
- `setup` (at a terminal only, when `check` failed): asks for what is missing; exits 0 when done, 3 when skipped.
- anything else: its own words, `pp channel <agent> <name> <words...>` for a channel.

A channel is on when `pi-personal.json` has `"channels": { "<name>": { "enabled": true } }` (its other keys are its
own and stay; no `command`); off sets `enabled` to `false`, and its state and settings stay.

**Tests**: `kit/<name>/test/*.test.ts`, run by `npm test`; they may use `test/helpers.ts`. The smallest extension, for
reading and for the core's tests, is `test/kit/example/` in the source repository (never installed).
