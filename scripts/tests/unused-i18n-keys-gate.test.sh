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

echo "全部 unused-i18n-keys 门禁测试通过"
