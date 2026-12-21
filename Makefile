## 依赖Claude Code，自动生成 commit message 并提交到远程仓库
.PHONY: up
## up: 自动生成commit message并推送 [tool|t=claude|codex] [model|m=模型名]
up:
	@set -e; \
	if git diff --quiet HEAD && git diff --cached --quiet && [ -z "$$(git ls-files --others --exclude-standard)" ]; then \
		if git diff --quiet HEAD origin/$$(git branch --show-current) 2>/dev/null; then \
			echo "No changes to commit and nothing to push"; \
		else \
			echo "No local changes, pushing unpushed commits..."; \
			git push origin $$(git branch --show-current); \
		fi; \
		exit 0; \
	fi; \
	AI_TOOL="$(strip $(or $(tool),$(t),claude))"; \
	AI_MODEL="$(strip $(or $(model),$(m)))"; \
	if [ "$$AI_TOOL" = "claude" ] && [ -z "$$AI_MODEL" ]; then \
		AI_MODEL="haiku"; \
	fi; \
	if [ "$$AI_TOOL" = "codex" ] && [ -z "$$AI_MODEL" ]; then \
		AI_MODEL="gpt-5.4"; \
	fi; \
	case "$$AI_TOOL" in \
		claude|codex) ;; \
		*) echo "Error: Unsupported AI tool '$$AI_TOOL'. Supported tools: claude, codex"; exit 1 ;; \
	esac; \
	command -v "$$AI_TOOL" >/dev/null 2>&1 || { echo "Error: '$$AI_TOOL' command not found"; exit 1; }; \
	if git status --porcelain -- docs/ blog/ | grep -q .; then \
		LEXICON_MODEL_ARG=""; \
		if [ "$$AI_TOOL" = "codex" ] || [ -n "$(strip $(or $(model),$(m)))" ]; then \
			LEXICON_MODEL_ARG="--model $$AI_MODEL"; \
		fi; \
		node scripts/sync-search-lexicon.js --ai --tool "$$AI_TOOL" $$LEXICON_MODEL_ARG --best-effort; \
	fi; \
	git add -A; \
	PROMPT="Analyze the git diff above and generate a concise commit message (single line, max 72 chars, lowercase, no quotes). Output only the commit message itself, nothing else."; \
	generate_input() { \
		git diff --cached --stat; \
		echo "---"; \
		git diff --cached | head -2000; \
	}; \
	echo "Analyzing changes and generating commit message via AI (tool: $$AI_TOOL, model: $${AI_MODEL:-default})..."; \
	case "$$AI_TOOL" in \
		claude) \
			if [ -n "$$AI_MODEL" ]; then \
				MSG=$$(generate_input | claude -p "$$PROMPT" --model "$$AI_MODEL") || { echo "Error: Claude command failed"; exit 1; }; \
			else \
				MSG=$$(generate_input | claude -p "$$PROMPT") || { echo "Error: Claude command failed"; exit 1; }; \
			fi; \
			;; \
		codex) \
			TMP_FILE=$$(mktemp); \
			ERR_FILE=$$(mktemp); \
			trap 'rm -f "$$TMP_FILE" "$$ERR_FILE"' EXIT; \
			if [ -n "$$AI_MODEL" ]; then \
				generate_input | codex exec --sandbox read-only --color never --model "$$AI_MODEL" -o "$$TMP_FILE" "$$PROMPT" >/dev/null 2>"$$ERR_FILE" || { echo "Error: Codex command failed"; tail -20 "$$ERR_FILE"; rm -f "$$TMP_FILE" "$$ERR_FILE"; exit 1; }; \
			else \
				generate_input | codex exec --sandbox read-only --color never -o "$$TMP_FILE" "$$PROMPT" >/dev/null 2>"$$ERR_FILE" || { echo "Error: Codex command failed"; tail -20 "$$ERR_FILE"; rm -f "$$TMP_FILE" "$$ERR_FILE"; exit 1; }; \
			fi; \
			MSG=$$(cat "$$TMP_FILE"); \
			rm -f "$$TMP_FILE" "$$ERR_FILE"; \
			trap - EXIT; \
			;; \
	esac; \
	COMMIT_MSG=$$(echo "$$MSG" | tail -1); \
	if [ -z "$$COMMIT_MSG" ]; then \
		echo "Error: Failed to generate commit message"; \
		exit 1; \
	fi; \
	echo "Commit: $$COMMIT_MSG"; \
	git commit -m "$$COMMIT_MSG" && \
	git push origin $$(git branch --show-current)

## dev: 后台启动 Docusaurus 开发服务；已运行则先停再起，不打开浏览器 [DEV_PORT=3000]
DEV_PORT ?= 3000

.PHONY: dev
dev:
	@DEV_PORT=$(DEV_PORT) bash scripts/dev-server.sh start

## stop: 停止 Docusaurus 开发服务 [DEV_PORT=3000]
.PHONY: stop
stop:
	@DEV_PORT=$(DEV_PORT) bash scripts/dev-server.sh stop

.PHONY: sync-search
## sync-search: 由 AI 自动维护搜索词库配置（扫描未收录双语同义词候选并写入 search-lexicon.json）[tool|t=claude|codex] [model|m=模型名]
sync-search:
	@AI_TOOL="$(strip $(or $(tool),$(t),claude))"; \
	AI_MODEL="$(strip $(or $(model),$(m)))"; \
	if [ "$$AI_TOOL" = "codex" ] && [ -z "$$AI_MODEL" ]; then \
		AI_MODEL="gpt-5.4"; \
	fi; \
	if [ -n "$$AI_MODEL" ]; then \
		node scripts/sync-search-lexicon.js --ai --tool "$$AI_TOOL" --model "$$AI_MODEL"; \
	else \
		node scripts/sync-search-lexicon.js --ai --tool "$$AI_TOOL"; \
	fi

.PHONY: build
build:
	yarn run build

.PHONY: verify-ai
verify-ai:
	node scripts/verify-ai-assets.js

## image: 将 docs 和 blog 中被引用的本地静态图片（PNG/JPG/JPEG）转换为 WebP，保留 GIF 动图，并更新引用、删除原图 [IMAGE_FLAGS=--dry-run] [WEBP_LOSSLESS=1|0] [WEBP_QUALITY=1-100]
# 默认使用无损 WebP，避免降低图片质量；只有 WEBP_LOSSLESS=0 时 WEBP_QUALITY 才用于有损压缩。
WEBP_LOSSLESS ?= 1
WEBP_QUALITY ?= 100

.PHONY: image
image:
	WEBP_LOSSLESS=$(WEBP_LOSSLESS) WEBP_QUALITY=$(WEBP_QUALITY) node scripts/docs-images-to-webp.js $(IMAGE_FLAGS)
