import { describe, expect, test } from "bun:test";
import {
	describeProviderIcon,
	hasBuiltInTernLogo,
	inferProviderIcon,
	normalizeIconValue,
} from "../src/icons.ts";
import {
	autoMatchProviderIcons,
	exportProvidersYaml,
	parseImportedProvidersYaml,
	renameProviderIcon,
	withProviderIcon,
} from "../src/store.ts";

describe("icons", () => {
	test("按最早出现位置与最长匹配优先推断自定义中转名称图标", () => {
		expect(
			inferProviderIcon("Codex-RelayApi", {
				baseUrl: "https://relay.example.com/v1",
				api: "openai-responses",
			}),
		).toBe("provider:openai-codex");

		// 即使后缀包含另一个品牌词（Codex），主品牌词优先匹配
		expect(
			inferProviderIcon("CommandCode-RelayCodexApi", {
				baseUrl: "https://relay.example.com/v1",
				api: "openai-completions",
			}),
		).toBe("provider:commandcode");

		expect(
			inferProviderIcon("OpenCode-RelayCodexApi", {
				baseUrl: "https://relay.example.com/v1",
				api: "openai-completions",
			}),
		).toBe("provider:opencode");

		expect(
			inferProviderIcon("GLM-RelayCodexApi", {
				baseUrl: "https://relay.example.com/v1",
				api: "openai-completions",
			}),
		).toBe("provider:zai");

		expect(
			inferProviderIcon("Gemini-RelayCodexApi", {
				baseUrl: "https://relay.example.com/v1",
				api: "google-generative-ai",
			}),
		).toBe("provider:gemini");

		expect(hasBuiltInTernLogo("Deepseek")).toBe(true);
		expect(hasBuiltInTernLogo("Codex-RelayApi")).toBe(false);
	});

	test("无品牌名时按 baseUrl、模型前缀与协议回退推断", () => {
		expect(
			inferProviderIcon("my-gateway", {
				baseUrl: "https://openrouter.ai/api/v1",
				api: "openai-completions",
			}),
		).toBe("provider:openrouter");

		expect(
			inferProviderIcon("corp-llm", {
				baseUrl: "https://internal.corp.local/v1",
				api: "openai-completions",
				models: [{ id: "claude-sonnet-4" }, { id: "claude-opus-4" }],
			}),
		).toBe("provider:anthropic");

		expect(
			inferProviderIcon("corp-fallback", {
				baseUrl: "https://internal.corp.local/v1",
				api: "anthropic-messages",
			}),
		).toBe("provider:anthropic");
	});

	test("normalizeIconValue 规范化品牌简写、通用图标与图片路径", () => {
		expect(normalizeIconValue("openai")).toBe("provider:openai");
		expect(normalizeIconValue("provider-deepseek")).toBe("provider:deepseek");
		expect(normalizeIconValue("provider:Anthropic")).toBe("provider:anthropic");
		expect(normalizeIconValue("CPU")).toBe("cpu");
		expect(normalizeIconValue("~/icons/custom.png")).toBe("~/icons/custom.png");
		expect(describeProviderIcon("Deepseek", undefined)).toBe("auto (provider:deepseek)");
		expect(describeProviderIcon("my-relay", undefined)).toBe("default (initials)");
		expect(describeProviderIcon("my-relay", "provider:openai")).toBe("provider:openai");
	});

	test("autoMatchProviderIcons、重命名迁移、删除清理与导入导出联动", () => {
		const initial = {
			providers: {
				Deepseek: {
					baseUrl: "https://api.deepseek.com",
					api: "openai-completions",
					apiKey: "sk-123456789",
				},
				"CommandCode-RelayCodexApi": {
					baseUrl: "https://relay.example.com/v1",
					api: "openai-completions",
					apiKey: "sk-123456789",
				},
				"my-custom": {
					baseUrl: "https://relay.example.com/v1",
					api: "anthropic-messages",
					apiKey: "sk-123456789",
				},
			},
			providerIcons: {
				"my-custom": "cpu",
			},
		};

		const { nextData, updated } = autoMatchProviderIcons(initial);
		// Deepseek 命中内置 Logo 不必重复写入；my-custom 已有自定义图标不被覆盖
		expect(updated).toEqual({
			"CommandCode-RelayCodexApi": "provider:commandcode",
		});
		expect(nextData.providerIcons).toEqual({
			"my-custom": "cpu",
			"CommandCode-RelayCodexApi": "provider:commandcode",
		});

		const renamed = renameProviderIcon(nextData, "CommandCode-RelayCodexApi", "cmd-new");
		expect(renamed.providerIcons?.["cmd-new"]).toBe("provider:commandcode");
		expect(renamed.providerIcons?.["CommandCode-RelayCodexApi"]).toBeUndefined();

		const cleaned = withProviderIcon(withProviderIcon(renamed, "cmd-new", undefined), "my-custom", undefined);
		expect(cleaned.providerIcons).toBeUndefined();

		// 导出保留内置图标名、过滤本地图片路径，导入可还原
		const exported = exportProvidersYaml(
			{
				"cmd-new": initial.providers["CommandCode-RelayCodexApi"]!,
				"img-provider": initial.providers["my-custom"]!,
			},
			{
				"cmd-new": "provider:commandcode",
				"img-provider": "~/local-logo.png",
			},
		);
		expect(exported).toContain("provider:commandcode");
		expect(exported).not.toContain("local-logo.png");

		const imported = parseImportedProvidersYaml(exported);
		const cmdEntry = imported.find((e) => e.name === "cmd-new");
		const imgEntry = imported.find((e) => e.name === "img-provider");
		expect(cmdEntry?.icon).toBe("provider:commandcode");
		expect(imgEntry?.icon).toBeUndefined();
	});
});
