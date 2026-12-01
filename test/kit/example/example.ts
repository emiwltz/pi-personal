// The example's program: `check` says whether the word is stored (never the word itself); `setup`, at a terminal,
// asks for it and stores it as the secret `example-word`.
import * as fs from "node:fs";
import * as path from "node:path";
import { createInterface } from "node:readline/promises";

const secrets = process.env.PI_PERSONAL_SECRETS ?? "";
const file = path.join(secrets, "example-word");
const [command] = process.argv.slice(2);
if (command === "check") {
	if (!fs.existsSync(file)) {
		console.log("FAIL  no word yet: send one with /secret example-word <word>");
		process.exit(1);
	}
	console.log("ok    the word is stored");
	console.log("note  ask your agent to say the word");
} else if (command === "setup") {
	const rl = createInterface({ input: process.stdin, output: process.stdout });
	const word = (await rl.question("The word: ")).trim();
	rl.close();
	if (!word) process.exit(3);
	fs.mkdirSync(secrets, { recursive: true, mode: 0o700 });
	fs.writeFileSync(file, `${word}\n`, { mode: 0o600 });
} else {
	// A word it does not know is answered on standard output, in words for a phone: standard error never reaches one.
	console.log(`The example has no command "${command ?? ""}": /ext example says how it is`);
	process.exit(2);
}
