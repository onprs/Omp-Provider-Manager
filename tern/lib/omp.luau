--!strict
-- omp 只读配置扫描、模型目录查询与连通性探测（密钥仅限模块内部使用，不对外暴露）

export type ScannedProvider = {
	name: string,
	baseUrl: string?,
	api: string?,
	auth: string?,
	authHeader: boolean?,
	engineType: string?,
	discoveryType: string?,
	apiKeyRaw: string?,
	keyKind: string,
	configuredModels: number,
}

export type PublicProviderSummary = {
	name: string,
	base_url: string,
	api: string,
	key_kind: string,
	discovery: string?,
	configured_models: number,
	loaded_models: number,
}

export type OmpModelItem = {
	provider: string,
	id: string,
	name: string?,
	selector: string?,
	kind: string?,
	contextWindow: number?,
}

export type ProbeSummary = {
	ok: boolean,
	name: string,
	status: number,
	endpoint: string,
	key_kind: string,
	remote_models: number,
	error: string?,
}

local M = {}

local function trim(s: string): string
	return (string.gsub(s, "^%s*(.-)%s*$", "%1"))
end

-- 解析 YAML 标量值，正确还原单引号内 ''、双引号转义与无引号行尾注释
local function unquote_yaml(raw: string): string
	local s = trim(raw)
	if #s >= 2 then
		local first = string.sub(s, 1, 1)
		local last = string.sub(s, -1, -1)
		if first == "'" and last == "'" then
			local inner = string.sub(s, 2, -2)
			return (string.gsub(inner, "''", "'"))
		elseif first == '"' and last == '"' then
			local inner = string.sub(s, 2, -2)
			inner = (string.gsub(inner, '\\"', '"'))
			inner = (string.gsub(inner, "\\\\", "\\"))
			return inner
		end
	end
	if string.sub(s, 1, 1) ~= "!" then
		s = trim((string.gsub(s, "%s+#.*$", "")))
	end
	return s
end

local function is_env_name(raw: string): boolean
	return string.match(raw, "^[A-Z_][A-Z0-9_]*$") ~= nil
end

local function classify_key_kind(api_key_raw: string?, auth: string?): string
	if api_key_raw == nil or api_key_raw == "" then
		if auth == "none" then
			return "none"
		elseif auth == "oauth" then
			return "oauth"
		end
		return "missing"
	end
	if string.sub(api_key_raw, 1, 1) == "!" then
		return "command"
	end
	if is_env_name(api_key_raw) then
		return "env"
	end
	return "literal"
end

local function join_path(a: string, b: string): string
	local sep = if tern.runtime.os == "windows" then "\\" else "/"
	local clean_a = (string.gsub(a, "[/\\]+$", ""))
	local clean_b = (string.gsub(b, "^[/\\]+", ""))
	return clean_a .. sep .. clean_b
end

local function get_home_dir(): string?
	local home = tern.getenv("HOME")
	if home and home ~= "" then
		return home
	end
	local profile = tern.getenv("USERPROFILE")
	if profile and profile ~= "" then
		return profile
	end
	return nil
end

