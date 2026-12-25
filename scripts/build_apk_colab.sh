#!/usr/bin/env bash
# MiLLM-Box v1.2.0 — Turnkey Android 10-16 (API 26-36, arm64-v8a, 16 KB ELF aligned) APK Builder
# Target environment: Google Colab / Ubuntu Linux x86_64 (do NOT run on 4 GB Windows PCs).
# Usage:
#   bash scripts/build_apk_colab.sh [--dry-run] [--output-dir /content/drive/MyDrive/MiLLM-Box]

set -Eeuo pipefail

readonly SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
readonly REQUIRED_ANDROID_SDK="35"
readonly REQUIRED_BUILD_TOOLS="35.0.0"
readonly REQUIRED_NDK="27.1.12297006"
readonly REQUIRED_CMAKE="3.22.1"

DRY_RUN=0
OUTPUT_DIR="${PROJECT_ROOT}/dist"

log_info()  { printf '[%s] [INFO]  %s\n' "$(date '+%H:%M:%S')" "$*"; }
log_warn()  { printf '[%s] [WARN]  %s\n' "$(date '+%H:%M:%S')" "$*" >&2; }
log_error() { printf '[%s] [ERROR] %s\n' "$(date '+%H:%M:%S')" "$*" >&2; }

on_error() {
  local exit_code=$?
  local line_no="${1:-unknown}"
  log_error "Fallo en línea ${line_no} (exit code ${exit_code}). Revisa el log superior."
  exit "${exit_code}"
}
trap 'on_error $LINENO' ERR

parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --dry-run)
        DRY_RUN=1
        shift
        ;;
      --output-dir)
        if [[ $# -lt 2 ]]; then
          log_error "--output-dir requiere una ruta."
          exit 2
        fi
        OUTPUT_DIR="$2"
        shift 2
        ;;
      -h|--help)
        printf 'Uso: %s [--dry-run] [--output-dir DIR]\n' "$0"
        exit 0
        ;;
      *)
        log_error "Argumento desconocido: $1"
        exit 2
        ;;
    esac
  done
}

run_cmd() {
  if [[ "${DRY_RUN}" -eq 1 ]]; then
    printf '[DRY-RUN] %s\n' "$*"
  else
    "$@"
  fi
}

ensure_node20() {
  local need_install=0
  if ! command -v node >/dev/null 2>&1; then
    need_install=1
  else
    local major
    major="$(node -v | sed -E 's/^v([0-9]+).*/\1/')"
    if [[ "${major}" -lt 20 ]]; then
      need_install=1
    fi
  fi

  if [[ "${need_install}" -eq 1 ]]; then
    log_info "Instalando Node.js 20 LTS..."
    if [[ "${DRY_RUN}" -eq 1 ]]; then
      printf '[DRY-RUN] curl -fsSL https://deb.nodesource.com/setup_20.x | bash - && apt-get install -y nodejs\n'
    else
      curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
      apt-get install -y nodejs
    fi
  else
    log_info "Node detectado: $(node -v)"
  fi
}

ensure_jdk17() {
  if command -v java >/dev/null 2>&1 && java -version 2>&1 | grep -q '"17\.' && command -v ninja >/dev/null 2>&1; then
    log_info "JDK 17 y ninja-build ya instalados."
  else
    log_info "Instalando OpenJDK 17 y herramientas nativas (ninja-build, unzip, curl)..."
    run_cmd apt-get update -qq
    run_cmd apt-get install -y -qq openjdk-17-jdk ninja-build unzip curl
  fi

  if [[ -d "/usr/lib/jvm/java-17-openjdk-amd64" ]]; then
    export JAVA_HOME="/usr/lib/jvm/java-17-openjdk-amd64"
    export PATH="${JAVA_HOME}/bin:${PATH}"
  fi
}

