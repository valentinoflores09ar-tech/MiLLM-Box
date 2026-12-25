---
title: MiLLM-box v1.2.0 — Auditoría Integral, Descargas Instantáneas y Handoff Colab
date: 2026-12-24
tipo: bitacora-release
proyecto: MiLLM
modulo: MiLLM-box
version: 1.2.0
version_code: 4
estado: listo-para-compilar-colab
rama_respaldo: backup/v1.1.0-pre-audit
tags:
  - millm
  - millm-box
  - android
  - gguf
  - colab
  - auditoria
aliases:
  - MiLLM-Box v1.2.0
  - Bitacora MiLLM-box 1.2.0
---

# [[MiLLM-box]] `v1.2.0` — Bitácora Técnica para Obsidian y Handoff a Colab

Registro completo de la auditoría cruzada entre [[MiLLM-box]], [[MiLLM Studio]], [[MiLLM Web]] y [[Ecosistema MiLLM — Documento Maestro]], listo para que **Deep** lo indexe en Obsidian y **Neon** compile el APK `arm64-v8a` en **Google Colab**.

> [!important] Cambio clave pedido por experiencia real en teléfono
> Se **eliminó por completo** el escaneo post-descarga `computeFileSha256` / `verifyFileSha256` que leía archivos GGUF de 1–4 GB de a bloques de 1 MB por Base64 en JavaScript (congelando y demorando minutos enteros al llegar al 100%).
> En `v1.2.0` se reemplazó por `verifyGgufFileFast` (`src/sync/integrity.ts`), una validación **O(1) de ~2 milisegundos** que lee únicamente los primeros **8 bytes** (cabecera mágica `"GGUF"` v2/v3) y el tamaño del archivo, detectando enlaces caídos o respuestas HTML al instante sin frenar ninguna descarga.

---

## 1. Los 15 Hallazgos Detectados y Resueltos en `v1.2.0`