-- 解析当前环境对应的 omp models.yml 路径（兼容 PI_CODING_AGENT_DIR / OMP_PROFILE / XDG）
function M.resolve_models_path(): string?
	local agent_dir = tern.getenv("PI_CODING_AGENT_DIR")
	if not agent_dir or agent_dir == "" then
		local home = get_home_dir()
		if not home then
			return nil
		end
		local explicit_config_dir = tern.getenv("PI_CONFIG_DIR")
		local has_explicit_config_dir = explicit_config_dir ~= nil and explicit_config_dir ~= ""
		local config_root = if has_explicit_config_dir then explicit_config_dir :: string else join_path(home, ".omp")
		local profile = tern.getenv("OMP_PROFILE")
		if not profile or profile == "" then
			profile = tern.getenv("PI_PROFILE")
		end
		if profile and profile ~= "" then
			local xdg = tern.getenv("XDG_CONFIG_HOME")
			if tern.runtime.os ~= "windows" and not has_explicit_config_dir and xdg and xdg ~= "" then
				local xdg_profile_agent = join_path(join_path(join_path(join_path(xdg, "omp"), "profiles"), profile), "agent")
				if tern.fs.exists(xdg_profile_agent) then
					agent_dir = xdg_profile_agent
				end
			end
			if not agent_dir or agent_dir == "" then
				agent_dir = join_path(join_path(join_path(config_root, "profiles"), profile), "agent")
			end
		else
			local xdg = tern.getenv("XDG_CONFIG_HOME")
			if tern.runtime.os ~= "windows" and not has_explicit_config_dir and xdg and xdg ~= "" then
				local candidate = join_path(join_path(xdg, "omp"), "agent")
				if
					tern.fs.exists(join_path(candidate, "models.yml"))
					or tern.fs.exists(join_path(candidate, "models.yaml"))
					or tern.fs.exists(join_path(candidate, "config.yml"))
				then
					agent_dir = candidate
				end
			end
			if not agent_dir or agent_dir == "" then
				agent_dir = join_path(config_root, "agent")
			end
		end
	end

	local yml = join_path(agent_dir, "models.yml")
	if tern.fs.exists(yml) then
		return yml
	end
	local yaml = join_path(agent_dir, "models.yaml")
	if tern.fs.exists(yaml) then
		return yaml
	end
	return yml
end

-- 构造 omp 可执行命令候选列表（优先 PATH，再回退到 Tern 托管的 omp 路径）
local function omp_candidates(): { string }
	local list: { string } = { "omp" }
	local home = get_home_dir()
	if tern.runtime.os == "windows" then
		local local_app = tern.getenv("LOCALAPPDATA")
		if local_app and local_app ~= "" then
			table.insert(list, join_path(local_app, "tern\\omp\\bin\\omp.exe"))
		end
	elseif home then
		table.insert(list, join_path(home, ".local/share/tern/omp/bin/omp"))
	end
	return list
end

-- 运行 omp 子命令，失败时按候选路径回退（传入 initial_cx 以便同步启动失败时仍可 toast）
function M.run_omp(
	args: { string },
	timeout_ms: number?,
	cb: (result: ProcessResult?, err: string?, cx: WindowCx?) -> (),
	initial_cx: WindowCx?
)
	local bins = omp_candidates()
	local idx = 1

	local function try_next()
		local bin = bins[idx]
		if not bin then
			cb(nil, "omp executable not found in PATH or Tern managed directory", initial_cx)
			return
		end
		local argv: { string } = { bin }
		for _, a in ipairs(args) do
			table.insert(argv, a)
		end
		local ok, start_err = pcall(tern.process.run, argv, { timeout_ms = timeout_ms or 15000 }, function(res: ProcessResult, cx: WindowCx?)
			cb(res, nil, cx)
		end)
		if not ok then
			idx += 1
			if bins[idx] then
				try_next()
			else
				cb(nil, tostring(start_err), initial_cx)
			end
		end
	end

	try_next()
end

