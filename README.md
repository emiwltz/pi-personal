<p align="center">
  <img src="docs/images/logo.svg" alt="Pi-Personal" width="112">
</p>

<h1 align="center">Pi-Personal</h1>

<p align="center">
  <strong>Your own agent, always there.</strong><br>
  A powerful agent, in a capable environment, that you can reach from anywhere.
</p>

<p align="center">
  <a href="#install">install</a> · <a href="#how-it-works">how it works</a> · <a href="docs/guide.md">guide</a> · <a href="#learn-more">docs</a> · <a href="CONTRIBUTING.md">contributing</a>
</p>

<p align="center">
  <img src="docs/images/demo.gif" alt="One line installs Pi-Personal; the guide opens on the Pp mark, connects a model, creates the agent, which says hello; then pp shows it, alive." width="820">
</p>

Pi-Personal gives you an agent of your own: a [pi](https://github.com/earendil-works/pi) session that lives on your machine, in [Herdr Core](https://herdr.dev), and answers wherever you write to it.

- **One line to install.** A guide in five steps does the rest: Herdr Core (yours, if you have one), a model with pi's own sign-in, your agent, Telegram. About four minutes. [guide →](docs/guide.md)
- **Always there.** It runs in the background, comes back by itself after a crash or a restart of the machine (the guide sets this up), and picks up the work that was cut off.
- **Watch it, take over.** `pp` shows how it is doing, with a menu of everything: its status, its model, its extensions, its log, settings, checks, updates. Enter opens its screen, which is all of pi; `ctrl+\` comes back, and it keeps working.
- **pi's extensions, from a menu.** Add a pi package from pi's gallery, turn an extension off or on, update or remove it: from `pp`, or with `pp ext`. It is pi's own mechanism, nothing on top.
- **Abilities you turn on from your phone.** `/ext on helpers`: your agent opens real work sessions (pi, Claude Code, Codex) that stay, tells you where each one is, and asks you before they do something risky; it stays free to talk. `/ext on memory`: it has a home of its own, in your Obsidian vault if you like, and remembers you across conversations, in notes you can read and correct. `/ext on voice`: it answers voice notes. Each works alone. [the extensions that ship →](kit/README.md)
- **Reach it from anywhere.** Telegram is built in, in private and in groups; Discord ships with it, to turn on from your phone. Any other service is a small program, in any language. [write a channel →](docs/write-a-channel.md)
- **Pilot it from the chat.** From Telegram, its owner stops a run, starts a fresh conversation, changes the model, gives it a key or answers its question; it sends files back. The terminal is never required. [Telegram →](channels/telegram/README.md)
- **It sets itself up.** Ask it to change its model, its instructions or who may write to it: it knows how, and takes such requests from its owner only. [its manual →](docs/for-agents.md)
- **Yours.** Everything is a plain file you can read. Secrets stay in a folder only you can open. No account, no telemetry.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/emiwltz/pi-personal/main/install.sh | sh
```

Linux or macOS. The installer brings Node.js if it is missing, changes nothing else without asking, and ends in the guide. Then, every day:

```sh
pp            # how your agent is doing, and a menu of everything: Enter opens it, ctrl+\ comes back
```

| | |
|---|---|
| `pp setup` | set things up, or change them: a channel, the model |
| `pp status` | what it and its channels are doing, and why |
| `pp doctor` | check everything, by topic, with what to do |
| `pp ext` | its extensions, on or off: those that ship with Pi-Personal, and pi's; `pp ext on <name>` turns one on |
| `pp update` | the newest Pi-Personal, with the pi it was tested with |
| `pp help` | the rest (`pp help --all` lists every command) |

> [!IMPORTANT]
> Your agent is pi, the coding agent: it can do anything your user account can do on this machine. There is no sandbox. Read [security](docs/security.md) before you let anyone else write to it.

## How it works

<p align="center">
  <img src="docs/images/how-it-works.svg" alt="Telegram, your terminal or a script write a message as a file into the port; your agent, pi in Herdr Core, takes one at a time and writes each reply as a line the channels read." width="880">
</p>

The core is three parts, and does nothing else:

- **pi** is the agent, with its tools, extensions, skills and MCP servers.
- **Herdr Core** is where it lives: a terminal that keeps running in the background, where the agent can open other sessions.
- **The port** is how anything reaches it: a folder of plain files. A message is a file; every reply is a line.

A message is never lost and never handled twice, a reply never goes to someone it was not meant for, and every message ends with a reply or an error, even when pi crashes in the middle of its work. What a messaging service does its own way belongs to its channel; what an agent could do belongs to pi's extensions. The core carries only what they all need from it (stopping a run, a file out, a question for you and its answer, a message told without waking the agent), and decides nothing with it.

## Learn more

[the guide](docs/guide.md) · [concepts](docs/concepts.md) · [security](docs/security.md) · [Telegram](channels/telegram/README.md) · [write a channel](docs/write-a-channel.md) · [the port](docs/port.md) · [a map of the code](docs/code.md) · [decisions](docs/decisions/)

## Status

Version 0.8, early. Its test suite passes on Linux (Node.js 22, pi 1.6.0, Herdr Core 0.1.18, a Raspberry Pi) and on macOS (Herdr Core 0.1.22), against a fake model, a fake Telegram and a fake Discord; on macOS with Herdr Core 0.1.22, one test of an extension that breaks pi's loading fails, as it does since 0.5. Telegram groups were also tried with real bots (two bots in one group, a group turned into a supergroup, privacy mode on and off, a bot made admin); the Discord channel was tried with one real bot (turned on from Telegram, its owner by the code, private messages, commands, a server channel approved with a button, messages written during a restart answered after it). Helpers, memory and voice were tried with a real model through a real Telegram bot on a Raspberry Pi 5 (notes kept, known again after `/new`, forgotten when asked; a helper working while the agent answers something else, stopped by `/stop`; a Claude Code helper; a real voice note read by the engine of the machine, and the engine fetched again after some of its files were lost); not tried for real: the online way of voice, a Codex helper, the engine of voice on macOS, these three from a guest. It is used for real on a Raspberry Pi with a hosted model and Telegram, and updates from 0.4.1 and 0.5.0 keep the agent's conversation, settings and channels. Not yet proven: weeks of continuous use, a power cut, a real fresh machine of every kind.

Pi-Personal follows pi: a new pi is adopted once the tests pass with it, and `pp update` brings it.

## Contributing

About 7,500 lines of TypeScript (the core 6,400, the two channels 1,100), run directly by Node.js, with one dependency: pi. Checked by 296 tests that run the real pi in an isolated Herdr Core, kill it in the middle of its work, and fill its disk.

```sh
git clone https://github.com/emiwltz/pi-personal.git && cd pi-personal
npm ci
npm test      # about 25 minutes; needs Herdr Core's hc on your PATH, never touches your own agents
```

If you are a person or an agent working on this repository, read [CONTRIBUTING.md](CONTRIBUTING.md) first: what the project must stay, how it is tested, how a version is made.

## Thanks

Pi-Personal is an independent project, standing on two others: [pi](https://github.com/earendil-works/pi), the agent, and [Herdr Core](https://github.com/herdrdev/herdr-core), the place it lives. ✦ The agent is a star that stays lit.

[MIT](LICENSE)
