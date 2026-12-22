import { describe, expect, test } from "bun:test";
import * as path from "node:path";
import {
	resolveAgentDir,
	resolveBackupsDir,
	resolveConfigPath,
	resolveModelsPath,
} from "../src/paths.ts";

describe("paths", () => {
	test("优先使用 modelRegistry.mirrorInputs().modelsPath", () => {
		const modelsPath = resolveModelsPath({
			ctx: {
				modelRegistry: {
					mirrorInputs: () => ({ modelsPath: "/tmp/profile-a/agent/models.yml" }),
				},
			},
			env: { PI_CODING_AGENT_DIR: "/ignored/dir" },
		});
		expect(modelsPath).toBe("/tmp/profile-a/agent/models.yml");
		expect(
			resolveAgentDir({
				ctx: {
					modelRegistry: {
						mirrorInputs: () => ({ modelsPath: "/tmp/profile-a/agent/models.yml" }),
					},
				},
			}),
		).toBe("/tmp/profile-a/agent");
	});

	test("次优使用 modelRegistry.modelsDbPath 推导目录", () => {
		const agentDir = resolveAgentDir({
			ctx: {
				modelRegistry: {
					modelsDbPath: "/tmp/profile-b/agent/models.db",
				},
			},
		});
		expect(agentDir).toBe("/tmp/profile-b/agent");
	});

	test("支持 PI_CODING_AGENT_DIR 与 OMP_PROFILE 隔离", () => {
		expect(
			resolveAgentDir({
				env: { PI_CODING_AGENT_DIR: "/custom/agent" },
				homeDir: "/home/user",
			}),
		).toBe(path.resolve("/custom/agent"));

		expect(
			resolveAgentDir({
				env: { OMP_PROFILE: "work" },
				homeDir: "/home/user",
				platform: "linux",
				existsSync: () => false,
			}),
		).toBe(path.join("/home/user", ".omp", "profiles", "work", "agent"));

		expect(
			resolveAgentDir({
				env: {
					PI_CONFIG_DIR: "/explicit/omp-cfg",
					XDG_CONFIG_HOME: "/xdg/config",
					OMP_PROFILE: "work",
				},
				homeDir: "/home/user",
				platform: "linux",
				existsSync: () => true,
			}),
		).toBe(path.join(path.resolve("/explicit/omp-cfg"), "profiles", "work", "agent"));
	});

	test("支持已存在的 .yaml 扩展名并生成 backups 目录", () => {
		const modelsPath = resolveModelsPath({
			env: {},
			homeDir: "/home/user",
			platform: "linux",
			existsSync: (p) => p.endsWith("models.yaml"),
		});
		expect(modelsPath).toBe(path.join("/home/user", ".omp", "agent", "models.yaml"));

		const configPath = resolveConfigPath({
			env: {},
			homeDir: "/home/user",
			platform: "linux",
			existsSync: () => false,
		});
		expect(configPath).toBe(path.join("/home/user", ".omp", "agent", "config.yml"));

		expect(resolveBackupsDir(modelsPath)).toBe(
			path.join("/home/user", ".omp", "agent", "backups", "models"),
		);
	});
});
