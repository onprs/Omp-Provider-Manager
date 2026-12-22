# 开发与维护指南

本文档面向项目维护者，说明本地调试、测试与发布检查流程。

## 目录结构

```text
Omp-Provider-Manager/
├── package.json        # omp 插件清单（声明 omp.extensions）
├── src/                # omp 扩展 TypeScript 源码（零外部运行时依赖）
├── test/               # Bun 单元测试（使用临时目录，不触碰真实配置）
└── tern/               # Tern 窗口侧 Luau 联动插件与无头测试场景
```

## 本地开发链接

- 链接 `omp` 扩展：
  ```bash
  omp plugin link .
  ```
- 链接 `tern` 插件（保存即热重载）：
  ```bash
  tern plugin link ./tern
  ```
- 生成 Tern Luau 类型声明（供 `luau-lsp` 使用，已在 `.gitignore` 中忽略）：
  ```bash
  tern plugin types ./tern
  ```

## 运行测试

### 1. omp 扩展单元测试

若本机已安装 `bun`，直接运行 `bun test`；否则可复用 `omp` 内嵌的 Bun 运行时：

```bash
BUN_BE_BUN=1 omp test
```

### 2. omp 真实加载验证（隔离目录）

```bash
TMP_AGENT=$(mktemp -d)
PI_CODING_AGENT_DIR="$TMP_AGENT" omp --no-session --no-extensions -e ./src/index.ts
rm -rf "$TMP_AGENT"
```

### 3. Tern 插件无头场景测试

```bash
tern plugin test ./tern --out ./tern/shots
```

查看详细插件日志时可设置 `STENCIL_LOG=warn,tern::plugin=debug`。
