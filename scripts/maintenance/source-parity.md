# 发布后源码核对

从已核对的 `caoshuang` 合并提交生成发布目录。`validate.py` 的 `HEAD` 必须固定为完整的合并 SHA，本地必须已有该 Git 对象。在新目录执行 `python3 -B scripts/maintenance/prepare-build-space.py "$NEW_RELEASE_DIR"`，然后执行 `validate.py before` 并核对远端分支。不要对历史目录执行适配器。

适配器用 `git archive` 读取该提交，生成 `maintenance/source-parity.json`，把清单和 `maintenance/source_parity.py` 纳入 `tools.sha256`。上传时包含整个 `maintenance/`。`post.sh` 在原有验收末尾检查两台应用容器健康状态、发布目录记录的镜像 ID 和线上文件。只有 `post.sh` 返回 0 且其他业务验收通过后才登记成功、轮换三版。出现 `unexpected` 时保留现场，比对协作者增量后重新合并。检查工具不会修改文件或回滚。

要在服务器发布目录复核已包含清单的版本，可以执行以下命令。严格模式也会将已知差异视为失败。

```sh
sha256sum --quiet -c tools.sha256
python3 -B maintenance/source_parity.py maintenance/source-parity.json --strict
```

## 核对范围

- 对 `src`、`lib`、`standards`、`skills`、`messages`、`public`、`scripts`、`prisma`、`config` 及构建、Compose、锁文件逐项比较 SHA-256。额外、缺失、不同内容和意外链接都会报告。Git 工作区未提交内容不会进入清单。
- 运维工具、维护页面和发布钩子按安装路径核对。钩子包含当前发布的 `accept` 行。生成器、自测、说明文件由发布端使用。线上检查器及清单由工具校验文件保护。
- 不读取 `.env*`、数据卷、日志、私有服务配置及两份已知私有备份的内容。`tests`、`docs`、开发工具和其他未列出的仓库根路径不属于生产构建清单。新增私有配置路径需要单独审查。应用容器的 Worker、BUILD_ID、运行配置、静态资源和业务快照仍由原发布检查负责。
- `known` 仅允许测试命令或 JSON 格式差异，以及已固定哈希的旧 API 静态检查脚本、浏览器 CDP 辅助脚本和历史迁移映射。`scripts/frameos-cdp.mjs` 由 `.gitignore` 排除，未在构建或定时入口找到引用。不要自动复制、运行或删除它。需要更新已知差异时先核实来源。

## 历史迁移

生产保留 `20261214_workflow_skill_packages`，Git 为 `20261217_workflow_skill_packages`。只读核对时数据库已有 `workflow_skill_packages` 表，未发现 `_prisma_migrations`。两个建表文件的 6 列、主键、唯一索引和字符集相符，Git 版本有 `IF NOT EXISTS`。目录日期不同不能证明某次迁移已登记。不得重命名已执行目录、补写迁移记录或在生产重放建表语句。新环境应单独核对表结构和迁移策略。

## 隔离构建

在仓库根目录指定已核对的提交。Docker 使用 `.dockerignore` 的生产文件范围。若在本机复核，下面的命令会在独立目录按生产范围提取源码，保留应用的完整类型检查。不要向构建目录复制生产凭据。完整仓库的 `npm run typecheck` 还会检查测试夹具，需单独报告结果。

```sh
set -euo pipefail
ref=$(git rev-parse --verify "${REF:-HEAD}^{commit}")
out=$(mktemp -d)
git archive "$ref" -- . ':(exclude)tests' | tar -x -C "$out"
cd "$out"
npm ci --ignore-scripts --no-audit --no-fund
node scripts/batch-workflow/sync-builtin-skill-packages.mjs --check
NEXT_TELEMETRY_DISABLED=1 npm run build
node --check dist/worker.js
```

另用仓库 Dockerfile 构建镜像，必要时用 `DEBIAN_MIRROR_HOST` 指定 Debian 镜像站。用 `docker run --rm --network none --entrypoint sh IMAGE -ec 'python3 -I -B -c "import json" && node --check dist/worker.js && test -s .next/BUILD_ID'` 验证。此检查不替代带独立数据库和运行配置的恢复演练。