-- 只读扫描 models.yml 中的 providers 段（无需外部 YAML 依赖）
function M.scan_models_file(models_path: string?): ({ ScannedProvider }, string?)
	local target = models_path or M.resolve_models_path()
	if not target or not tern.fs.exists(target) then
		return {}, nil
	end

	local ok, content = pcall(tern.fs.read, target)
	if not ok or type(content) ~= "string" then
		return {}, "Failed to read " .. target
	end

	local providers: { ScannedProvider } = {}
	local in_providers = false
	local provider_indent: number? = nil
	local field_indent: number? = nil
	local current: ScannedProvider? = nil
	local section: string? = nil

	for raw_line in string.gmatch(content .. "\n", "([^\r\n]*)\r?\n") do
		local stripped = trim(raw_line)
		if stripped == "" or string.sub(stripped, 1, 1) == "#" then
			continue
		end
		local spaces = string.match(raw_line, "^(%s*)") or ""
		local indent = #spaces

		if indent == 0 then
			if string.match(stripped, "^providers:%s*$") or string.match(stripped, "^providers:%s+#") then
				in_providers = true
				provider_indent = nil
				field_indent = nil
				current = nil
				section = nil
			else
				in_providers = false
				field_indent = nil
				current = nil
				section = nil
			end
			continue
		end

		if not in_providers then
			continue
		end

		if provider_indent == nil then
			provider_indent = indent
		end

		if indent == provider_indent then
			local pname = string.match(stripped, "^([^:#]+):%s*$") or string.match(stripped, "^([^:#]+):%s+#")
			if pname then
				local cleaned_name = unquote_yaml(pname)
				local item: ScannedProvider = {
					name = cleaned_name,
					keyKind = "missing",
					configuredModels = 0,
				}
				table.insert(providers, item)
				current = item
				field_indent = nil
				section = nil
			end
			continue
		end

		if current ~= nil and provider_indent ~= nil and indent > provider_indent then
			if field_indent == nil and string.sub(stripped, 1, 1) ~= "-" then
				field_indent = indent
			end
			if field_indent ~= nil and indent == field_indent then
				section = nil
				local k, v = string.match(stripped, "^([%w_%-]+):%s*(.*)$")
				if k then
					local val = unquote_yaml(v or "")
					if k == "baseUrl" then
						current.baseUrl = val
					elseif k == "api" then
						current.api = val
					elseif k == "auth" then
						current.auth = val
					elseif k == "type" then
						current.engineType = val
					elseif k == "authHeader" then
						current.authHeader = (val == "true")
					elseif k == "apiKey" then
						current.apiKeyRaw = val
					elseif k == "models" or k == "discovery" or k == "compat" or k == "headers" then
						section = k
					end
				end
			elseif section == "models" then
				if string.match(stripped, "^%-%s+id:%s*.+") then
					current.configuredModels += 1
				end
			elseif section == "discovery" then
				local dk, dv = string.match(stripped, "^([%w_%-]+):%s*(.*)$")
				if dk == "type" and dv and dv ~= "" then
					current.discoveryType = unquote_yaml(dv)
				end
			end
		end
	end

	for _, item in ipairs(providers) do
		item.keyKind = classify_key_kind(item.apiKeyRaw, item.auth)
	end

	return providers, nil
end

-- 查询 omp models --json 返回的权威模型列表
function M.fetch_omp_models(
	cb: (models: { OmpModelItem }?, counts: { [string]: number }?, err: string?, cx: WindowCx?) -> (),
	initial_cx: WindowCx?
)
	M.run_omp({ "models", "--json" }, 15000, function(res, run_err, cx)
		if run_err or not res then
			cb(nil, nil, run_err or "Failed to run omp models", cx)
			return
		end
		if res.status ~= 0 then
			local detail = trim(res.stderr ~= "" and res.stderr or res.stdout)
			cb(nil, nil, "omp models exited with status " .. tostring(res.status) .. (detail ~= "" and (": " .. detail) or ""), cx)
			return
		end
		local ok, decoded = pcall(tern.json.decode, res.stdout)
		if not ok or type(decoded) ~= "table" then
			cb(nil, nil, "Invalid JSON from omp models", cx)
			return
		end
		local raw_models = (decoded :: any).models
		if type(raw_models) ~= "table" then
			cb({}, {}, nil, cx)
			return
		end

		local list: { OmpModelItem } = {}
		local counts: { [string]: number } = {}
		for _, m in ipairs(raw_models) do
			if type(m) == "table" and type(m.provider) == "string" and type(m.id) == "string" then
				table.insert(list, {
					provider = m.provider,
					id = m.id,
					name = if type(m.name) == "string" then m.name else nil,
					selector = if type(m.selector) == "string" then m.selector else (m.provider .. "/" .. m.id),
					kind = if type(m.kind) == "string" then m.kind else nil,
					contextWindow = if type(m.contextWindow) == "number" then m.contextWindow else nil,
				})
				counts[m.provider] = (counts[m.provider] or 0) + 1
			end
		end

		cb(list, counts, nil, cx)
	end, initial_cx)
end

-- 脱敏替换错误文本中可能出现的密钥
local function scrub_secret(text: string, secret: string?): string
	if not secret or #secret < 6 then
		return text
	end
	local escaped = (string.gsub(secret, "([%(%)%.%%%+%-%*%?%[%]%^%$])", "%%%1"))
	return (string.gsub(text, escaped, "<redacted>"))
end

