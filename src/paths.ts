// 跨平台解析 omp 的 agent 目录、models.yml、config.yml 与备份目录

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { OmpCommandContext } from "./types.ts";

export interface PathResolveOptions {
	ctx?: Pick<OmpCommandContext, "modelRegistry">;
	env?: Record<string, string | undefined>;
	homeDir?: string;
	platform?: NodeJS.Platform;
	existsSync?: (target: string) => boolean;
}

export function resolveAgentDir(options: PathResolveOptions = {}): string {
	const env = options.env ?? process.env;
	const homeDir = options.homeDir ?? os.homedir();
	const platform = options.platform ?? process.platform;
	const exists = options.existsSync ?? fs.existsSync;

	// 1. 优先从 omp 当前会话的 ModelRegistry 实例获取真实路径（兼容 --profile 与所有覆写）
	const mirrorPath = options.ctx?.modelRegistry?.mirrorInputs?.()?.modelsPath;
	if (mirrorPath && mirrorPath.trim()) {
		return path.dirname(mirrorPath);
	}
	const modelsDbPath = options.ctx?.modelRegistry?.modelsDbPath;
	if (modelsDbPath && modelsDbPath.trim()) {
		return path.dirname(modelsDbPath);
	}

	// 2. 显式环境变量 PI_CODING_AGENT_DIR
	const explicitAgentDir = env.PI_CODING_AGENT_DIR?.trim();
	if (explicitAgentDir) {
		return path.resolve(explicitAgentDir);
	}

	// 3. Profile 隔离目录（OMP_PROFILE / PI_PROFILE）
	const configRoot = env.PI_CONFIG_DIR?.trim()
		? path.resolve(env.PI_CONFIG_DIR.trim())
		: path.join(homeDir, ".omp");

	const profileName = (env.OMP_PROFILE ?? env.PI_PROFILE)?.trim();
	if (profileName) {
		if (platform !== "win32" && !env.PI_CONFIG_DIR?.trim() && env.XDG_CONFIG_HOME?.trim()) {
			const xdgProfileAgent = path.join(
				path.resolve(env.XDG_CONFIG_HOME.trim()),
				"omp",
				"profiles",
				profileName,
				"agent",
			);
			if (exists(xdgProfileAgent)) {
				return xdgProfileAgent;
			}
		}
		return path.join(configRoot, "profiles", profileName, "agent");
	}

	// 4. 非 Windows 环境且已启用 XDG 配置目录时优先沿用 XDG
	if (platform !== "win32" && !env.PI_CONFIG_DIR?.trim() && env.XDG_CONFIG_HOME?.trim()) {
		const xdgAgent = path.join(path.resolve(env.XDG_CONFIG_HOME.trim()), "omp", "agent");
		if (
			exists(path.join(xdgAgent, "models.yml")) ||
			exists(path.join(xdgAgent, "models.yaml")) ||
			exists(path.join(xdgAgent, "config.yml"))
		) {
			return xdgAgent;
		}
	}

	// 5. 默认 ~/.omp/agent
	return path.join(configRoot, "agent");
}

export function resolveModelsPath(options: PathResolveOptions = {}): string {
	const mirrorPath = options.ctx?.modelRegistry?.mirrorInputs?.()?.modelsPath;
	if (mirrorPath && mirrorPath.trim()) {
		return mirrorPath;
	}
	const exists = options.existsSync ?? fs.existsSync;
	const agentDir = resolveAgentDir(options);
	const ymlPath = path.join(agentDir, "models.yml");
	const yamlPath = path.join(agentDir, "models.yaml");
	if (!exists(ymlPath) && exists(yamlPath)) {
		return yamlPath;
	}
	return ymlPath;
}

export function resolveConfigPath(options: PathResolveOptions = {}): string {
	const exists = options.existsSync ?? fs.existsSync;
	const agentDir = resolveAgentDir(options);
	const ymlPath = path.join(agentDir, "config.yml");
	const yamlPath = path.join(agentDir, "config.yaml");
	if (!exists(ymlPath) && exists(yamlPath)) {
		return yamlPath;
	}
	return ymlPath;
}

export function resolveBackupsDir(filePath: string): string {
	const base = path.basename(filePath, path.extname(filePath));
	return path.join(path.dirname(filePath), "backups", base);
}
