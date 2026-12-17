import type { AvatarTuning } from '../../../engine/avatar/tuning.ts';
import type { AvatarCatalog, AvatarEntry } from '../../../engine/core/contract/avatars.ts';
import { parsePro2dAvatarList, parsePro2dTuning } from '../../../engine/lib/pro2d.ts';
import { withTimeout } from '../../../engine/lib/pro2dTimeout.ts';
import { AvatarLibrary, type Core, PRO2D_TIMEOUT_MS, pro2dRequests, sendPro2d, WorkerError } from '../../shared/index.ts';

/** Versions before the catalog still serve all public 2D characters. */
export async function desktopCatalog(core: Core, library: AvatarLibrary, signal?: AbortSignal): Promise<AvatarCatalog> {
  try {
    return await withTimeout((s) => library.refresh(s), PRO2D_TIMEOUT_MS, signal);
  } catch (error) {
    if (!(error instanceof WorkerError && (error.kind === 'not_found' || error.kind === 'upstream'))) throw error;
    const response = await sendPro2d(core.worker, pro2dRequests.listAvatars(), signal);
    const bundles = parsePro2dAvatarList(response);
    if (!bundles) throw error;
    library.builders(bundles);
    const catalog = library.getState();
    return { models: catalog.models.filter((model) => model.source !== 'uploaded'), imports: [] };
  }
}

export async function desktopTuning(core: Core, entry?: AvatarEntry, signal?: AbortSignal): Promise<AvatarTuning | undefined> {
  if (!entry || entry.format !== 'pro2d' || !entry.actions.includes('tune') ||
    (entry.source !== 'starter' && entry.source !== 'generated')) return;
  try {
    return parsePro2dTuning(await sendPro2d(core.worker, pro2dRequests.getTuning(entry.slug), signal)) ?? undefined;
  } catch {
    return;
  }
}
