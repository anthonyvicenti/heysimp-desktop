import { createHash } from 'node:crypto';
import { mkdir, readdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { isUploadSlug } from '../../../engine/core/contract/avatars.ts';
import { AvatarLibrary, type Core, replaceRetired, WorkerError } from '../../shared/index.ts';

/**
 * A confirmed delete spans the Worker and Supabase. Save the intent before
 * either write, with one marker per owner and upload. Neither step needs a
 * completed first attempt, and conditional writes preserve newer choices.
 */
export class ModelCleanup {
  private readonly directory: string;
  constructor(userData: string, user: string) {
    this.directory = path.join(userData, 'retired-models', createHash('sha256').update(user).digest('hex'));
  }

  async retire(core: Core, library: AvatarLibrary, slug: string): Promise<void> {
    if (!isUploadSlug(slug)) throw new Error('Invalid model');
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const marker = path.join(this.directory, slug);
    await writeFile(marker, '', { mode: 0o600 });
    try {
      await library.remove(slug);
    } catch (error) {
      if (!(error instanceof WorkerError && error.kind === 'not_found')) throw error;
    }
    await replaceRetired(core.store, slug);
    await unlink(marker);
  }

  async resume(core: Core, library: AvatarLibrary): Promise<boolean> {
    const slugs = await readdir(this.directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    for (const slug of slugs.filter(isUploadSlug)) await this.retire(core, library, slug);
    return slugs.length !== 0;
  }
}