ensure_android_sdk() {
  export ANDROID_HOME="${ANDROID_HOME:-/opt/android-sdk}"
  export ANDROID_SDK_ROOT="${ANDROID_HOME}"
  local cmdline_dir="${ANDROID_HOME}/cmdline-tools/latest"

  if [[ ! -x "${cmdline_dir}/bin/sdkmanager" ]]; then
    log_info "Instalando Android Command-Line Tools en ${ANDROID_HOME}..."
    run_cmd mkdir -p "${ANDROID_HOME}/cmdline-tools"
    if [[ "${DRY_RUN}" -eq 0 ]]; then
      local tmp_zip
      tmp_zip="$(mktemp /tmp/android-cmdline-XXXXXX.zip)"
      curl -fsSL "https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip" -o "${tmp_zip}"
      unzip -q -o "${tmp_zip}" -d "${ANDROID_HOME}/cmdline-tools"
      rm -f "${tmp_zip}"
      rm -rf "${cmdline_dir}"
      mv "${ANDROID_HOME}/cmdline-tools/cmdline-tools" "${cmdline_dir}"
    fi
  fi

  export PATH="${cmdline_dir}/bin:${ANDROID_HOME}/platform-tools:${PATH}"

  log_info "Instalando SDK ${REQUIRED_ANDROID_SDK}, Build-Tools ${REQUIRED_BUILD_TOOLS}, NDK ${REQUIRED_NDK} (16 KB ELF) y CMake ${REQUIRED_CMAKE}..."
  if [[ "${DRY_RUN}" -eq 0 ]]; then
    yes | sdkmanager --licenses >/dev/null 2>&1 || true
    sdkmanager --install \
      "platform-tools" \
      "platforms;android-${REQUIRED_ANDROID_SDK}" \
      "build-tools;${REQUIRED_BUILD_TOOLS}" \
      "ndk;${REQUIRED_NDK}" \
      "cmake;${REQUIRED_CMAKE}"
  else
    printf '[DRY-RUN] sdkmanager --install platform-tools platforms;android-%s build-tools;%s ndk;%s cmake;%s\n' \
      "${REQUIRED_ANDROID_SDK}" "${REQUIRED_BUILD_TOOLS}" "${REQUIRED_NDK}" "${REQUIRED_CMAKE}"
  fi

  export ANDROID_NDK_HOME="${ANDROID_HOME}/ndk/${REQUIRED_NDK}"
}

