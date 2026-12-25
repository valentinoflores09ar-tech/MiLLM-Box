/**
 * MiLLM-Box v1.2.0 — Zero-overhead Contract & Logic Verification Suite
 *
 * Runs directly on both Node 24+ (via built-in `module.stripTypeScriptTypes`, 0 MB RAM overhead
 * on 4 GB Windows PCs even without `node_modules`) and Node 20 in Google Colab / GitHub Actions
 * (via `typescript.transpileModule` after `npm install`).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import Module from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const requireFromRoot = Module.createRequire(path.join(ROOT, 'package.json'));

let tsCompiler = null;
try {
  tsCompiler = requireFromRoot('typescript');
} catch {
  tsCompiler = null;
}

function transpileTsToCjs(tsSource, filename) {
  if (tsCompiler) {
    return tsCompiler.transpileModule(tsSource, {
      fileName: filename,
      compilerOptions: {
        module: tsCompiler.ModuleKind.CommonJS,
        target: tsCompiler.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    }).outputText;
  }

  if (typeof Module.stripTypeScriptTypes === 'function') {
    const esmJs = Module.stripTypeScriptTypes(tsSource, { mode: 'transform' });
    // Lightweight ESM -> CJS transform for pure logic modules under test
    const lines = esmJs.split('\n');
    const out = ['"use strict";', 'Object.defineProperty(exports, "__esModule", { value: true });'];
    const exportedNames = [];

    for (let line of lines) {
      const importAllMatch = line.match(
        /^\s*import\s+\*\s+as\s+([A-Za-z0-9_$]+)\s+from\s+['"]([^'"]+)['"];?\s*$/
      );
      if (importAllMatch) {
        out.push(`const ${importAllMatch[1]} = require(${JSON.stringify(importAllMatch[2])});`);
        continue;
      }

      const importNamedMatch = line.match(
        /^\s*import\s+\{([^}]+)\}\s+from\s+['"]([^'"]+)['"];?\s*$/
      );
      if (importNamedMatch) {
        const bindings = importNamedMatch[1]
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .map((s) => s.replace(/\s+as\s+/g, ': '))
          .join(', ');
        out.push(`const { ${bindings} } = require(${JSON.stringify(importNamedMatch[2])});`);
        continue;
      }

      const importDefaultMatch = line.match(
        /^\s*import\s+([A-Za-z0-9_$]+)\s+from\s+['"]([^'"]+)['"];?\s*$/
      );
      if (importDefaultMatch) {
        out.push(
          `const _imp_${importDefaultMatch[1]} = require(${JSON.stringify(importDefaultMatch[2])}); const ${importDefaultMatch[1]} = _imp_${importDefaultMatch[1]}?.default ?? _imp_${importDefaultMatch[1]};`
        );
        continue;
      }

      const exportFnMatch = line.match(/^\s*export\s+(async\s+)?function\s+([A-Za-z0-9_$]+)/);
      if (exportFnMatch) {
        exportedNames.push(exportFnMatch[2]);
        out.push(line.replace(/^\s*export\s+/, ''));
        continue;
      }

      const exportClassMatch = line.match(/^\s*export\s+class\s+([A-Za-z0-9_$]+)/);
      if (exportClassMatch) {
        exportedNames.push(exportClassMatch[1]);
        out.push(line.replace(/^\s*export\s+/, ''));
        continue;
      }

      const exportConstMatch = line.match(/^\s*export\s+(?:const|let)\s+([A-Za-z0-9_$]+)/);
      if (exportConstMatch) {
        exportedNames.push(exportConstMatch[1]);
        out.push(line.replace(/^\s*export\s+/, ''));
        continue;
      }

      out.push(line);
    }

    for (const name of exportedNames) {
      out.push(`exports.${name} = ${name};`);
    }
    return out.join('\n');
  }

  throw new Error('Se requiere Node >= 22.7 (stripTypeScriptTypes) o typescript instalado.');
}

const moduleCache = new Map();
const virtualMocks = {
  'expo-file-system': {
    documentDirectory: 'file:///mock/doc/',
    cacheDirectory: 'file:///mock/cache/',
    EncodingType: { UTF8: 'utf8', Base64: 'base64' },
    getInfoAsync: async () => ({ exists: false, size: 0 }),
    readAsStringAsync: async () => '',
    deleteAsync: async () => undefined,
  },
  'expo-secure-store': {
    getItemAsync: async () => null,
    setItemAsync: async () => undefined,
    deleteItemAsync: async () => undefined,
  },
  'react-native': {
    Platform: { OS: 'android' },
  },
  'react-native-device-info': {
    getTotalMemory: async () => 4 * 1024 * 1024 * 1024,
    getUsedMemory: async () => 200 * 1024 * 1024,
    getFreeDiskStorage: async () => 12 * 1024 * 1024 * 1024,
    supportedAbis: async () => ['arm64-v8a'],
    getApiLevel: async () => 35,
    isLowRamDevice: () => false,
    getSystemVersion: () => '15',
    getModel: () => 'Mock ARM64',
  },
};

function loadTsModule(relOrAbsPath) {
  const fullPath = path.isAbsolute(relOrAbsPath)
    ? relOrAbsPath
    : path.resolve(ROOT, relOrAbsPath);

  if (moduleCache.has(fullPath)) {
    return moduleCache.get(fullPath).exports;
  }

  const raw = fs.readFileSync(fullPath, 'utf8');
  const code = transpileTsToCjs(raw, fullPath);
  const mod = { exports: {} };
  moduleCache.set(fullPath, mod);

  const localRequire = (specifier) => {
    if (specifier in virtualMocks) {
      return virtualMocks[specifier];
    }
    if (specifier.startsWith('.')) {
      const base = path.resolve(path.dirname(fullPath), specifier);
      for (const cand of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
        if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
          return loadTsModule(cand);
        }
      }
    }
    return requireFromRoot(specifier);
  };

  const fn = vm.runInThisContext(
    `(function (exports, require, module, __filename, __dirname) {\n${code}\n})`,
    { filename: fullPath }
  );
  fn(mod.exports, localRequire, mod, fullPath, path.dirname(fullPath));
  return mod.exports;
}

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  [OK] ${name}`);
}

console.log('=== MiLLM-Box v1.2.0 Verification Suite ===');

// 1. Chat Templates & MiLLM-Studio SFT Parity
const chatTemplates = loadTsModule('src/utils/chatTemplates.ts');

test('MiLLM-ES chat template matches MiLLM-Studio train_sft.py & export_gguf.py 1:1', () => {
  const prompt = chatTemplates.formatChatPrompt(
    [
      { role: 'system', content: 'Sos MiLLM-ES.' },
      { role: 'user', content: 'Hola' },
      { role: 'assistant', content: 'Hola, ¿en qué ayudo?' },
      { role: 'user', content: 'Escribe un print en Python' },
    ],
    'millm'
  );
  const expected =
    '<|system|>\nSos MiLLM-ES.\n' +
    '<|user|>\nHola\n' +
    '<|assistant|>\nHola, ¿en qué ayudo?\n<|end|>\n' +
    '<|user|>\nEscribe un print en Python\n' +
    '<|assistant|>\n';
  assert.equal(prompt, expected);

  const stops = chatTemplates.getStopTokens('millm');
  assert.ok(stops.includes('<|end|>'));
  assert.ok(stops.includes('<|eos|>'));
  assert.ok(stops.includes('<|user|>'));
});

test('inferChatTemplate selects millm for Studio models and auto (Jinja) for external GGUFs', () => {
  assert.equal(chatTemplates.inferChatTemplate('millm-es-v3-300m-q8_0.gguf'), 'millm');
  assert.equal(chatTemplates.inferChatTemplate('Phi-3.5-mini-instruct-Q4_K_M.gguf'), 'auto');
  assert.equal(chatTemplates.inferChatTemplate('Qwen2.5-0.5B-Instruct-GGUF'), 'auto');
});

// 2. RAM Estimator + mmproj + Smart Auto-Adjust
const ramEstimator = loadTsModule('src/utils/ramEstimator.ts');
const GB = 1024 * 1024 * 1024;

test('SPEC §5 RAM Traffic Light formula accounts for GGUF + mmproj + KV overhead', () => {
  // 0.5 GB GGUF on 3.0 GB allocatable RAM -> (0.5 * 1.22) + 0.08 + 0.35 = 1.04 GB -> ratio 0.347 -> optimal
  const opt = ramEstimator.estimateModelRam(0.5 * GB, 3.0, {
    n_ctx: 2048,
    cache_type_k: 'q8_0',
    cache_type_v: 'q8_0',
  });
  assert.equal(opt.status, 'optimal');
  assert.equal(opt.estimatedRamGb, 1.04);

  // Adding a 0.65 GB mmproj pushes memory into tight/danger properly
  const withMmproj = ramEstimator.estimateModelRam(0.5 * GB, 2.2, {
    n_ctx: 4096,
    cache_type_k: 'f16',
    cache_type_v: 'f16',
    mmprojSizeBytes: 0.65 * GB,
  });
  assert.equal(withMmproj.status, 'danger');
  assert.ok(withMmproj.suggestedParams, 'Should suggest lower KV cache when currently on 4096/f16');
  assert.equal(withMmproj.suggestedParams.cache_type_k, 'q4_0');

  // When already at minimal 1024 + q4_0, suggestedParams must be undefined (no dead button)
  const alreadyMin = ramEstimator.estimateModelRam(1.1 * GB, 2.2, {
    n_ctx: 1024,
    cache_type_k: 'q4_0',
    cache_type_v: 'q4_0',
  });
  assert.equal(alreadyMin.suggestedParams, undefined);
});

// 3. Instant GGUF Binary Header Check (replaces slow multi-minute SHA-256 post-download loop)
const integrity = loadTsModule('src/sync/integrity.ts');

test('Instant GGUF magic header check accepts GGUF v2/v3 and rejects HTML/corrupt payloads', () => {
  // "GGUF" (0x47,0x47,0x55,0x46) + version 3 little-endian (0x03,0x00,0x00,0x00)
  const validV3 = new Uint8Array([0x47, 0x47, 0x55, 0x46, 0x03, 0x00, 0x00, 0x00]);
  const resOk = integrity.isValidGgufHeaderBytes(validV3);
  assert.equal(resOk.ok, true);
  assert.equal(resOk.version, 3);

  // HTML 404 page "<!DOCTYP"
  const htmlBytes = new TextEncoder().encode('<!DOCTYP');
  const resHtml = integrity.isValidGgufHeaderBytes(htmlBytes);
  assert.equal(resHtml.ok, false);

  // Base64 decode helper round-trip
  const b64 = Buffer.from(validV3).toString('base64');
  const decoded = integrity.decodeBase64ToBytes(b64);
  assert.deepEqual(Array.from(decoded), Array.from(validV3));
});

// 4. Deep Links & HTTPS Security Hardening
const deepLink = loadTsModule('src/sync/deepLinkHandler.ts');

test('Deep link parser enforces public HTTPS and rejects http://, user:pass@ spoofing, and private LAN IPs', () => {
  const validQr =
    'millmbox://import?name=MiLLM-ES+v3+300M&quant=Q8_0&url=https%3A%2F%2Fdemo.trycloudflare.com%2Fmillm.gguf&size=321000000&sha256=' +
    'a'.repeat(64) +
    '&template=millm&source=colab-live';
  const parsed = deepLink.parseMillmDeepLink(validQr);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.payload.kind, 'import');
  assert.equal(parsed.payload.domain, 'demo.trycloudflare.com');
  assert.equal(parsed.payload.template, 'millm');

  assert.equal(
    deepLink.parseMillmDeepLink('http://insecure.example.com/model.gguf').ok,
    false
  );
  assert.equal(
    deepLink.validateHttpsDownloadUrl('https://huggingface.co@evil.example.com/m.gguf').ok,
    false
  );
  assert.equal(
    deepLink.validateHttpsDownloadUrl('https://192.168.1.50/m.gguf').ok,
    false
  );
  assert.equal(
    deepLink.validateHttpsDownloadUrl('https://localhost:8443/m.gguf').ok,
    false
  );

  const cat = deepLink.parseMillmDeepLink(
    'millmbox://catalog?modelId=millm-es-v2-88m-q8_0&quant=Q8_0'
  );
  assert.equal(cat.ok, true);
  assert.equal(cat.payload.kind, 'catalog');
  assert.equal(cat.payload.quant, 'Q8_0');
});

// 5. Hugging Face Combined Query & Honest Dynamic Size Filtering
const hf = loadTsModule('src/services/huggingface.ts');

test('Hugging Face combines user query with active chip and filters GGUF sizes honestly', () => {
  assert.equal(hf.buildEffectiveHfQuery('Qwen2.5', 'vision'), 'Qwen2.5 VL');
  assert.equal(hf.buildEffectiveHfQuery('Llama-3.2', 'uncensored'), 'Llama-3.2 abliterated');
  assert.equal(hf.buildEffectiveHfQuery('Qwen2.5-Coder', 'code'), 'Qwen2.5-Coder');

  const sampleFiles = [
    { filename: 'large-Q8_0.gguf', sizeBytes: Math.round(3.4 * GB) },
    { filename: 'medium-Q4_K_M.gguf', sizeBytes: Math.round(1.4 * GB) },
  ];
  // Must return empty array when no file is < 1 GB (never silently leak 3.4 GB files!)
  assert.equal(hf.filterGgufFilesByChip(sampleFiles, 'under-1gb').length, 0);
  assert.equal(hf.filterGgufFilesByChip(sampleFiles, '1-2gb').length, 1);
  assert.equal(hf.filterGgufFilesByChip(sampleFiles, 'all').length, 2);
});

// 6. Local Offline RAG Chunking & Relevance Scoring
const rag = loadTsModule('src/engine/ragParser.ts');

test('RAG parser chunks 1200-word document with overlap and retrieves top matching section', () => {
  const filler = Array.from({ length: 480 }, (_, i) => `relleno${i}`).join(' ');
  const target =
    'La arquitectura MiLLM-ES B2 utiliza optimizador Muon combinado con AdamW y cuantización GGUF Q8_0.';
  const docText = `${filler} ${filler} ${target}`;
  const chunks = rag.chunkDocumentText(docText, 500, 50);
  assert.ok(chunks.length >= 2);

  const selected = rag.selectRelevantChunks(
    { name: 'notas.md', uri: 'file:///notas.md', sizeBytes: docText.length, totalWords: 980, chunks },
    '¿Qué optimizador usa la arquitectura B2?',
    1
  );
  assert.equal(selected.length, 1);
  assert.ok(selected[0].text.includes('Muon'));
});

// 7. Remote API & Structural Sanity Check Across All Source Files
const remoteApi = loadTsModule('src/engine/remoteApi.ts');

test('millm.exe LAN provider enforces requiresApiKey=true matching Rust server.rs', () => {
  assert.equal(remoteApi.DEFAULT_REMOTE_PROVIDERS['millm-lan'].requiresApiKey, true);
  assert.equal(
    remoteApi.buildCompletionsEndpoint('http://192.168.1.100:7860/v1'),
    'http://192.168.1.100:7860/v1/chat/completions'
  );
});

test('All source files exist, have clean relative imports, and contain no slow computeFileSha256 calls', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '1.2.0');

  const walk = (dir) => {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
    }
    return out;
  };

  const allTsFiles = [...walk(path.join(ROOT, 'app')), ...walk(path.join(ROOT, 'src'))];
  assert.ok(allTsFiles.length >= 31, `Expected >= 31 TS/TSX files, found ${allTsFiles.length}`);

  for (const file of allTsFiles) {
    const content = fs.readFileSync(file, 'utf8');
    assert.ok(
      !content.includes('computeFileSha256'),
      `Removed slow post-download SHA-256 loop still referenced in ${path.relative(ROOT, file)}`
    );
    assert.ok(
      !content.includes('verifyFileSha256'),
      `Removed blocking verifyFileSha256 still referenced in ${path.relative(ROOT, file)}`
    );

    const importRegex = /from\s+['"](\.[^'"]+)['"]/g;
    let match;
    while ((match = importRegex.exec(content)) !== null) {
      const rel = match[1];
      const base = path.resolve(path.dirname(file), rel);
      const exists = [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        `${base}.css`,
        path.join(base, 'index.ts'),
        path.join(base, 'index.tsx'),
      ].some((p) => fs.existsSync(p));
      assert.ok(
        exists,
        `Broken relative import "${rel}" in ${path.relative(ROOT, file)}`
      );
    }
  }

  const colabSh = fs.readFileSync(path.join(ROOT, 'scripts', 'build_apk_colab.sh'), 'utf8');
  assert.ok(!colabSh.includes('\r\n'), 'scripts/build_apk_colab.sh must use LF line endings for Linux/Colab');
  assert.ok(colabSh.includes('--no-install'), 'scripts/build_apk_colab.sh must pass --no-install to expo prebuild');
  assert.ok(colabSh.includes('ninja-build'), 'scripts/build_apk_colab.sh must install ninja-build');
});

console.log(`\nALL ${passed} VERIFICATION SUITES PASSED CLEANLY.`);
