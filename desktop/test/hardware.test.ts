import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  allModelOptions,
  BACKEND_COMPARISON,
  classifyHardware,
  DEFAULT_LOCAL_LLM_BACKEND,
  findModelOptionByGguf,
  findModelOptionById,
  HARDWARE_TIERS,
  recommendModel,
  resolveTierModel,
  selectLlamaCppAsset,
  splitSpeakableSentences,
  tierSpec,
} from '../src/lib/hardware';

test('hardware catalog exposes all 4 GPU tiers and llama_server default backend comparison', () => {
  assert.deepEqual(
    HARDWARE_TIERS.map((t) => t.id),
    ['no_gpu', 'weak_gpu', 'moderate_gpu', 'strong_gpu'],
  );
  assert.equal(DEFAULT_LOCAL_LLM_BACKEND, 'llama_server');
  assert.deepEqual(BACKEND_COMPARISON.map((b) => b.id), ['llama_server', 'ollama']);
  assert.equal(tierSpec('moderate_gpu').primary.supportsVision, true);
  // A model can be offered in several tiers, but two models never share a file.
  const ggufOwner = new Map<string, string>();
  const mmprojOwner = new Map<string, string>();
  for (const tier of HARDWARE_TIERS) {
    assert.ok(tier.models.length >= 5, `tier ${tier.id} should offer at least 5 models`);
    assert.ok(tier.models.some((m) => m.uncensored === true), `tier ${tier.id} should include an uncensored (abliterated) option`);
    assert.equal(tier.models[0]?.id, tier.primary.id);
    assert.equal(new Set(tier.models.map((m) => m.id)).size, tier.models.length, `duplicate model in ${tier.id}`);
    for (const opt of tier.models) {
      assert.equal(ggufOwner.get(opt.ggufFilename) ?? opt.id, opt.id, `duplicate gguf filename: ${opt.ggufFilename}`);
      ggufOwner.set(opt.ggufFilename, opt.id);
      assert.ok(opt.pros.length >= 1, `${opt.id} should list pros`);
      assert.ok(opt.cons.length >= 1, `${opt.id} should list cons`);
      if (opt.supportsVision) {
        assert.match(opt.mmprojFilename ?? '', /^mmproj-.*\.gguf$/i);
        assert.match(opt.mmprojUrl ?? '', /^https:\/\/huggingface\.co\/.*mmproj-.*\.gguf$/i);
        assert.equal(mmprojOwner.get(opt.mmprojFilename!) ?? opt.id, opt.id, `duplicate local mmproj filename: ${opt.mmprojFilename}`);
        mmprojOwner.set(opt.mmprojFilename!, opt.id);
      }
    }
  }
  assert.ok(allModelOptions().length >= 23);
  assert.equal(new Set(allModelOptions().map((m) => m.id)).size, allModelOptions().length);
  assert.equal(findModelOptionById('huihui-qwen3.5-9b-abliterated')?.uncensored, true);
  assert.equal(findModelOptionById('qwen4-35b-a3b-abliterated')?.extraShards?.length, 1);
  assert.equal(findModelOptionById('gpt-oss-20b')?.isMoE, true);
  assert.equal(findModelOptionById('qwen4-35b-a3b')?.extraShards?.length, 1);
  assert.equal(resolveTierModel(tierSpec('strong_gpu'), 'qwen3.8-27b').id, 'qwen3.8-27b');
  assert.equal(resolveTierModel(tierSpec('moderate_gpu'), undefined, true).id, 'qwen3.5-9b');
  assert.equal(findModelOptionByGguf('gemma-4-e4b-it-Q4_K_M.gguf')?.id, 'gemma4-e4b');
  assert.equal(findModelOptionByGguf('google_gemma-4-E4B-it-Q4_K_M.gguf')?.id, 'gemma4-e4b');
  assert.equal(findModelOptionByGguf('Qwen3.5-4B-Q4_K_M.gguf')?.id, 'qwen3.5-4b');
  assert.equal(findModelOptionByGguf('gemma-4-12b-it-Q4_K_M.gguf')?.id, 'gemma4-12b');
  assert.equal(findModelOptionByGguf('unknown-model.gguf'), undefined);
});

