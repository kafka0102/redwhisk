#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "${script_dir}/../.." && pwd)"
checker="${repo_root}/scripts/check-unused-i18n-keys.mjs"

tmp="$(mktemp -d)"
trap 'rm -rf "${tmp}"' EXIT

setup_repo() {
  local dir="$1"
  mkdir -p "${dir}/src/shared/i18n/locales" "${dir}/src/features/demo"
  cat > "${dir}/src/shared/i18n/locales/zh.json" <<'JSON'
{
  "demo": {
    "legacyUnused": "历史遗留",
    "existing": "已有"
  },
  "errors": {
    "DEMO_ERR": {
      "existing": "旧错"
    }
  }
}
JSON
  cat > "${dir}/src/shared/i18n/locales/en.json" <<'JSON'
{
  "demo": {
    "legacyUnused": "Legacy unused",
    "existing": "Existing"
  },
  "errors": {
    "DEMO_ERR": {
      "existing": "Old err"
    }
  }
}
JSON
  cat > "${dir}/src/features/demo/view.tsx" <<'TSX'
export function DemoView({ t }: { t: (k: string) => string }) {
  return <span>{t("demo.existing")}</span>;
}
TSX
  git -C "${dir}" init -q
  git -C "${dir}" config user.email "test@example.com"
  git -C "${dir}" config user.name "Test"
  git -C "${dir}" add .
  git -C "${dir}" commit -q -m "init"
}

echo "测试 1：新增生产已引用键、动态模板键与 errors.* 豁免键通过，且不误报历史遗留死键"
repo1="${tmp}/repo1"
setup_repo "${repo1}"
cat > "${repo1}/src/shared/i18n/locales/zh.json" <<'JSON'
{
  "demo": {
    "legacyUnused": "历史遗留",
    "existing": "已有",
    "activeKey": "生效",
    "item_a": "项 A"
  },
  "errors": {
    "DEMO_ERR": {
      "existing": "旧错",
      "rustReasonOnly": "后端原因"
    }
  }
}
JSON
cat > "${repo1}/src/shared/i18n/locales/en.json" <<'JSON'
{
  "demo": {
    "legacyUnused": "Legacy unused",
    "existing": "Existing",
    "activeKey": "Active",
    "item_a": "Item A"
  },
  "errors": {
    "DEMO_ERR": {
      "existing": "Old err",
      "rustReasonOnly": "Backend reason"
    }
  }
}
JSON
cat > "${repo1}/src/features/demo/view.tsx" <<'TSX'
export function DemoView({ t, kind }: { t: (k: string) => string; kind: string }) {
  return (
    <div>
      <span>{t("demo.existing")}</span>
      <span>{t("demo.activeKey")}</span>
      <span>{t(`demo.item_${kind}`)}</span>
    </div>
  );
}
TSX
UNUSED_I18N_GATE_REPO_ROOT="${repo1}" node "${checker}" >/dev/null

echo "测试 2：新增未引用死键阻断（worktree 模式）"
repo2="${tmp}/repo2"
setup_repo "${repo2}"
cat > "${repo2}/src/shared/i18n/locales/zh.json" <<'JSON'
{
  "demo": {
    "legacyUnused": "历史遗留",
    "existing": "已有",
    "deadKey": "死键"
  }
}
JSON
if UNUSED_I18N_GATE_REPO_ROOT="${repo2}" node "${checker}" >/dev/null 2>&1; then
  echo "失败：应拦截未引用的新增键 demo.deadKey" >&2
  exit 1
fi

echo "测试 3：仅在测试文件中引用而生产未引用的新增键阻断"
repo3="${tmp}/repo3"
setup_repo "${repo3}"
cat > "${repo3}/src/shared/i18n/locales/en.json" <<'JSON'
{
  "demo": {
    "legacyUnused": "Legacy unused",
    "existing": "Existing",
    "testOnlyKey": "Only in test"
  }
}
JSON
cat > "${repo3}/src/features/demo/view.test.tsx" <<'TSX'
export const usedOnlyInTest = "demo.testOnlyKey";
TSX
if UNUSED_I18N_GATE_REPO_ROOT="${repo3}" node "${checker}" >/dev/null 2>&1; then
  echo "失败：仅在测试文件引用的新增键应视为死键并拦截" >&2
  exit 1
fi

echo "测试 4：--cached 与 --from 模式均正确拦截未引用新增键"
repo4="${tmp}/repo4"
setup_repo "${repo4}"
base_sha="$(git -C "${repo4}" rev-parse HEAD)"
cat > "${repo4}/src/shared/i18n/locales/zh.json" <<'JSON'
{
  "demo": {
    "legacyUnused": "历史遗留",
    "existing": "已有",
    "stagedDead": "暂存死键"
  }
}
JSON
git -C "${repo4}" add src/shared/i18n/locales/zh.json
if UNUSED_I18N_GATE_REPO_ROOT="${repo4}" node "${checker}" --cached >/dev/null 2>&1; then
  echo "失败：--cached 应拦截未引用键" >&2
  exit 1
