# voice: talk to your agent with voice notes

Send a voice note instead of typing, on any channel: the agent reads the words that were said and answers them as if
they had been typed. You first see, as one quoted line, what it understood:

```
🎙 "Remind me of the dentist tomorrow at 10."
Done: tomorrow at 10:00, the dentist.
```

If a note cannot be read, you are told why in plain words, and the agent does not guess what it said.

## Turn it on

`/ext on voice` (at the machine: `pp ext on voice`). The answer offers two ways; pick one. (Where the engine of this
machine cannot run, it offers the online way alone.)

| | On this machine | Online, with Groq |
|---|---|---|
| What leaves the machine | nothing | each voice note goes to Groq |
| Speed | about 10 s for a short note, 40 s for a 2-minute one (measured on a Raspberry Pi 5) | about a second |
| Cost | about 685 MB fetched once, 711 MB kept | about $0.04 per hour of speech (Groq has a free tier) |
| Needs | 4 GB of memory, 2 GB of it free while a note is read | a key from Groq |
| To choose it | `/ext voice here` (at the machine: `pp ext voice here`) | make a key at [console.groq.com/keys](https://console.groq.com/keys), then `/secret groq-key <key>` in Telegram (at the machine: `pp secret set groq-key`) |

`/ext voice` says what is set up, and how far the fetch of the engine has gone. `/ext voice online` switches to Groq
and frees the engine of this machine; `/ext voice here` switches back. At the machine, the same words follow `pp ext`:
`pp ext voice`, `pp ext voice here`, `pp ext voice online`. Once you have sent `/ext voice here`, notes
stay on this machine, also while its engine is fetched, even if a Groq key is there: they wait for it, and you are
told so. If the engine fails on a note, `/ext voice here` checks it again; if it still does not read (files gone or damaged), it is fetched whole once more, and only then said not to run on this machine.

On Discord, keys are not taken (Discord cannot delete the message that would show it): choose "this machine" from
there, or send the key from Telegram or at the machine.

## What to know

- **Voice notes only**: the Opus recordings Telegram, Discord and WhatsApp make. Other audio files (mp3, m4a) reach
  the agent as files, as before.
- **Length**: on this machine, notes up to 10 minutes. Online, Telegram gives a bot files up to 20 MB, and Groq takes
  up to 25 MB; Groq's free tier allows about 2 hours of audio an hour and 8 hours a day (see Groq's rate limits).
- **Groups**: in a Telegram group or a Discord server, a voice note has no words to name the bot, so it reaches the
  agent when it is a reply to one of the bot's messages.
- **Anyone you let talk to your agent** can send it voice notes; what is set up reads them. Their lines go to them;
  only you are told how to fix the setup.
- **What is kept**: the words, in the agent's conversation. A recording is never copied: it stays where the channel
  saved it. The words of a note being answered are kept in voice's own folder until the conversation holds them, so
  that a restart in the middle never reads a note twice.
- **Safe mode** (when an extension keeps the agent from starting): voice is off, and voice notes arrive as files.
- **Turned off** (`/ext off voice`): voice notes arrive as files again; the engine and the key stay, for when it is on
  again.

## How it works

A pi extension (`extension.ts`) watches each message the agent is given. When it carries a voice note, it reads it
before the model is asked, says the quoted line to the sender through the port (`docs/port.md`, "Telling without
waking"), and gives the words to the model with the message: one model request, as for typed text.

On this machine, each note is read by a process of its own (`voice.ts read`), which gives its memory back when it is
done. The engine is fetched at your request by `voice.ts fetch`, in the background, every file checked against a hash
recorded in `voice.ts`, then tried once on a second of silence before it is used.

Its files are in the agent's private area, under `extensions/voice/`: `engine/`, `fetch.json` (how far the fetch is),
`fetch.lock` (one fetch at a time), `pending/`, and `log` (what went wrong, for you at the machine).

## Credits

- [Parakeet TDT 0.6B v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) by NVIDIA, CC BY 4.0, in the int8 form
  made by the sherpa-onnx project.
- [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx), Apache-2.0.
- [opus-decoder](https://github.com/eshaz/wasm-audio-decoders), MIT.
- [Groq](https://groq.com) runs Whisper large v3 turbo online.
