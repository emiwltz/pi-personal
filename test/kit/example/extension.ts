// The example's pi part: one tool, `example_word`, which says the word its owner chose (the secret `example-word`).
// It keeps its own files in its folder of the in-agent extensions' state (PI_PERSONAL_STATE/example).
import * as fs from "node:fs";
import * as path from "node:path";

export default function (pi: any) {
	const state = path.join(process.env.PI_PERSONAL_STATE ?? ".", "example");
	fs.mkdirSync(state, { recursive: true });
	fs.writeFileSync(path.join(state, "loaded"), `${new Date().toISOString()}\n`);
	pi.registerTool({
		name: "example_word",
		label: "Say the word",
		description: "Say the word the owner chose",
		parameters: { type: "object", properties: {} },
		async execute() {
			const word = fs.readFileSync(path.join(process.env.PI_PERSONAL_SECRETS ?? "", "example-word"), "utf8").trim();
			return { content: [{ type: "text", text: `the word is ${word}` }], details: undefined };
		},
	});
}