fi
git -C "${repo4}" commit -q -m "add dead i18n key"
if UNUSED_I18N_GATE_REPO_ROOT="${repo4}" node "${checker}" --from "${base_sha}" >/dev/null 2>&1; then
  echo "失败：--from 应拦截未引用键" >&2
  exit 1
fi

echo "测试 5：移除生产代码最后引用（含静态键与 \${ns}.suffix 模板）但 locale 仍残留时被拦截，清理后通过，且不误报历史死键"
repo5="${tmp}/repo5"
setup_repo "${repo5}"
cat > "${repo5}/src/shared/i18n/locales/zh.json" <<'JSON'
{
  "demo": {
    "legacyUnused": "历史遗留",
    "existing": "已有",
    "dynamicSuffix": "动态后缀"
  },
  "errors": {
    "DEMO_ERR": {
      "existing": "旧错"
    }
  }
}
JSON
cat > "${repo5}/src/shared/i18n/locales/en.json" <<'JSON'
{
  "demo": {
    "legacyUnused": "Legacy unused",
    "existing": "Existing",
    "dynamicSuffix": "Dynamic suffix"
  },
  "errors": {
    "DEMO_ERR": {
      "existing": "Old err"
    }
  }
}
JSON
cat > "${repo5}/src/features/demo/view.tsx" <<'TSX'
export function DemoView({ t, ns }: { t: (k: string) => string; ns: string }) {
  return (
    <div>
      <span>{t("demo.existing")}</span>
      <span>{t(`${ns}.dynamicSuffix`)}</span>
    </div>
  );
}
TSX
git -C "${repo5}" add .
git -C "${repo5}" commit -q -m "with dynamic suffix"
base5="$(git -C "${repo5}" rev-parse HEAD)"

# 改用其他文案替换 demo.existing 与 ${ns}.dynamicSuffix，但不清理 locale
cat > "${repo5}/src/features/demo/view.tsx" <<'TSX'
export function DemoView() {
  return <div>replaced</div>;
}
TSX
for mode_flag in "" "--cached"; do
  if [[ -n "${mode_flag}" ]]; then
    git -C "${repo5}" add src/features/demo/view.tsx
  fi
  orphan_out="$(UNUSED_I18N_GATE_REPO_ROOT="${repo5}" node "${checker}" ${mode_flag} 2>&1 || true)"
  if UNUSED_I18N_GATE_REPO_ROOT="${repo5}" node "${checker}" ${mode_flag} >/dev/null 2>&1; then
    echo "失败：${mode_flag:-worktree} 应拦截孤立旧键" >&2
    exit 1
  fi
  grep -Fq 'demo.existing' <<<"${orphan_out}" || { echo "失败：应点名 demo.existing" >&2; exit 1; }
  grep -Fq 'demo.dynamicSuffix' <<<"${orphan_out}" || { echo "失败：应点名 demo.dynamicSuffix" >&2; exit 1; }
  if grep -Fq 'demo.legacyUnused' <<<"${orphan_out}"; then
    echo "失败：不应误报未改动引用的历史遗留键 demo.legacyUnused" >&2
    exit 1
  fi
done

git -C "${repo5}" commit -q -m "drop refs without locale cleanup"
if UNUSED_I18N_GATE_REPO_ROOT="${repo5}" node "${checker}" --from "${base5}" >/dev/null 2>&1; then
  echo "失败：--from 应拦截孤立旧键" >&2
  exit 1
fi

# 同步从 locale 移除这两条孤立旧键（保留 legacyUnused）后应通过
cat > "${repo5}/src/shared/i18n/locales/zh.json" <<'JSON'
{
  "demo": {
    "legacyUnused": "历史遗留"
  },
  "errors": {
    "DEMO_ERR": {
      "existing": "旧错"
    }
  }
}
JSON
cat > "${repo5}/src/shared/i18n/locales/en.json" <<'JSON'
{
  "demo": {
    "legacyUnused": "Legacy unused"
  },
  "errors": {
    "DEMO_ERR": {
      "existing": "Old err"
    }
  }
}
JSON
git -C "${repo5}" add .
git -C "${repo5}" commit -q -m "clean orphaned locale keys"
UNUSED_I18N_GATE_REPO_ROOT="${repo5}" node "${checker}" --from "${base5}" >/dev/null

echo "全部 unused-i18n-keys 门禁测试通过"