ensure_icon_assets() {
  if [[ -f "${PROJECT_ROOT}/assets/icon.png" && -f "${PROJECT_ROOT}/assets/adaptive-icon.png" && -f "${PROJECT_ROOT}/assets/splash-icon.png" ]]; then
    log_info "Assets PNG verificados en assets/."
    return 0
  fi

  if [[ ! -f "${PROJECT_ROOT}/MiLLM-box.icon.jpeg" ]]; then
    log_warn "No se encontró MiLLM-box.icon.jpeg; omitiendo regeneración de íconos."
    return 0
  fi

  log_info "Generando assets PNG desde MiLLM-box.icon.jpeg con Python Pillow..."
  run_cmd mkdir -p "${PROJECT_ROOT}/assets"
  if [[ "${DRY_RUN}" -eq 0 ]]; then
    python3 -c "import PIL" >/dev/null 2>&1 || python3 -m pip install --quiet Pillow
    python3 -c "
from PIL import Image
src = Image.open('${PROJECT_ROOT}/MiLLM-box.icon.jpeg').convert('RGBA')
w, h = src.size
side = min(w, h)
cropped = src.crop(((w - side)//2, (h - side)//2, (w + side)//2, (h + side)//2))
cropped.resize((1024, 1024), Image.Resampling.LANCZOS).save('${PROJECT_ROOT}/assets/icon.png', 'PNG', optimize=True)
bg = Image.new('RGBA', (1024, 1024), (11, 14, 20, 255))
inner = cropped.resize((680, 680), Image.Resampling.LANCZOS)
bg.paste(inner, (172, 172), inner)
bg.save('${PROJECT_ROOT}/assets/adaptive-icon.png', 'PNG', optimize=True)
splash = Image.new('RGBA', (1024, 1024), (11, 14, 20, 255))
sp = cropped.resize((512, 512), Image.Resampling.LANCZOS)
splash.paste(sp, (256, 256), sp)
splash.save('${PROJECT_ROOT}/assets/splash-icon.png', 'PNG', optimize=True)
"
  fi
}

configure_release_signing() {
  local keystore_path="${MILLM_KEYSTORE_PATH:-${PROJECT_ROOT}/android/app/millm-box-release.keystore}"
  local store_pass="${MILLM_KEYSTORE_PASSWORD:-millmbox-release-2026}"
  local key_alias="${MILLM_KEY_ALIAS:-millmbox}"
  local key_pass="${MILLM_KEY_PASSWORD:-millmbox-release-2026}"

  if [[ "${DRY_RUN}" -eq 1 ]]; then
    printf '[DRY-RUN] Configure signing keystore at %s\n' "${keystore_path}"
    return 0
  fi

  if [[ ! -f "${keystore_path}" ]]; then
    log_info "Generando keystore de firma release para sideloading Android 10-16..."
    keytool -genkeypair -v \
      -storetype PKCS12 \
      -keystore "${keystore_path}" \
      -alias "${key_alias}" \
      -keyalg RSA \
      -keysize 2048 \
      -validity 10000 \
      -storepass "${store_pass}" \
      -keypass "${key_pass}" \
      -dname "CN=MiLLM-Box, OU=MiLLM Studio, O=MiLLM, L=Buenos Aires, C=AR" >/dev/null
  fi

  local gradle_props="${PROJECT_ROOT}/android/gradle.properties"
  {
    printf '\nMILLM_RELEASE_STORE_FILE=%s\n' "${keystore_path}"
    printf 'MILLM_RELEASE_STORE_PASSWORD=%s\n' "${store_pass}"
    printf 'MILLM_RELEASE_KEY_ALIAS=%s\n' "${key_alias}"
    printf 'MILLM_RELEASE_KEY_PASSWORD=%s\n' "${key_pass}\n"
  } >> "${gradle_props}"

  # Wire release signing config cleanly inside buildTypes.release (Expo SDK 52 compatible)
  local app_gradle="${PROJECT_ROOT}/android/app/build.gradle"
  if ! grep -q "MILLM_RELEASE_STORE_FILE" "${app_gradle}"; then
    python3 -c "
import re
from pathlib import Path

p = Path('${app_gradle}')
text = p.read_text(encoding='utf-8')
signing_block = '''        release {
            if (project.hasProperty('MILLM_RELEASE_STORE_FILE')) {
                storeFile file(MILLM_RELEASE_STORE_FILE)
                storePassword MILLM_RELEASE_STORE_PASSWORD
                keyAlias MILLM_RELEASE_KEY_ALIAS
                keyPassword MILLM_RELEASE_KEY_PASSWORD
            }
        }
'''
text, sig_count = re.subn(r'(signingConfigs\s*\{\r?\n)', r'\1' + signing_block, text, count=1)
assert sig_count == 1, 'No se encontro bloque signingConfigs en android/app/build.gradle'

text, rel_count = re.subn(
    r'(buildTypes\s*\{[\s\S]*?\brelease\s*\{[\s\S]*?)signingConfig\s+signingConfigs\.debug',
    r'\1signingConfig signingConfigs.release',
    text,
    count=1,
)
assert rel_count == 1 and 'signingConfig signingConfigs.release' in text, (
    'No se pudo asignar signingConfigs.release en buildTypes.release'
)
p.write_text(text, encoding='utf-8')
"
  fi
}

verify_16kb_alignment() {
  local apk_path="$1"
  if [[ "${DRY_RUN}" -eq 1 ]]; then
    return 0
  fi
  if ! command -v readelf >/dev/null 2>&1; then
    log_warn "readelf no disponible; omitiendo chequeo de alineación ELF 16 KB."
    return 0
  fi

  local tmp_dir
  tmp_dir="$(mktemp -d /tmp/millm-apk-check-XXXXXX)"
  unzip -q -o "${apk_path}" "lib/arm64-v8a/*.so" -d "${tmp_dir}" || true
  local unaligned=0
  while IFS= read -r -d '' so_file; do
    local align_hex
    align_hex="$(readelf -lW "${so_file}" | awk '/LOAD/{print $NF}' | head -n 1 || true)"
    if [[ "${align_hex}" != "0x4000" && "${align_hex}" != "0x10000" ]]; then
      log_warn "Alineación < 16 KB en $(basename "${so_file}"): ${align_hex}"
      unaligned=$((unaligned + 1))
    fi
  done < <(find "${tmp_dir}" -name '*.so' -print0)
  rm -rf "${tmp_dir}"

  if [[ "${unaligned}" -eq 0 ]]; then
    log_info "Verificación ELF 16 KB (Android 15/16): OK en todas las librerías arm64-v8a."
  else
    log_warn "Se detectaron ${unaligned} librerías .so precompiladas con alineación distinta de 0x4000."
  fi
}

main() {
  parse_args "$@"
  log_info "Proyecto MiLLM-Box v1.2.0: ${PROJECT_ROOT}"
  log_info "Directorio de salida APK: ${OUTPUT_DIR}"

  ensure_node20
  ensure_jdk17
  ensure_android_sdk
  ensure_icon_assets

  cd "${PROJECT_ROOT}"
  export CI=1

  log_info "Instalando dependencias npm (--legacy-peer-deps)..."
  if [[ -f "${PROJECT_ROOT}/package-lock.json" ]]; then
    run_cmd npm ci --legacy-peer-deps
  else
    run_cmd npm install --legacy-peer-deps --no-audit --no-fund
  fi

  log_info "Verificando configuraciones JS, tests de contratos v1.2.0 y TypeScript strict..."
  run_cmd npm run check:configs
  run_cmd npm test
  run_cmd npx tsc --noEmit

  log_info "Ejecutando Expo Prebuild limpio para Android (--no-install para preservar legacy-peer-deps)..."
  run_cmd npx expo prebuild --platform android --clean --no-install

  configure_release_signing

  log_info "Compilando APK release (arm64-v8a, Android 10-16)..."
  cd "${PROJECT_ROOT}/android"
  run_cmd chmod +x ./gradlew
  run_cmd ./gradlew assembleRelease --no-daemon

  local built_apk="${PROJECT_ROOT}/android/app/build/outputs/apk/release/app-release.apk"
  run_cmd mkdir -p "${OUTPUT_DIR}"
  local final_apk="${OUTPUT_DIR}/MiLLM-Box-arm64-v8a-release.apk"

  if [[ "${DRY_RUN}" -eq 0 ]]; then
    if [[ ! -f "${built_apk}" ]]; then
      log_error "No se encontró el APK generado en ${built_apk}"
      exit 1
    fi
    cp -f "${built_apk}" "${final_apk}"
    (cd "${OUTPUT_DIR}" && sha256sum "$(basename "${final_apk}")" > SHA256SUMS.txt)
    verify_16kb_alignment "${final_apk}"
    log_info "APK v1.2.0 listo: ${final_apk} ($(du -h "${final_apk}" | cut -f1))"
    log_info "SHA-256 del APK: $(cat "${OUTPUT_DIR}/SHA256SUMS.txt")"
  else
    printf '[DRY-RUN] Copiaría %s -> %s y generaría SHA256SUMS.txt\n' "${built_apk}" "${final_apk}"
  fi
}

main "$@"
