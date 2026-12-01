// memory's program: `check` says where the agent's home is and what it holds, or that its vault is missing; `vault
// <folder>` moves the home into that Obsidian vault, in a folder named after the agent, and leaves memory/ as a link
// to it; `vault off` brings it back. The home is never copied twice nor merged: one real folder, always.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { dangling, make, vaultOf } from "./extension.ts";

const folder = process.env.PI_PERSONAL_FOLDER ?? process.cwd(); // the agent's folder (core/runner.ts extProgram)
const agent = process.env.PI_PERSONAL_AGENT ?? path.basename(folder);
const mem = path.join(folder, "memory");
const [command, ...words] = process.argv.slice(2).filter((w) => w.trim());
const say = (line: string, code = 0) => {
	console.log(line); // on standard output, in words for a phone: standard error never reaches one
	process.exit(code);
};

if (command === "check") {
	if (dangling(mem)) say(`FAIL its home ${fs.readlinkSync(mem)} is missing (a drive unplugged or a sync stopped): bring it back at this machine`);
	const vault = vaultOf(mem);
	if (vault && !fs.existsSync(path.join(vault, ".obsidian"))) say(`FAIL ${vault} is no longer an Obsidian vault (no .obsidian folder): bring it back, or send /ext memory vault off`);
	// No home yet is no failure: this check runs before memory is first turned on, and pi makes the home at its start.
	const count = (d: string) => (fs.existsSync(path.join(mem, d)) ? fs.readdirSync(path.join(mem, d)).filter((f) => f.endsWith(".md")).length : 0);
	const holds = `notes: ${count("notes")}, sessions: ${count("sessions")}`;
	console.log(vault ? `note  its home is ${fs.realpathSync(mem)}, in your Obsidian vault: ${holds}` : `note  its home is memory/ in its folder: ${holds}. To keep it in your Obsidian vault: /ext memory vault <the vault's folder>`);
	console.log("note  try it: tell your agent something about you, send /new, then ask what it knows about you");
} else if (command === "vault" && words.join(" ") === "off") {
	if (dangling(mem)) say(`its home ${fs.readlinkSync(mem)} is missing now: bring it back at this machine, then send /ext memory vault off again`, 1);
	if (!vaultOf(mem)) say("memory is not in a vault: it is in memory/, in your agent's folder");
	const home = fs.realpathSync(mem);
	fs.unlinkSync(mem);
	try {
		move(home, mem);
	} catch (err) {
		if (!fs.existsSync(mem)) fs.symlinkSync(home, mem); // nothing moved: the link back, the home where it was
		say(`memory could not come back (${(err as Error).message}): it is still in ${home}`, 1);
	}
	say(`memory is back in memory/, in your agent's folder: moved out of your vault, not copied (${home} is gone)`);
} else if (command === "vault" && words.length) {
	const given = words.join(" ");
	const dir = path.resolve(os.homedir(), given.replace(/^~(?=\/|$)/, os.homedir()));
	if (!fs.existsSync(path.join(dir, ".obsidian")))
		say(`${given} is not an Obsidian vault (it has no .obsidian folder): give the folder you open in Obsidian, on this machine`, 1);
	if (`${fs.realpathSync(folder)}/`.startsWith(`${fs.realpathSync(dir)}/`))
		say(`${given} holds your agent's own folder: give a vault outside it`, 1);
	const target = path.join(dir, agent);
	const now = vaultOf(mem);
	if (now && fs.existsSync(target) && fs.realpathSync(mem) === fs.realpathSync(target)) say(`memory is already in your vault: ${target}`);
	if (now || dangling(mem)) say(`memory is in another vault (${fs.readlinkSync(mem)}): send /ext memory vault off first`, 1);
	if (fs.existsSync(target)) say(`${target} exists already: rename that folder, then send this again`, 1);
	make(mem); // a home not made yet goes in whole
	try {
		move(mem, target);
	} catch (err) {
		say(`memory could not move (${(err as Error).message}): it stays in your agent's folder`, 1);
	}
	try {
		fs.symlinkSync(target, mem);
	} catch (err) {
		move(target, mem); // no link, no move: the home stays where the agent finds it
		say(`memory could not link to the vault (${(err as Error).message}): it stays in your agent's folder`, 1);
	}
	say(`memory is now in your Obsidian vault: ${target}. Your agent reads and writes it there from now on, and may read the rest of your vault for you (never what SOUL.md lists in never-read); /ext memory vault off brings it back`);
} else say("memory's words: /ext memory (where its home is), /ext memory vault <your vault's folder>, /ext memory vault off", 2);

/** A folder moved: renamed, or copied then removed when it goes to another disk. A copy that fails is removed, so the
 * folder is whole in one place; a source that will not go after a whole copy is said, never removed by force. */
function move(from: string, to: string): void {
	try {
		return fs.renameSync(from, to);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
	}
	try {
		fs.cpSync(from, to, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
	} catch (err) {
		fs.rmSync(to, { recursive: true, force: true });
		throw err;
	}
	fs.rmSync(from, { recursive: true });
}