-- 内部解析密钥（仅用于连通性探测，绝不返回给调用方或 Carly）
local function resolve_key_internal(
	entry: ScannedProvider,
	cb: (ok: boolean, secret: string?, err: string?, cx: WindowCx?) -> (),
	initial_cx: WindowCx?
)
	if entry.keyKind == "none" or entry.keyKind == "oauth" then
		cb(true, nil, nil, initial_cx)
		return
	end
	if entry.keyKind == "missing" or not entry.apiKeyRaw then
		cb(false, nil, "No apiKey configured", initial_cx)
		return
	end
	if entry.keyKind == "literal" then
		cb(true, entry.apiKeyRaw, nil, initial_cx)
		return
	end
	if entry.keyKind == "env" then
		local v = tern.getenv(entry.apiKeyRaw)
		if v and trim(v) ~= "" then
			cb(true, trim(v), nil, initial_cx)
		else
			cb(false, nil, "Environment variable " .. entry.apiKeyRaw .. " is unset", initial_cx)
		end
		return
	end
	if entry.keyKind == "command" then
		local cmd = trim(string.sub(entry.apiKeyRaw, 2))
		if cmd == "" then
			cb(false, nil, "Command secret is empty", initial_cx)
			return
		end
		local argv = if tern.runtime.os == "windows"
			then { "cmd.exe", "/d", "/s", "/c", cmd }
			else { "/bin/sh", "-c", cmd }
		local ok, err = pcall(tern.process.run, argv, { timeout_ms = 10000 }, function(res: ProcessResult, cx: WindowCx?)
			if res.status ~= 0 then
				cb(false, nil, "Command secret exited with status " .. tostring(res.status), cx)
				return
			end
			local out = trim(res.stdout)
			if out == "" then
				cb(false, nil, "Command secret returned empty output", cx)
				return
			end
			cb(true, out, nil, cx)
		end)
		if not ok then
			cb(false, nil, "Failed to run command secret: " .. tostring(err), initial_cx)
		end
		return
	end
	cb(false, nil, "Unsupported apiKey format", initial_cx)
end

local function count_remote_models(body: string): number
	local ok, decoded = pcall(tern.json.decode, body)
	if not ok or type(decoded) ~= "table" then
		return 0
	end
	local obj = decoded :: any
	if type(obj.data) == "table" then
		return #obj.data
	end
	if type(obj.models) == "table" then
		return #obj.models
	end
	return #obj
end

