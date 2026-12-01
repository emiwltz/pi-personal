# The Telegram channel

A Pi-Personal channel: it connects one agent to a Telegram bot, by long polling (no public address needed). Everything Telegram does its own way lives here, never in the core: the guest list, formatting, quoting, "typing...", splitting, Telegram's rates.

## Set it up

`pp setup` offers it (step 4, "Reach it") and guides you: create a bot with @BotFather, paste its token (checked with Telegram before it is kept), write to the bot from your own Telegram account within 10 minutes, and say yes to let yourself in. That yes also makes you the agent's owner on Telegram: your messages reach it under a line "From: the owner, …", which no one else can get (`pp channel telegram owner` shows or changes it). The agent then answers that first message. The same, on its own: `pp channel telegram setup`, then `pp channel add telegram`.

## By hand, in 5 steps

**1. Create a bot.** In Telegram, open a chat with @BotFather, send `/newbot`, and follow the questions. It gives you a token that looks like `123456:ABC...`.

**2. Store the token** in the agent's private area:

```sh
pp secret set telegram-token
```

Paste the token and press Enter. It is not shown while you paste it, and never again. (You can also pipe it in: `pbpaste | pp secret set telegram-token`.) With several agents, name the agent after the command: `pp secret set main telegram-token`.

**3. Turn the channel on:**

```sh
pp channel add telegram
```

It says `channel telegram added and started` (the agent is running; otherwise it starts with the agent). This adds `"channels": { "telegram": { "enabled": true } }` to `pi-personal.json`.

**4. Write to your bot** from your phone. It does not answer: the Telegram channel obeys nobody until you allow someone. It records who wrote.

**5. Allow yourself.**

```sh
pp channel telegram who
pp channel telegram allow <your numeric id>
```

`who` lists the people who wrote to the bot without being allowed at the time, with their numeric Telegram id (they stay in the list after you allow them), then the ids currently allowed. `allow` adds an id to the channel's guest list, kept in the private area (not in the agent's folder); it applies at once, no restart needed. Write to the bot again: the bot shows "typing..." while the agent works, then answers. The message you sent before being allowed was not passed on. If the agent cannot answer (your provider refuses, for example), the bot says so.

**Guests share one agent.** Each message reaches the agent with a line naming who wrote it (their Telegram name and id), and the agent's default instructions tell it to answer that person and keep each person's words to themselves. But it is one agent with one memory: what one guest tells it, it knows when another writes, and a guest can ask it about anything it can reach. Allow only people you would hand a terminal on your machine, and set a spending limit at your model provider: Pi-Personal has no budget of its own.

To remove someone: `pp channel telegram deny <id>`.

**Someone new, from your phone.** Once you are the owner, someone not on the list who writes to the bot gets no answer, and you get a question in your private chat: `👤 "Léa @lea" (Telegram user 99) wants to talk to me in private: "…"`, with two buttons, Allow and Ignore, and a reminder that Allow gives them what a terminal on your machine would. Allow puts them on the list and tells them to send their message again (it was not kept). Ignore is remembered: you are never asked about that account again (`allow <id>` at the terminal still lets them in). Each account is asked about once, in private or in a group.

