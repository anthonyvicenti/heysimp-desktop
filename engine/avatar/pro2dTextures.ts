/**
 * Where a published Pro2D bundle's textures are.
 *
 * A bundle is `.../<asset hash>/model.json` with its pictures beside it in
 * `layers/` (pro2d_worker.py's `export_bundle`), while the model names each
 * texture bare ("CheekBlushL.png"). A model that already names the folder
 * ("layers/CheekBlushL.png") is read from beside model.json instead.
 */
export function textureBaseFor(modelUrl: string, model: object): string {
  const end = modelUrl.search(/[?#]/);
  const path = end >= 0 ? modelUrl.slice(0, end) : modelUrl;
  const slash = path.lastIndexOf('/');
  const folder = slash >= 0 ? path.slice(0, slash + 1) : '';
  const listed = (model as { meshes?: unknown }).meshes;
  const meshes: unknown[] = Array.isArray(listed) ? listed : [];
  const namesFolder = meshes.some((mesh) => {
    const texture = (mesh as { texture?: unknown } | null)?.texture;
    return typeof texture === 'string' && texture.replace(/^\/+/, '').startsWith('layers/');
  });
  return namesFolder ? folder : `${folder}layers/`;
}