-- 使用 tern.fetch 探测单个自定义 provider 连通性，返回严格脱敏的摘要
function M.probe_provider(
	entry: ScannedProvider,
	cb: (summary: ProbeSummary, cx: WindowCx?) -> (),
	initial_cx: WindowCx?
)
	local base = trim(entry.baseUrl or "")
	base = (string.gsub(base, "/+$", ""))
	if base == "" then
		cb({
			ok = false,
			name = entry.name,
			status = 0,
			endpoint = "",
			key_kind = entry.keyKind,
			remote_models = 0,
			error = "Provider has no baseUrl",
		}, initial_cx)
		return
	end

	resolve_key_internal(entry, function(key_ok, secret, key_err, _cx)
		if not key_ok then
			cb({
				ok = false,
				name = entry.name,
				status = 0,
				endpoint = base,
				key_kind = entry.keyKind,
				remote_models = 0,
				error = key_err or "Failed to resolve API key",
			}, _cx)
			return
		end

		local api = string.lower(entry.api or "")
		local engine_type = string.lower(entry.engineType or "")
		local discovery_type = string.lower(entry.discoveryType or "")

		type ProbeTarget = { url: string, headers: { [string]: string } }
		local targets: { ProbeTarget } = {}

		local function make_bearer_headers(): { [string]: string }
			local h: { [string]: string } = { Accept = "application/json" }
			if secret and entry.authHeader ~= false then
				h["Authorization"] = "Bearer " .. secret
			end
			return h
		end

		if api == "anthropic-messages" then
			local h: { [string]: string } = {
				Accept = "application/json",
				["anthropic-version"] = "2023-06-01",
			}
			if secret then
				h["x-api-key"] = secret
				if entry.authHeader then
					h["Authorization"] = "Bearer " .. secret
				end
			end
			if string.match(base, "/v1$") then
				table.insert(targets, { url = base .. "/models", headers = h })
			else
				table.insert(targets, { url = base .. "/v1/models", headers = h })
				table.insert(targets, { url = base .. "/models", headers = h })
			end
		elseif api == "google-generative-ai" then
			local gemini_headers: { [string]: string } = { Accept = "application/json" }
			if secret then
				gemini_headers["x-goog-api-key"] = secret
				if entry.authHeader then
					gemini_headers["Authorization"] = "Bearer " .. secret
				end
			end
			local openai_target: ProbeTarget = { url = base .. "/models", headers = make_bearer_headers() }
			local gemini_target: ProbeTarget = { url = base .. "/models", headers = gemini_headers }
			if discovery_type == "openai-models-list" then
				table.insert(targets, openai_target)
				table.insert(targets, gemini_target)
			else
				table.insert(targets, gemini_target)
				if not string.match(string.lower(base), "/v1beta/?$") then
					table.insert(targets, { url = base .. "/v1beta/models", headers = gemini_headers })
				end
				table.insert(targets, openai_target)
			end
		elseif engine_type == "ollama" or discovery_type == "ollama" then
			table.insert(targets, { url = base .. "/models", headers = make_bearer_headers() })
			local origin = string.match(base, "^(https?://[^/]+)")
			if origin then
				table.insert(targets, { url = origin .. "/api/tags", headers = { Accept = "application/json" } })
			end
		else
			local primary_headers = make_bearer_headers()
			table.insert(targets, { url = base .. "/models", headers = primary_headers })
			if not string.match(string.lower(base), "/v%d+") then
				table.insert(targets, { url = base .. "/v1/models", headers = primary_headers })
			end
		end

		local idx = 1
		local last_summary: ProbeSummary? = nil

		local function try_target(cur_cx: WindowCx?)
			local target = targets[idx]
			if not target then
				cb(
					last_summary
						or {
							ok = false,
							name = entry.name,
							status = 0,
							endpoint = base,
							key_kind = entry.keyKind,
							remote_models = 0,
							error = "No probe endpoint available",
						},
					cur_cx
				)
				return
			end

			local fetch_ok, fetch_err = pcall(tern.fetch, target.url, {
				method = "GET",
				headers = target.headers,
				timeout_ms = 12000,
			}, function(res: FetchResult, cx: WindowCx?)
				if res.error and res.error ~= "" then
					last_summary = {
						ok = false,
						name = entry.name,
						status = res.status,
						endpoint = target.url,
						key_kind = entry.keyKind,
						remote_models = 0,
						error = scrub_secret(res.error, secret),
					}
					idx += 1
					try_target(cx)
					return
				end
				if res.status < 200 or res.status >= 300 then
					last_summary = {
						ok = false,
						name = entry.name,
						status = res.status,
						endpoint = target.url,
						key_kind = entry.keyKind,
						remote_models = 0,
						error = "HTTP " .. tostring(res.status),
					}
					if res.status == 401 or res.status == 403 then
						cb(last_summary, cx)
						return
					end
					idx += 1
					try_target(cx)
					return
				end
				cb({
					ok = true,
					name = entry.name,
					status = res.status,
					endpoint = target.url,
					key_kind = entry.keyKind,
					remote_models = count_remote_models(res.body),
					error = nil,
				}, cx)
			end)

			if not fetch_ok then
				last_summary = {
					ok = false,
					name = entry.name,
					status = 0,
					endpoint = target.url,
					key_kind = entry.keyKind,
					remote_models = 0,
					error = scrub_secret(tostring(fetch_err), secret),
				}
				idx += 1
				try_target(cur_cx)
			end
		end

		try_target(_cx)
	end, initial_cx)
end

-- 将扫描到的自定义 provider 转为不含密钥的公开结构
function M.to_public_summaries(scanned: { ScannedProvider }, loaded_counts: { [string]: number }?): { PublicProviderSummary }
	local out: { PublicProviderSummary } = {}
	local counts = loaded_counts or {}
	for _, item in ipairs(scanned) do
		table.insert(out, {
			name = item.name,
			base_url = item.baseUrl or "",
			api = item.api or "per-model",
			key_kind = item.keyKind,
			discovery = item.discoveryType,
			configured_models = item.configuredModels,
			loaded_models = counts[item.name] or 0,
		})
	end
	return out
end

return M