| # | Área | Problema detectado en `v1.1.0` | Solución aplicada en `v1.2.0` | Archivos modificados |
|---|---|---|---|---|
| 1 | **Descargas** | Escaneo SHA-256 en puro JS por bloques Base64 tras bajar un `.gguf` tardaba varios minutos en Android. | Eliminado del flujo de descarga e importación. Reemplazado por `verifyGgufFileFast` (~2 ms, primeros 8 bytes `"GGUF"` + control de truncado). | `src/sync/integrity.ts`, `src/services/downloadManager.ts` |
| 2 | **Ecosistema (`B2` / `MiLLM-ES`)** | La plantilla `millm` metía `<\|end\|>` tras `system` y `user` y omitía `<\|eos\|>`, rompiendo el formato real entrenado en `train_sft.py` y `export_gguf.py`. | Formato 1:1 con [[MiLLM Studio]]: `<\|system\|>\n...\n`, `<\|user\|>\n...\n`, `<\|assistant\|>\n...\n<\|end\|>\n` + stop tokens `<\|end\|>`, `<\|eos\|>`, `<\|user\|>`. | `src/utils/chatTemplates.ts` |
| 3 | **Motor `llama.rn`** | Solo 5 plantillas fijas para texto; GGUFs modernos (`Phi-4`, `Mistral`, `SmolLM2`, `LFM2.5`) fallaban de formato y no había selector en UI. | Nuevo modo `auto` que delega a `messages` (plantilla Jinja nativa embebida del GGUF en `llama.rn`) con fallback automático + selector de plantilla por modelo. | `src/engine/localLlama.ts`, `app/modal/model-settings.tsx` |
| 4 | **`millm.exe` LAN** | `millm-lan` tenía `requiresApiKey: false`, pero en Rust `millm.exe serve --allow-lan` exige `millm.exe keygen` (`HTTP 401`), y no enviaba `repeat_penalty`. | `requiresApiKey: true` (con migración de configs guardadas), envío de `repeat_penalty` a `millm.exe`, timeout de 45 s y guía de `millm.exe keygen`. | `src/engine/remoteApi.ts`, `src/store/useSettingsStore.ts`, `app/(tabs)/lab.tsx` |
| 5 | **Almacenamiento** | `DocumentPicker` copiaba el `.gguf` a `cacheDirectory` y `importLocalGguf` volvía a copiarlo a `models/`, duplicando 1–3 GB por modelo. | `relocatePickedGguf` mueve el archivo (`moveAsync`) o limpia inmediatamente el temporal de `cacheDirectory` + chequeo previo `ensureEnoughDiskSpace`. | `src/store/useModelStore.ts`, `src/utils/hardware.ts` |
| 6 | **Descargas en pausa** | Si Android cerraba la app con una descarga pausada, se perdía todo el progreso en memoria JS. | Persistencia de `DownloadResumable.savable()` (`resumeData`) en SQLite (`sync_meta`) con rehidratación automática al abrir la app. | `src/services/downloadManager.ts`, `src/store/useModelStore.ts` |
| 7 | **Android Manifest** | `withMillmBoxAndroid.js` declaraba `com.millm.box.ModelDownloadService` sin clase Java/Kotlin nativa. | Eliminado el `<service>` fantasma y permisos `FOREGROUND_SERVICE*` huérfanos; conservados `largeHeap`, alineación ELF 16 KB (Android 15/16) y deep links. | `plugins/withMillmBoxAndroid.js`, `app.config.ts` |
| 8 | **Concurrencia C++ / JSI** | Sin lock entre `load`/`unload`, `unload()` no llamaba a `releaseMultimodal()`, y `CompareABModal` desincronizaba `useModelStore`. | Mutex `enqueueLifecycle`, liberación explícita `releaseMultimodal()`, corte de generación activa y `syncFromEngine()` al salir de A/B. | `src/engine/localLlama.ts`, `app/modal/compare-ab.tsx` |
| 9 | **Semáforo de RAM** | `hardware` se leía una sola vez al inicio, `models.tsx` / `model-settings.tsx` ignoraban los 300–650 MB del `mmproj` local y `Auto-ajustar` podía quedar inerte. | Migración SQLite `v2` (`mmproj_size_bytes`), `refreshHardware()` en vivo y sugerencia `buildSmartSuggestion` escalonada (`2048/q8_0` → `2048/q4_0` → `1024/q4_0`). | `src/services/database.ts`, `src/utils/ramEstimator.ts`, `src/components/RamBadge.tsx`, `app/(tabs)/models.tsx` |
| 10 | **Seguridad Deep Links** | `validateHttpsDownloadUrl` permitía `user:pass@host` (engaño visual de dominio) y `localhost` / IPs privadas en enlaces externos `millmbox://import`. | Bloqueo estricto de credenciales embebidas, puertos inválidos, loopback e IPs privadas RFC1918 en descargas externas. | `src/sync/deepLinkHandler.ts` |
| 11 | **Hugging Face Hub** | Ignoraba los chips cuando había texto escrito y mostraba modelos de >3 GB bajo `< 1 GB` cuando un repo no tenía cuantizaciones chicas. | `buildEffectiveHfQuery` combina búsqueda + chip; `filterGgufFilesByChip` filtra en vivo sin perder caché y avisa honestamente si no hay archivos en ese rango. | `src/services/huggingface.ts`, `app/(tabs)/explore.tsx` |
| 12 | **Visión Multimodal** | Solo abría explorador de archivos (faltaba cámara directa pedida en SPEC §4 Regla 3) y las fotos en caché podían borrarse. | Modal multimodal con **Tomar foto con Cámara** (`CameraView` frontal/trasera) + **Galería/Archivos**, persistencia en `chat_media/` y fallback visual. | `app/(tabs)/chat.tsx`, `src/store/useChatStore.ts`, `src/components/MessageBubble.tsx` |
| 13 | **Fluidez y UX de Chat** | Re-render completo de Zustand + Markdown en cada token individual; sin selector in-place ni botón Regenerar. | Throttling de streaming cada `45 ms`, **Selector Rápido de Modelo** en modal desde la barra superior, botón **Regenerar** y renombrado de chats. | `src/store/useChatStore.ts`, `app/(tabs)/chat.tsx` |
| 14 | **Perfiles y Benchmarks** | `default_model_id` quedaba siempre en `null`, no se podían editar perfiles y Benchmarks mostraba IDs internos crudos. | Edición de perfiles + selector de **Modelo preferido** que se activa al elegir perfil; nombres legibles en historial de Benchmarks y soporte `quant` en `millmbox://catalog`. | `app/(tabs)/lab.tsx`, `app/(tabs)/explore.tsx` |
| 15 | **Build en Google Colab** | Faltaba `ninja-build`, fallback `pip install Pillow` y `--no-install` en `expo prebuild` (riesgo de fallo con peer deps en Colab). | `scripts/build_apk_colab.sh` blindado con LF puro, `ninja-build`, `Pillow`, `npm test`, `tsc --noEmit` y `expo prebuild --no-install`. | `scripts/build_apk_colab.sh`, `.github/workflows/build-android-apk.yml`, `package.json` |

