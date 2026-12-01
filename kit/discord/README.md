# The Discord channel

Talk to your agent from Discord: in a private message, and in a server when you mention it. It ships with Pi-Personal, turned off. Everything Discord does its own way lives here, never in the core: the connection, who may talk, quoting, "typing", splitting, Discord's rates.

## Set it up: 7 steps

You need a Discord account, and a server of your own to add the bot to (in Discord: the **+** at the bottom of the server list, **Create My Own**, **For me and my friends**). A phone's browser is enough for every step.

1. Open [discord.com/developers/applications](https://discord.com/developers/applications) and sign in with your Discord account.
2. **New Application**. Give it a name (the bot's name, for example "My agent"), tick the box, **Create**. Discord may ask you to show that you are human.
3. In the menu on the left, **Installation**: under **Install Link**, choose **None**, then **Save Changes**.
4. In the menu, **Bot**: turn **Public Bot** off (so that nobody else can add your bot to their server), then **Save Changes**.
5. Still on **Bot**: **Reset Token**, **Yes, do it!** (Discord asks for your password), then **Copy**. This token is the bot's password: never post it anywhere else.
6. Give it to your agent. From Telegram: `/secret discord-token <the token>` (the message is deleted at once). At the machine: `pp secret set discord-token`, then paste it.
7. Turn Discord on: `/ext on discord` from Telegram, or `pp ext on discord` at the machine. The answer gives you two things:
   - a link: open it, choose your server, **Authorize**. The bot is now in your server.
   - a code of 6 digits. In Discord, open your server's member list, tap the bot, **Message**, and send it the code within 15 minutes. It answers "✅ You are this agent's owner on Discord." You are its owner: write to it there.

If the 15 minutes went by, or the code was mistyped three times: turn Discord off and on again (`/ext off discord`, then `/ext on discord`; at the machine, `pp ext off discord`, then `pp ext on discord`) for a new code. Turn it on yourself rather than asking the agent to: the code would pass through its conversation.

Discord does not let a bot delete your messages in a private chat, so keys are never taken from Discord: give them from the machine, or with `/secret` in Telegram.

## Using it

**In private.** Write to the bot: it shows "typing" while the agent works, then answers, quoting your message. Send it files (up to 25 MB each): they are saved for the agent. Files the agent sends you arrive as attachments. Long answers come in pieces of up to 2,000 characters (Discord's limit).

**Commands** (in your private chat with the bot, from you only) start with an exclamation mark, because Discord keeps `/` for its own commands: `!stop` (stop what it is doing), `!new` (a fresh conversation), `!status`, `!restart`, `!model [provider/id]`, `!thinking [level]`, `!ext [on|off <name>]`, `!ext <name> [words]` (how one extension is, and its own commands), `!answer <id> <text>`, `!help`. They never reach the agent. (`/stop` is taken too when it is sent as plain text: in Discord, Esc before Enter.) When the agent asks you something (an approval, a choice), the question comes to your private chat with a button for each answer.

**In a server.** The bot answers only in a channel you allowed, only when it is mentioned (`@` its name: in the list Discord offers, pick the bot itself, marked APP, not the role of the same name) or when you reply to one of its messages with the `@` kept on, and only to you and the people you let in. The first time you, or someone you let in, mention it in a new channel, it asks you, in private, whether to answer there (**Yes** or **No**); a thread is a channel of its own, asked about separately. A mention by someone you have not let in, in a channel you have not allowed, asks you nothing. When someone you have not let in mentions it, it stays silent and asks you once (**Allow** or **Ignore**); the same for someone who writes to it in private. **No** and **Ignore** are remembered: the closed question says how to change your mind (`!ext discord allow <id>`). Everyone in that server channel reads its answers: it says so to the agent.

From your private chat with the bot: `!ext discord who` lists who wrote without being let in and who is allowed, `!ext discord allow <id>` and `!ext discord deny <id>` let a person or a server channel in or out. At the machine: `pp channel discord who` lists who wrote without being let in (with their Discord id) and who is allowed; `pp channel discord allow <id>` lets a person or a server channel in, `deny <id>` takes them out; `pp channel discord owner [<id>]` shows or changes the owner (at the machine only: never from a chat); `pp channel discord check` checks the token and the owner (`pp doctor` runs it).

## How it works

`discord.ts` and its connection, `gateway.ts`, built on the port alone ([write-a-channel.md](../../docs/write-a-channel.md)): no dependency, no import from the core. Node's own WebSocket and `fetch` talk to Discord.

- **Deny by default.** Nobody is listened to before the owner lets them in. The guest list (`allow.json`: Discord user ids and server channel ids), the owner (`owner`) and who wrote without being let in (`unlisted.jsonl`) live in the channel's private state, not in the agent's folder. A message from someone not on the list never reaches the port. Each message says who wrote it with the port's `sender` (the name they chose, their `@handle`, and `Discord user <id>`), and `owner: true` for the owner only.
- **The owner, by a code.** While nobody owns the bot and Discord is being turned on, its check makes a 6-digit code (`pairing.json`, good for 15 minutes) and prints it with the link to add the bot. The first account that sends it in a private message, in time by Discord's own clock for that message, becomes the owner and its first guest; three wrong codes from one account and that account is refused for that code. Once Discord is on, the check (and `pp doctor`) shows no code.
- **The connection.** Discord's Gateway, with its heartbeat; a new connection that stays silent for 20 s is given up and tried again; a link that stops answering is closed and resumed; a drop or Discord's request to reconnect is resumed after 1 s, then longer up to a minute; a session Discord forgot is started afresh after 1 to 5 s, as Discord asks. Discord resets a token that connects 1,000 times in a day: the channel stops at 900 and says so. It asks Discord for nothing that needs approval: messages in private and in servers, which Discord gives a bot only when it is mentioned or answered.
- **Never lose, never repeat.** For each channel it serves, it saves the newest message it handled. After each fresh connection (and after a restart), it reads what came after that in each channel's history, at most 24 hours back, and skips anything not newer. A message reaches the port as `dc-<Discord's message id>`: sent twice, it is taken once. Answers are read from the agent's events from a saved position, as every channel does.
- **One server channel, one conversation**, and one private chat, one conversation: `discord:<channel id>`. The bot's mention is removed from the text; a message from a server starts with a line saying that everyone there reads the answer. A forwarded message says that someone else wrote it, and is never obeyed as a command.
- **Sending.** Markdown as the agent writes it (Discord shows it). The first piece of an answer quotes the message it answers; nobody is pinged by what the agent writes. Each call to Discord waits for itself when Discord says to slow down, and tries again after a network or server error. A server channel where Discord refuses the bot's answers (a missing permission) is told to the owner once.
- **Files.** Received files up to 25 MB are saved in the private state (`files/`) and given to the agent as paths, and removed after 30 days; a larger one is named instead. A file the agent sends goes up as an attachment; one over 25 MB, or refused, is told in one line.
- **Questions.** The agent's questions go to the owner's private chat, whatever conversation the work is for, with up to 25 buttons (more, or a free answer: the `/answer` command to type). A tap is acknowledged at once, answered, and the buttons removed; a tap on a question already closed says so. Only the owner's tap counts.
- **Where it connects.** `https://discord.com/api/v10`, or the address in the file `endpoint` of its private state (for tests). Never a setting in the agent's folder, which the agent edits.