test('selectLlamaCppAsset picks matching Windows, macOS, and Linux prebuilt release archives', () => {
  const assets = [
    { name: 'cudart-llama-bin-win-cuda-13.5-arm64.zip', browser_download_url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13385/cudart-llama-bin-win-cuda-13.5-arm64.zip' },
    { name: 'llama-b13385-bin-win-cpu-x64.zip', browser_download_url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13385/llama-b13385-bin-win-cpu-x64.zip' },
    { name: 'llama-b13385-bin-win-vulkan-x64.zip', browser_download_url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13385/llama-b13385-bin-win-vulkan-x64.zip' },
    { name: 'llama-b13385-bin-win-cpu-arm64.zip', browser_download_url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13385/llama-b13385-bin-win-cpu-arm64.zip' },
    { name: 'llama-b13385-bin-win-vulkan-arm64.zip', browser_download_url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13385/llama-b13385-bin-win-vulkan-arm64.zip' },
    { name: 'llama-b13385-bin-macos-arm64.tar.gz', browser_download_url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13385/llama-b13385-bin-macos-arm64.tar.gz' },
    { name: 'llama-b13385-bin-ubuntu-x64.tar.gz', browser_download_url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13385/llama-b13385-bin-ubuntu-x64.tar.gz' },
    { name: 'llama-b13385-bin-ubuntu-vulkan-x64.tar.gz', browser_download_url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13385/llama-b13385-bin-ubuntu-vulkan-x64.tar.gz' },
    { name: 'llama-b13385-bin-ubuntu-arm64.tar.gz', browser_download_url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13385/llama-b13385-bin-ubuntu-arm64.tar.gz' },
    { name: 'llama-b13385-bin-ubuntu-vulkan-arm64.tar.gz', browser_download_url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13385/llama-b13385-bin-ubuntu-vulkan-arm64.tar.gz' },
  ];

  assert.equal(selectLlamaCppAsset(assets, { platform: 'win32', arch: 'x64', preferGpu: true })?.name, 'llama-b13385-bin-win-vulkan-x64.zip');
  assert.equal(selectLlamaCppAsset(assets, { platform: 'win32', arch: 'x64', preferGpu: false })?.name, 'llama-b13385-bin-win-cpu-x64.zip');
  assert.equal(selectLlamaCppAsset(assets, { platform: 'win32', arch: 'arm64', preferGpu: true })?.name, 'llama-b13385-bin-win-vulkan-arm64.zip');
  assert.equal(selectLlamaCppAsset(assets, { platform: 'win32', arch: 'arm64', preferGpu: false })?.name, 'llama-b13385-bin-win-cpu-arm64.zip');
  assert.equal(selectLlamaCppAsset(assets, { platform: 'darwin', arch: 'arm64', preferGpu: true })?.name, 'llama-b13385-bin-macos-arm64.tar.gz');
  assert.equal(selectLlamaCppAsset(assets, { platform: 'linux', arch: 'x64', preferGpu: true })?.name, 'llama-b13385-bin-ubuntu-vulkan-x64.tar.gz');
  assert.equal(selectLlamaCppAsset(assets, { platform: 'linux', arch: 'x64', preferGpu: false })?.name, 'llama-b13385-bin-ubuntu-x64.tar.gz');
  assert.equal(selectLlamaCppAsset(assets, { platform: 'linux', arch: 'arm64', preferGpu: true })?.name, 'llama-b13385-bin-ubuntu-vulkan-arm64.tar.gz');

  // Must never match CUDA runtime helper zips (`cudart-llama-...`).
  assert.equal(selectLlamaCppAsset([assets[0]!], { platform: 'win32', arch: 'arm64', preferGpu: true }), null);
});

test('classifyHardware routes CPU-only, weak GPU, moderate GPU, strong GPU, and Apple Silicon accurately', () => {
  const cpuOnly = classifyHardware({
    platform: 'win32', arch: 'x64', cpuModel: 'Intel i5-12400', cpuCores: 12,
    ramGb: 16, gpuName: 'Intel UHD Graphics 730', vramGb: 0.5, freeDiskGb: 100,
  });
  assert.equal(cpuOnly.recommendedTier, 'no_gpu');
  assert.equal(cpuOnly.gpuVendor, 'intel');

  const weakGpu = classifyHardware({
    platform: 'win32', arch: 'x64', cpuModel: 'Ryzen 5 3600', cpuCores: 12,
    ramGb: 16, gpuName: 'NVIDIA GeForce GTX 1650', vramGb: 4, freeDiskGb: 100,
  });
  assert.equal(weakGpu.recommendedTier, 'weak_gpu');
  assert.equal(weakGpu.gpuVendor, 'nvidia');

  const midGpu = classifyHardware({
    platform: 'win32', arch: 'x64', cpuModel: 'Ryzen 7 5800X', cpuCores: 16,
    ramGb: 32, gpuName: 'NVIDIA GeForce RTX 4060', vramGb: 8, freeDiskGb: 200,
  });
  assert.equal(midGpu.recommendedTier, 'moderate_gpu');

  const strongGpu = classifyHardware({
    platform: 'win32', arch: 'x64', cpuModel: 'Core i9-14900K', cpuCores: 24,
    ramGb: 64, gpuName: 'NVIDIA GeForce RTX 4090', vramGb: 24, freeDiskGb: 500,
  });
  assert.equal(strongGpu.recommendedTier, 'strong_gpu');

  const mac16 = classifyHardware({
    platform: 'darwin', arch: 'arm64', cpuModel: 'Apple M3 Pro', cpuCores: 12,
    ramGb: 16, gpuName: 'Apple M3 Pro', vramGb: 0, freeDiskGb: 200,
  });
  assert.equal(mac16.unifiedMemory, true);
  assert.equal(mac16.recommendedTier, 'moderate_gpu');

  const mac32 = classifyHardware({
    platform: 'darwin', arch: 'arm64', cpuModel: 'Apple M4 Max', cpuCores: 16,
    ramGb: 36, gpuName: 'Apple M4 Max', vramGb: 0, freeDiskGb: 400,
  });
  assert.equal(mac32.recommendedTier, 'strong_gpu');
});

test('recommendModel follows the benchmark for each kind of PC, its free memory and its free space', () => {
  const pick = (vramGb: number, ramGb = 16, freeDiskGb = 200) => {
    const { recommendedTier } = classifyHardware({
      platform: 'win32', arch: 'x64', cpuModel: 'CPU', cpuCores: 8, ramGb,
      gpuName: vramGb ? 'NVIDIA GeForce RTX' : 'Intel UHD Graphics', vramGb, freeDiskGb,
    });
    const { modelId, gamingModelId } = recommendModel({ recommendedTier, ramGb, vramGb, freeDiskGb });
    return [modelId, gamingModelId];
  };
  assert.deepEqual(pick(0), ['gemma4-e2b', 'gemma4-e2b']);
  assert.deepEqual(pick(4), ['gemma4-e2b', 'gemma4-e2b']);
  assert.deepEqual(pick(6), ['gemma4-e2b', 'gemma4-e2b']);
  assert.deepEqual(pick(8), ['gemma4-e4b', 'gemma4-e2b']);
  assert.deepEqual(pick(12), ['gemma4-e4b', 'gemma4-e4b']);
  assert.deepEqual(pick(24, 64), ['gemma4-e4b', 'gemma4-e4b']);
  assert.deepEqual(pick(8, 16, 7), ['gemma4-e2b', 'gemma4-e2b'], 'no room on the disk for E4B');
  assert.deepEqual(pick(8, 16, 5), ['llama3.2-3b', 'llama3.2-3b'], 'no room on the disk for E2B');
  assert.deepEqual(pick(0, 4), ['llama3.2-3b', 'llama3.2-3b'], 'too little memory for E2B');
  assert.deepEqual(pick(8, 0, 0), ['gemma4-e4b', 'gemma4-e2b'], 'memory and disk that could not be read');
  // With room to spare, the suggestion is the one the tier lists first.
  for (const tier of HARDWARE_TIERS) {
    const { modelId } = recommendModel({ recommendedTier: tier.id, ramGb: 32, vramGb: 0, freeDiskGb: 200 });
    assert.equal(modelId, tier.primary.id);
  }
});

test('splitSpeakableSentences emits streaming clauses cleanly without breaking abbreviations', () => {
  const step1 = splitSpeakableSentences('Hey there! Dr. Smith called earlier today. Wait', false);
  assert.deepEqual(step1.sentences, ['Hey there! Dr. Smith called earlier today.']);
  assert.equal(step1.remainder, 'Wait');

  const step2 = splitSpeakableSentences(`${step1.remainder} a second, let me check.`, true);
  assert.deepEqual(step2.sentences, ['Wait a second, let me check.']);
  assert.equal(step2.remainder, '');
});
