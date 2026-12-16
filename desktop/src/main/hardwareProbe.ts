/**
 * Non-blocking PC hardware probe (CPU, RAM, GPU/VRAM, free disk) for automatic
 * local LLM tier selection. Never throws — always returns a valid HardwareProfile.
 */
import { execFile } from 'node:child_process';
import { existsSync, statfsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { classifyHardware, type HardwareProfile } from '../lib/hardware';

export interface HardwareProbeOptions {
  gpuInfo?: () => Promise<unknown>;
  runCommand?: (cmd: string, args: string[]) => Promise<string>;
}

function defaultRunCommand(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { encoding: 'utf8', timeout: 3500, windowsHide: true, maxBuffer: 256 * 1024 }, (err, stdout) => {
        resolve(!err && typeof stdout === 'string' ? stdout : '');
      });
    } catch {
      resolve('');
    }
  });
}

function freeDiskGbFor(targetDir: string): number {
  let probe = targetDir;
  for (let depth = 0; depth < 6; depth++) {
    if (existsSync(probe)) break;
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  try {
    const stats = statfsSync(probe);
    return (Number(stats.bavail) * Number(stats.bsize)) / (1024 ** 3);
  } catch {
    return 0;
  }
}

function parseNvidiaSmi(output: string): { name: string; vramGb: number } | null {
  let best: { name: string; vramGb: number } | null = null;
  for (const line of output.split(/\r?\n/)) {
    const parts = line.split(',').map((s) => s.trim());
    if (parts.length < 2) continue;
    const name = parts[0] ?? '';
    const mib = Number(parts[1]);
    if (!name || !Number.isFinite(mib) || mib <= 0) continue;
    const vramGb = mib / 1024;
    if (!best || vramGb > best.vramGb) best = { name, vramGb };
  }
  return best;
}

function parseWindowsCim(output: string): { name: string; vramGb: number } | null {
  try {
    const parsed: unknown = JSON.parse(output.trim());
    const rows = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' ? [parsed] : [];
    let best: { name: string; vramGb: number } | null = null;
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const rec = row as Record<string, unknown>;
      const name = typeof rec.Name === 'string' ? rec.Name.trim() : '';
      const bytes = Number(rec.AdapterRAM ?? 0);
      if (!name || /microsoft basic/i.test(name)) continue;
      const vramGb = Number.isFinite(bytes) && bytes > 0 ? bytes / (1024 ** 3) : 0;
      if (!best || vramGb > best.vramGb) best = { name, vramGb };
    }
    return best;
  } catch {
    return null;
  }
}

function parseElectronGpuInfo(info: unknown): { name: string; vramGb: number } | null {
  if (!info || typeof info !== 'object') return null;
  const rec = info as Record<string, unknown>;
  const devices = Array.isArray(rec.gpuDevice) ? rec.gpuDevice : [];
  let bestName = '';
  for (const dev of devices) {
    if (!dev || typeof dev !== 'object') continue;
    const d = dev as Record<string, unknown>;
    const desc = typeof d.deviceString === 'string' ? d.deviceString.trim() : '';
    const vendorId = Number(d.vendorId ?? 0);
    const active = d.active === true;
    const label = desc || (vendorId === 0x10de ? 'NVIDIA GPU' : vendorId === 0x1002 ? 'AMD Radeon GPU' : vendorId === 0x8086 ? 'Intel Graphics' : vendorId === 0x106b ? 'Apple Silicon GPU' : '');
    if (label && (active || !bestName)) bestName = label;
  }
  return bestName ? { name: bestName, vramGb: 0 } : null;
}

/**
 * Probes host CPU, RAM, GPU/VRAM, and free disk space without blocking the
 * Electron main process event loop.
 */
export async function probeHardware(modelsDir: string, options: HardwareProbeOptions = {}): Promise<HardwareProfile> {
  const run = options.runCommand ?? defaultRunCommand;
  const cpus = os.cpus();
  const cpuModel = cpus[0]?.model ?? 'Unknown CPU';
  const cpuCores = cpus.length || 1;
  const ramGb = os.totalmem() / (1024 ** 3);
  const freeDiskGb = freeDiskGbFor(modelsDir);

  let gpuName = '';
  let vramGb = 0;

  if (process.platform === 'darwin' && process.arch === 'arm64') {
    gpuName = cpuModel.includes('Apple') ? `${cpuModel} GPU` : 'Apple Silicon GPU';
    vramGb = ramGb * 0.65;
  } else {
    // Try fast nvidia-smi first (works on Windows & Linux NVIDIA rigs, reports exact VRAM > 4 GB).
    const smiOut = await run('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits']);
    const nvidia = parseNvidiaSmi(smiOut);
    if (nvidia) {
      gpuName = nvidia.name;
      vramGb = nvidia.vramGb;
    } else if (process.platform === 'win32') {
      const ps = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const cimOut = await run(ps, [
        '-NoProfile', '-NonInteractive', '-NoLogo', '-Command',
        'Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM | ConvertTo-Json -Compress',
      ]);
      const cim = parseWindowsCim(cimOut);
      if (cim) {
        gpuName = cim.name;
        vramGb = cim.vramGb;
      }
    }
    if (!gpuName && options.gpuInfo) {
      try {
        const parsed = parseElectronGpuInfo(await options.gpuInfo());
        if (parsed) {
          gpuName = parsed.name;
          if (!vramGb) vramGb = parsed.vramGb;
        }
      } catch {
        // Fallback cleanly to CPU-only classification.
      }
    }
  }

  return classifyHardware({
    platform: process.platform,
    arch: process.arch,
    cpuModel,
    cpuCores,
    ramGb,
    gpuName,
    vramGb,
    freeDiskGb,
  });
}
