import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import registerExtension from "../src/index.ts";
import { readModelRoles, readModelsFile } from "../src/store.ts";
import type {
	OmpCommandContext,
	OmpExtensionApi,
	OmpModel,
} from "../src/types.ts";

let tmpDir = "";

beforeEach(async () => {
	tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "omp-pm-cmd-"));
});

afterEach(async () => {
	if (tmpDir) {
		await fsp.rm(tmpDir, { recursive: true, force: true });
	}
});

describe("extension command", () => {
	test("注册 /provider 命令并支持 list / show / use / role / remove", async () => {
		const modelsPath = path.join(tmpDir, "models.yml");
		await fsp.writeFile(
			modelsPath,
			[
				"providers:",
				"  demo:",
				"    baseUrl: https://demo.example.com/v1",
				"    api: openai-completions",
				"    apiKey: sk-secret-123456789",
				"    authHeader: true",
				"    models:",
				"      - id: m-fast",
				"        contextWindow: 128000",
				"        maxTokens: 16384",
				"",
			].join("\n"),
			"utf-8",
		);

		let handler: ((args: string, ctx: OmpCommandContext) => Promise<void> | void) | undefined;
		let complete: ((prefix: string) => { label: string; value: string }[] | null) | undefined;
		let activeModel: OmpModel | undefined;
		const notifications: { msg: string; level?: string }[] = [];

		const fakePi: OmpExtensionApi = {
			setLabel() {},
			registerCommand(name, spec) {
				if (name === "provider") {
					handler = spec.handler;
					complete = spec.getArgumentCompletions;
				}
			},
			async setModel(m) {
				activeModel = m;
				return true;
			},
		};

		registerExtension(fakePi);
		expect(handler).toBeDefined();
		expect(complete?.("te")?.map((x) => x.value)).toEqual(["test"]);
		expect(complete?.("list ") ?? null).toBeNull();

		const demoModel: OmpModel = { provider: "demo", id: "m-fast" };
		const ctx: OmpCommandContext = {
			cwd: tmpDir,
			mode: "tui",
			hasUI: false,
			modelRegistry: {
				mirrorInputs: () => ({ modelsPath }),
				async refresh() {},
				getError: () => undefined,
				getAll: () => [demoModel],
			},
			models: {
				list: () => [demoModel],
				current: () => activeModel,
				resolve: (spec) => (spec === "demo/m-fast" ? demoModel : undefined),
			},
			ui: {
				async select() {
					return undefined;
				},
				async confirm() {
					return true;
				},
				async input() {
					return undefined;
				},
				async editor() {
					return undefined;
				},
				notify(msg, level) {
					notifications.push({ msg, level });
				},
			},
		};

		await handler!("help", ctx);
		expect(notifications.at(-1)?.msg).toContain("/provider export [name]");

		await handler!("list", ctx);
		expect(notifications.at(-1)?.msg).toContain("demo:");
		expect(notifications.at(-1)?.msg).not.toContain("sk-secret-123456789");

		await handler!("use demo/m-fast", ctx);
		expect(activeModel).toEqual(demoModel);

		await handler!("role smol demo/m-fast", ctx);
		const roles = await readModelRoles(path.join(tmpDir, "config.yml"));
		expect(roles.smol).toBe("demo/m-fast");

		await handler!("icon demo openai", ctx);
		const withIcon = await readModelsFile(modelsPath);
		expect(withIcon.data.providerIcons?.demo).toBe("provider:openai");

		await handler!("show demo", ctx);
		expect(notifications.at(-1)?.msg).toContain("Tern Icon: provider:openai");

		await handler!("reset-meta demo", ctx);
		const afterReset = await readModelsFile(modelsPath);
		expect(afterReset.data.providers?.demo?.models).toEqual([{ id: "m-fast" }]);

		await handler!("remove demo", ctx);
		const after = await readModelsFile(modelsPath);
		expect(after.data.providers?.demo).toBeUndefined();
		expect(after.data.providerIcons).toBeUndefined();
	});

	test("当 pi.pi.settings.setModelRole 可用时交由宿主持久化而不重复写盘", async () => {
		const modelsPath = path.join(tmpDir, "models.yml");
		const configPath = path.join(tmpDir, "config.yml");
		let handler: ((args: string, ctx: OmpCommandContext) => Promise<void> | void) | undefined;
		const calls: [string, string | undefined][] = [];

		const fakePi: OmpExtensionApi = {
			registerCommand(name, spec) {
				if (name === "provider") handler = spec.handler;
			},
			async setModel() {
				return true;
			},
			pi: {
				settings: {
					setModelRole(role, selector) {
						calls.push([role, selector]);
					},
				},
			},
		};
		registerExtension(fakePi);

		const ctx: OmpCommandContext = {
			cwd: tmpDir,
			mode: "tui",
			hasUI: false,
			modelRegistry: {
				mirrorInputs: () => ({ modelsPath }),
			},
			ui: {
				async select() {
					return undefined;
				},
				async confirm() {
					return true;
				},
				async input() {
					return undefined;
				},
				async editor() {
					return undefined;
				},
				notify() {},
			},
		};

		await handler!("role default demo/m-fast", ctx);
		expect(calls).toEqual([["default", "demo/m-fast"]]);
		expect(await readModelRoles(configPath)).toEqual({});
	});
});