---

## 2. Verificación Ejecutada en Local (PC 4 GB RAM)

- **Rama de respaldo Git creada antes de editar:** `backup/v1.1.0-pre-audit`
- **Validación de sintaxis de configs (`npm run check:configs`):** OK (`plugins/withMillmBoxAndroid.js`, `babel.config.js`, `metro.config.js`, `tailwind.config.js`).
- **Suite de contratos `v1.2.0` (`npm test` → `node scripts/verify_v120.mjs`):** **9/9 suites en verde**, ejecutando directamente los módulos TypeScript reales (`chatTemplates.ts`, `ramEstimator.ts`, `integrity.ts`, `deepLinkHandler.ts`, `huggingface.ts`, `ragParser.ts`, `remoteApi.ts` + auditoría estructural de imports y ausencia total de `computeFileSha256` / CRLF en `build_apk_colab.sh`).

---

## 3. Instrucciones Turnkey para **Neon** (Compilar APK en Google Colab)

> [!tip] Compilación directa en Google Colab (CPU Linux x86_64 gratuita — no requiere GPU)
> `MiLLM-Box v1.2.0` ya está listo para compilar tanto con el notebook maestro `MiLLM-Studio/notebooks/MiLLM_Build_All_Colab.ipynb` como ejecutando su script autónomo en una celda de Colab.

### Opción A — Si el repo ya se subió a GitHub (`git push origin main`)
Pegar en una celda de Google Colab:

```bash
!git clone --depth 1 https://github.com/valentinoflores09ar-tech/MiLLM-Box.git /content/MiLLM-Box
!CI=1 bash /content/MiLLM-Box/scripts/build_apk_colab.sh --output-dir /content/drive/MyDrive/MiLLM-Builds
```

### Opción B — Desde ZIP local subido a Colab (`/content/MiLLM-Box.zip`)
*(Comprimir `MiLLM-Box` excluyendo `.git` y `dist-v1.1.0`)*:

```bash
!unzip -q /content/MiLLM-Box.zip -d /content/MiLLM-Box
!CI=1 bash /content/MiLLM-Box/scripts/build_apk_colab.sh --output-dir /content/drive/MyDrive/MiLLM-Builds
```

### Salida esperada del build
1. `npm run check:configs` → OK
2. `npm test` (`scripts/verify_v120.mjs`) → `ALL 9 VERIFICATION SUITES PASSED CLEANLY`
3. `npx tsc --noEmit` → `0 errors`
4. `npx expo prebuild --platform android --clean --no-install` → genera `android/` con `largeHeap="true"` y flags CMake de alineación **ELF 16 KB** (`0x4000`)
5. `./gradlew assembleRelease --no-daemon` → genera:
   - `MiLLM-Box-arm64-v8a-release.apk` (`versionName: "1.2.0"`, `versionCode: 4`)
   - `SHA256SUMS.txt` (solo hash externo del `.apk` distribuido para GitHub Releases / Drive)

---

## 4. Notas para **Deep** (Actualización en Obsidian)

En [[Ecosistema MiLLM — Documento Maestro#3. MiLLM-box (App Android GGUF)]], actualizar el estado de [[MiLLM-box]]:
- [x] Definir arquitectura completa en Markdown lista para Antigravity.
- [x] Elegir nombre final (`MiLLM-box`) y aprobar ícono.
- [x] Especificar sincronización de GGUF desde Google Colab y catálogo de Studio.
- [x] Auditar y cerrar `MiLLM-box v1.2.0` (plantilla `millm` 1:1 con `B2`/Studio, Jinja `auto`, descargas instantáneas sin bloqueo SHA-256, cámara multimodal, `millm.exe` LAN con auth `millm_sk_...` y script Colab blindado).
- [ ] Compilar APK `v1.2.0` en Google Colab con Neon y probar inferencia real de `B2` en Android.
