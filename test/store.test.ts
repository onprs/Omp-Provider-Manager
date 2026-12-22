import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
	exportProvidersYaml,
	parseImportedProvidersYaml,
	readModelRoles,
	readModelsFile,
	resetModelMetadataToCatalog,
	saveAndVerifyModels,
	validateModelsConfig,
	writeModelRoleToConfig,
} from "../src/store.ts";
import { buildModelEntryFromProbe } from "../src/templates.ts";
import type { ModelsFileConfig, OmpModelRegistry } from "../src/types.ts";

let tmpDir = "";

beforeEach(async () => {
	tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "omp-pm-store-"));
});

afterEach(async () => {
	if (tmpDir) {
		await fsp.rm(tmpDir, { recursive: true, force: true });
	}
});

describe("store", () => {
	test("校验合法与非法 provider 配置", () => {
		expect(
			validateModelsConfig({
				providers: {
					"custom.demo": {
						baseUrl: "https://api.example.com/v1",
						api: "openai-completions",
						apiKey: "sk-1234567890",
						models: [{ id: "gpt-test", contextWindow: 128000, maxTokens: 16384 }],
					},
				},
			}),
		).toEqual([]);

		const invalidErrors = validateModelsConfig({
			providers: {
				"bad/name": {
					baseUrl: "ftp://invalid",
					models: [{ id: "" }],
				},
			},
		});
		expect(invalidErrors.length).toBeGreaterThanOrEqual(3);
	});

	test("原子写入保留未知根字段、创建备份、设 600 权限并刷新注册表", async () => {
		const modelsPath = path.join(tmpDir, "models.yml");
		const initial: ModelsFileConfig = {
			providerIcons: { "custom.a": "sparkle" },
			fallbackImageCountBudget: 5,
			providers: {
				"custom.a": {
					baseUrl: "https://a.example.com/v1",
					api: "openai-completions",
					apiKey: "sk-initial-key-12345",
					authHeader: true,
					models: [{ id: "m1", input: ["text", "image"], contextWindow: 128000, maxTokens: 16384 }],
				},
			},
		};

		let refreshCalls = 0;
		const mockRegistry: OmpModelRegistry = {
			async refresh() {
				refreshCalls++;
			},
			getError: () => undefined,
			getAll: () => [{ provider: "custom.a", id: "m1" }],
		};

		const firstRes = await saveAndVerifyModels(modelsPath, initial, {
			modelRegistry: mockRegistry,
			verifyProvider: "custom.a",
		});
		expect(firstRes.backupPath).toBeUndefined();
		expect(firstRes.loadedModelCount).toBe(1);
		expect(refreshCalls).toBe(1);

		if (process.platform !== "win32") {
			const stat = await fsp.stat(modelsPath);
			expect(stat.mode & 0o777).toBe(0o600);
		}

		// 第二次写入应产生备份并保留 providerIcons
		const updated: ModelsFileConfig = {
			...initial,
			providers: {
				...initial.providers,
				"custom.b": {
					baseUrl: "http://localhost:11434/v1",
					api: "openai-completions",
					auth: "none",
					models: [{ id: "llama3" }],
				},
			},
		};
		const secondRes = await saveAndVerifyModels(modelsPath, updated, {
			modelRegistry: mockRegistry,
		});
		expect(secondRes.backupPath).toBeDefined();
		expect(fs.existsSync(secondRes.backupPath!)).toBe(true);

		const reread = await readModelsFile(modelsPath);
		expect(reread.exists).toBe(true);
		expect(reread.data.providerIcons).toEqual({ "custom.a": "sparkle" });
		expect(Object.keys(reread.data.providers ?? {})).toEqual(["custom.a", "custom.b"]);
	});

	test("当 omp ModelRegistry 报告校验失败时自动回滚原文件", async () => {
		const modelsPath = path.join(tmpDir, "models.yml");
		const original: ModelsFileConfig = {
			providers: {
				good: {
					baseUrl: "https://good.example.com/v1",
					api: "openai-completions",
					apiKey: "sk-good-123456",
					models: [{ id: "m1" }],
				},
			},
		};
		await saveAndVerifyModels(modelsPath, original);

		let failNext = true;
		const failingRegistry: OmpModelRegistry = {
			async refresh() {},
			getError: () => (failNext ? "schema mismatch in models.yml" : undefined),
		};

		const next: ModelsFileConfig = {
			providers: {
				broken: {
					baseUrl: "https://broken.example.com/v1",
					api: "openai-completions",
					apiKey: "sk-broken-123456",
					models: [{ id: "m2" }],
				},
			},
		};

		await expect(
			saveAndVerifyModels(modelsPath, next, { modelRegistry: failingRegistry }),
		).rejects.toThrow("rolled back");

		// 验证磁盘已恢复原内容
		failNext = false;
		const afterRollback = await readModelsFile(modelsPath);
		expect(Object.keys(afterRollback.data.providers ?? {})).toEqual(["good"]);
	});

	test("导入导出自动去密并识别需要补填的 key", () => {
		const exported = exportProvidersYaml({
			"custom.share": {
				baseUrl: "https://relay.example.com/v1",
				api: "openai-completions",
				apiKey: "sk-secret-key-99999",
				authHeader: true,
				models: [{ id: "gpt-x", contextWindow: 200000 }],
			},
		});
		expect(exported).not.toContain("sk-secret-key-99999");
		expect(exported).toContain("YOUR_API_KEY");

		const parsed = parseImportedProvidersYaml(exported);
		expect(parsed).toHaveLength(1);
		expect(parsed[0]!.name).toBe("custom.share");
		expect(parsed[0]!.needsApiKey).toBe(true);
		expect(parsed[0]!.config.apiKey).toBeUndefined();
	});

	test("config.yml modelRoles 读写保留其他配置项", async () => {
		const configPath = path.join(tmpDir, "config.yml");
		await fsp.writeFile(configPath, "symbolPreset: nerd\nmodelRoles:\n  default: a/b\n", "utf-8");

		await writeModelRoleToConfig(configPath, "smol", "custom.demo/fast");
		const roles = await readModelRoles(configPath);
		expect(roles).toEqual({ default: "a/b", smol: "custom.demo/fast" });

		const raw = await fsp.readFile(configPath, "utf-8");
		expect(raw).toContain("symbolPreset: nerd");
	});

	test("buildModelEntryFromProbe 不写死兜底默认值，且 resetModelMetadataToCatalog 仅清除元数据覆写", () => {
		// 仅返回 id 的普通中转模型应保持最小条目，让 omp 从内置目录继承上下文/视觉/思考配置
		expect(buildModelEntryFromProbe({ id: "deepseek/deepseek-v4.1-flash" })).toEqual({
			id: "deepseek/deepseek-v4.1-flash",
		});

		// 远端明确返回元数据时予以保留
		expect(
			buildModelEntryFromProbe({
				id: "openrouter/demo",
				contextWindow: 256000,
				maxTokens: 32000,
				input: ["text", "image"],
				reasoning: true,
			}),
		).toEqual({
			id: "openrouter/demo",
			contextWindow: 256000,
			maxTokens: 32000,
			input: ["text", "image"],
			reasoning: true,
		});

		// 重置元数据保留 id 与端点/协议覆写，清除旧版写死的 128000/16384/text
		expect(
			resetModelMetadataToCatalog({
				id: "deepseek/deepseek-v4.1-flash",
				api: "openai-completions",
				input: ["text"],
				contextWindow: 128000,
				maxTokens: 16384,
				reasoning: false,
				compat: { supportsStore: false },
			}),
		).toEqual({
			id: "deepseek/deepseek-v4.1-flash",
			api: "openai-completions",
			compat: { supportsStore: false },
		});
	});
});
