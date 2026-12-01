// What helper sessions refuse, with one clear line each: a guest or a program (all four tools), and an opening above
// the machine's memory. And scratch/'s cleaning at the agent's start: a folder left 48 h is removed, nothing else, and
// never anything outside scratch/ through a link.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { type Agent, agent, calls, sessions, until } from "./common.ts";

let a: Agent;
const scratch = () => path.join(a.folder, "scratch");

before(async () => {
	a = await agent("sess2", { mb: "100000000" }); // no machine has 100 TB free: every opening is above the ceiling
});
after(async () => {
	await a?.t.close();
});

test("a guest, and a program's message: refused by all four tools, nothing opened", async () => {
	const guest = { name: "Max", id: "Telegram user 99", owner: false };
	for (const sender of [guest, null])
		for (const c of [["start_helper", { task: "hi", name: "g" }], ["tell_helper", { name: "g", text: "hi" }], ["list_helpers", {}], ["stop_helper", { name: "g" }]] as [string, object][]) {
			const r = await a.ask(calls(c), { sender, conversation: "telegram:99" });
			assert.match(r.said, /Refused: only your owner can open, see, talk to or close helper sessions\./, `${JSON.stringify(sender)}: ${c[0]}`);
		}
	assert.deepEqual(sessions(a.t), []);
	assert.ok(!fs.existsSync(path.join(scratch(), "g")));
});

test("above the machine's memory: one refusal that says what to do; nothing opened", async () => {
	const r = await a.ask(calls(["start_helper", { task: "build it", name: "big" }]));
	assert.match(r.said, /Not now: the machine has \d+\.\d GB of memory free, and a session needs 97656\.3 GB\. Close a session, or tell the person to try again later\./);
	assert.deepEqual(sessions(a.t), []);
	assert.ok(!fs.existsSync(path.join(scratch(), "big")));
});

test("scratch/ at the agent's start: a folder untouched for 48 h goes, a recent one stays, a link is never followed", async () => {
	const outside = path.join(a.t.dir, "outside");
	fs.mkdirSync(outside);
	fs.writeFileSync(path.join(outside, "keep.txt"), "mine");
	const old = Date.now() / 1000 - 49 * 3600;
	const make = (name: string, files: Record<string, string>, age?: number) => {
		const d = path.join(scratch(), name);
		fs.mkdirSync(d, { recursive: true });
		for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(d, f), text);
		fs.symlinkSync(outside, path.join(d, "link")); // a link to a folder outside, inside the old one too
		if (age) for (const p of [path.join(d, "link"), ...Object.keys(files).map((f) => path.join(d, f)), d]) fs.lutimesSync(p, age, age);
	};
	make("old", { "a.txt": "x" }, old);
	make("recent", { "a.txt": "x" });
	make("half", { "a.txt": "x", "b.txt": "new" }, old);
	fs.utimesSync(path.join(scratch(), "half", "b.txt"), Date.now() / 1000, Date.now() / 1000); // changed inside: kept
	fs.utimesSync(path.join(scratch(), "half"), old, old);
	fs.symlinkSync(outside, path.join(scratch(), "a-link")); // a link in scratch/ itself
	fs.lutimesSync(path.join(scratch(), "a-link"), old, old);
	assert.equal((await a.t.cli("restart", "main")).code, 0);
	await until(() => !fs.existsSync(path.join(scratch(), "old")), 30_000, "the old folder removed");
	assert.deepEqual(fs.readdirSync(scratch()).sort(), ["a-link", "half", "recent"]);
	assert.deepEqual(fs.readdirSync(outside), ["keep.txt"], "nothing outside scratch/ touched");
	assert.equal(fs.readFileSync(path.join(outside, "keep.txt"), "utf8"), "mine");
});