**Commands, for the owner.** From your phone, in your private chat with the bot. Typing `/` shows them as a menu (in the owner's chat only: guests see none):

| Command | What it does |
|---|---|
| `/stop` | stop what the agent is doing now (messages waiting keep their turn) |
| `/new` | a fresh conversation |
| `/model [provider/id]` | its model: alone, the one in use and buttons for the others of its provider; given one, it changes to it |
| `/thinking [level]` | how much it thinks: alone, buttons for off, minimal, low, medium, high, xhigh, max |
| `/status` | how it is doing |
| `/restart` | restart the agent (the channel keeps running) |
| `/login <provider> <key>` | store an API key for a provider (pi's own sign-in with a key; one with an account stays in a terminal) |
| `/secret <name> <value>` | store a secret for the agent's channels |
| `/ext`, `/ext on <name>`, `/ext off <name>` | the agent's extensions: the list, on or off; one turned on or off (the agent restarts at once when what it loads changed) |
| `/ext <name>`, `/ext <name> <words>` | how one extension is (its line and what its check says), and its own commands, such as `/ext voice here` |
| `/answer_<id>_<n>`, `/answer_<id> <text>` | answer a question of the agent: a question's options are buttons under it, which send these |
| `/help` | this list |

They are obeyed only from the owner, on the guest list, in a message that is not forwarded, and they never reach the agent; from anyone else they are refused in one line. The words of a free answer (`/answer_<id> <text>`) and of `/ext` (an extension's own commands included) reach Pi-Personal with their spaces and line breaks reduced to single spaces. Any other text starting with `/` goes to the agent as before. `/login` and `/secret` take the value in the same message: the channel deletes that message from the chat first, even when its form is wrong (and says so if Telegram would not let it), passes the value on standard input, and its answer repeats nothing of it. The value still went through Telegram: for a key you care about, the terminal is better (`pp login <provider>`), and a key sent where it should not have been is revoked.

Each reply to a command starts with a sign (📊 status, 🧠 model, 💭 thinking, ⏹ stop...); trouble starts with ⚠️. A run you stopped is told as "⏹ Stopped before an answer.", not as trouble.

## In a group

**1. Add the bot to the group**, as you add a contact. It writes to you in private: `👥 "<you>" (Telegram user <id>) added me to the group "Family". Should I answer there?`, with Yes and No. When someone who is not on your list adds it, it asks you nothing (nobody can make it question you by adding it to groups): `who` lists that group, and it asks you the first time you, or a guest, mention it there. Until you say yes, nothing from that group reaches the agent.

**2. Yes.** It confirms, and reminds you that what the agent knows may be said there: it is one agent with one memory, and everyone in the group reads its answers. It also tells you when Telegram will not show it mentions in that group (see below).

**3. Address it**: reply to one of its messages, or mention it (`@yourbot what is on the list?`). Telegram shows a bot a plain mention only in two cases: the bot is an **admin of the group** (group, Edit, Administrators, Add Admin: no right is needed, "Delete Messages" lets it delete a key shown by mistake), or its **privacy mode is off** (at @BotFather: `/setprivacy`, your bot, **Disable**; do it before adding the bot to groups, or remove it from the group and add it again). Otherwise it gets the replies to its messages, and nothing else. A photo, a file or a voice note with a mention in its caption, or sent as a reply to it, reaches it too. It answers in the group, quoting the message, in the forum topic where it was addressed. The rest of the conversation never reaches the agent, and is not recorded: with privacy mode on Telegram does not even send it to the bot; an admin bot, or one with privacy mode off, is sent everything, and the channel drops what does not address it.

**Who it answers there**: you and your guests, the same single list as in private (allowed means allowed everywhere). Someone else who addresses it gets silence, and you get the same question as above, Allow or Ignore; once allowed, they are told to mention it again. A message addressed to another bot first (`@other_bot …`) is not for it: with several agents in one group, one bot each, each answers only when it is addressed; to speak to two, mention both. There is no word for "all of you".

**Commands stay in your private chat**: in a group they are refused in one line. A `/login` or `/secret` that you or a guest send there (to this bot, or to no bot in particular), even before you said yes to the group, is deleted at once, and the bot tells the group the key was exposed and must be changed.

**No to a group**: the bot stays there, silent, and the group is off the list even if it was on it. To change your mind, remove it and add it again: you are asked again. Removing the bot from a group takes the group off the list. At the terminal, `who` lists the groups it was asked about (their id is negative), and `allow <id>` / `deny <id>` take a group's id as a person's.

What the Telegram channel does not do: let everyone in a group talk to it, read a group's conversation beyond what addresses it, voice transcription, streaming replies. Files you send (photos, documents, voice, audio, video, up to Telegram's 20 MB bot limit) are saved in the private area and their paths given to the agent, and removed after 30 days; an album (several photos sent at once) is one message with all its files. Files the agent sends you arrive as photos, voice notes, audio, video or documents.

## How it works

`telegram.ts`, its formatter `format.ts` and its rules for groups `groups.ts`, built on the port alone ([write-a-channel.md](../../docs/write-a-channel.md)): it imports nothing from the core.

- **Deny by default.** Before anything else, the sender's numeric id is checked against the guest list, `$PI_PERSONAL_STATE/allow.json`, re-read at each message. An unlisted sender's message never reaches the port. It is recorded once in `$PI_PERSONAL_STATE/unlisted.jsonl` and logged, so the owner can find their id with `who`, and the owner, when there is one on the list, is asked once with two buttons (above): nobody is added without the owner's yes. Private chats and groups are handled; a channel's posts are not. Replies go only to chats on the guest list, even one asked for with `pp send --conversation telegram:<chat>`. Each message says who wrote it with the port's `sender`: the name the person chose, with their `@username` after it when they have one, and the id `Telegram user <id>`. The core writes it for the agent above the text, as `From: "<name> @username" (Telegram user <id>) · telegram:<chat>`, cleaned so that it can never pass for what the core writes; the channel writes no such line itself. The person who said "that is me" during the setup is the **owner** (`$PI_PERSONAL_STATE/owner`; the first one stays): their messages carry `owner: true` and read `From: the owner, "<name>" …`, and the agent changes its own settings for the owner only. `pp channel <agent> telegram owner` shows who it is; `owner <id>` (an id on the guest list) changes it. A forwarded message starts with `(Forwarded: written by "<name>", not by the sender.)`, so that it never reads as the request of whoever passed it on. If the list cannot be read, nothing is decided: updates stay unconfirmed and replies wait, so nothing is lost.
- **One chat, one conversation.** Each message says `conversation: "telegram:<chat id>"`, or `telegram:<chat id>:<topic id>` in a forum topic, so the agent never mixes two conversations in one reply, and `pp send --conversation` can reach a topic.
- **Groups** (`groups.ts`). A group is on the same guest list as people, as its (negative) chat id; a group message passes only if the group and its sender are both on it. A message is for the bot when it carries a `mention` of its username (any case), a `text_mention` of its account, a `bot_command` ending in `@<its username>`, or is a reply to one of its messages, the caption counting as the text; unless it opens with handles of which one is another bot's (a username ending in "bot") and not this one's. Messages from bots, and messages sent as a chat (`sender_chat`: an anonymous admin, a channel), are ignored. This does not rely on Telegram's privacy mode: a bot that is an admin, and gets everything, behaves the same. With privacy mode on (a new bot's), Telegram shows the bot replies to its messages and commands, not plain mentions, whatever BotFather's own text says (seen with real bots, December 2026); when the owner says yes to a group, the channel asks Telegram (`getMe`'s `can_read_all_group_messages`, `getChatMember`) and says so. A group Telegram turns into a supergroup (a member made admin, topics turned on) gets a new id: the bot is told it joined the new one, then two notes (`migrate_from_chat_id`, `migrate_to_chat_id`) say which became which, and the group's place on the guest list follows. The bot's mention is removed from the text, which starts with `(In the Telegram group "<title>": everyone there reads your answer.)`; who wrote is the port's `sender`, as in private. The owner's questions about people and groups go out with `sendMessage` buttons that carry `allow <id>` or `ignore <id>` (with, for a person, where they wrote and the message, to tell them there once allowed); whom the owner was asked about is kept in `$PI_PERSONAL_STATE/state.json` (`asked`), written once the question went out, so a failed send asks again, and nobody is asked twice. Adding the bot (`my_chat_member`) asks the owner each time when someone on the list added it, once otherwise; removing it takes the group off the list; a private chat's block or unblock changes nothing. The first time a message is taken only because of a plain @mention, the log says so: it shows that Telegram delivers mentions to the bot in privacy mode (its documentation lists replies and commands, and gives mentions only as an example). Should it not, make the bot an admin of the group.
- **Albums.** Telegram sends each photo of an album as its own update, within moments. The channel waits until the album stops growing (0.8 s, at most 3 s, without confirming it), then sends it as one message, `tg-<chat>-<album id>`, with every file and the captions; a restart before all its items were confirmed sends the same id again, which the port drops as a duplicate. An item that comes later than that is not passed on (the log says so).
- **Long polling.** `getUpdates` with a 30-second timeout: no public address, works behind a home router. The offset is saved after each update is in the port.
- **"typing...".** From the moment the agent takes a message in until its run settles (at most 10 minutes), the chat shows that the bot is typing.
- **Errors.** When the agent cannot answer (a `settled` event with an `error`: the model refused, the provider failed, the agent was stopped), the sender gets one short note saying so, quoting their message; a message that will be tried again (an `error` event) gets one note too.
- **Attachments.** Photos, documents, voice, audio and video are downloaded into `$PI_PERSONAL_STATE/files` (the channel's private folder) and passed as `attachments` paths. No transcription, no image analysis. Files there older than 30 days are removed when the channel starts: the agent copies what it wants to keep.
- **Files the agent sends** (`file` events for one of its chats, on the guest list only) are uploaded by kind, from the file's name: a photo (jpg, jpeg, png, webp), a voice note (ogg, oga), audio (mp3, m4a), video (mp4), a document otherwise, quoting the message they answer. One Telegram refuses as its kind goes again as a document. A file over 50 MB (a bot's limit), gone, or not a regular file when its turn comes is not sent, and the sender is told in one line; a failed upload never holds up what comes after it.
- **Formatting** (`format.ts`). The agent writes Markdown; Telegram shows a small HTML subset. Bold, italics, strikethrough, inline code, code blocks, links, headings and `- item` lists (shown with a bullet) are converted; text that only looks like Markdown keeps its characters (`snake_case`, `__init__.py`, `src/*.ts`, `2 * 3`, URLs with underscores). A code block cut between two pieces of a long reply is closed and opened again. If Telegram refuses a formatted piece, it is sent again as plain text, so a formatting mistake never loses a reply.
- **Quoting.** The first piece of a reply quotes the Telegram message it answers (taken from `from.message`, which the channel put there when it sent the message in).
- **Splitting.** Replies longer than 4,096 characters, counted in UTF-16 units as Telegram counts, are cut at a paragraph, then a line, then a sentence, then a space, never inside a character.
- **Rate limits.** About one message per second per chat (a group's topics together), at most 20 a minute in a group, and a small gap between any two sends. The agent's messages go out in order, so a group at its 20 a minute holds up the answers that come after it, in other chats too, for up to a minute; the lines the channel says in a group by itself (a refused command) never hold up reading what comes next. When Telegram answers 429, it waits the `retry_after` it was given. Network and server errors are retried with backoff up to 60 seconds. Another refusal from Telegram (for example a blocked chat) skips that reply and logs it.
- **The owner's commands** (`/stop`, `/new`...) run Pi-Personal's `pp remote <agent> -- <words>`, given to the channel as `PI_PERSONAL_REMOTE`, with `PI_PERSONAL_REMOTE_ID` set to `tg-<update_id>`, so that a command fetched twice (the channel restarted before it confirmed the update) stops a run once. What it prints is sent back, after the command's sign. A button tapped (a setting's choice, a question's option) carries the same command, obeyed as if the owner had typed it, with the same checks; its buttons are removed at once, so that one choice is made once. The menu is set with `setMyCommands` for the owner's chat, and taken from a former owner's. A command that runs more than two minutes is stopped, so that it never keeps the chat from being read for long; until then the channel reads no further update, so a `/stop` sent meanwhile waits behind a slow `/ext on`.
- **The agent's questions** (an extension that asks its owner for an approval or a choice: `question` events) are shown in the owner's private chat, whatever conversation the run belongs to: "❓" and the question, with a button per option (it sends `/answer_<id>_<n>`), or the form for a free answer (`/answer_<id> <your text>`). These are owner's commands, like the ones above: a guest who taps one is refused. When the run is another chat's, the question names that conversation, and that chat is told in one line that the agent waits for its owner (never the question itself). The owner is told when a question closes without them: answered in the agent's terminal or elsewhere, no answer in time, the work it was asked for ended (finished or stopped), or the agent restarted. With no owner set (or the owner off the guest list), only the terminal or the time limit answers.
- **Its own commands.** `setup`, `who`, `allow <id>`, `deny <id>` (a person's id, or a group's negative id), `owner [<id>]` and `check`, run through `pp channel [agent] telegram ...`. `pp doctor` runs its `check`, which prints one line per check, starting with `ok`, `note` or `FAIL`.
- **Fatal errors.** No token: exit 2. Token refused (401): exit 3.
- **`apiBase`.** An optional setting to use another Bot API server; the tests point it at a fake Telegram. It is read from `pi-personal.json`, which the agent edits, against the rule in [write-a-channel.md](../../docs/write-a-channel.md#running-under-pi-personal) (a setting that names a server belongs in the channel's private state): an agent talked into changing it would send the bot's token and messages to that server.
