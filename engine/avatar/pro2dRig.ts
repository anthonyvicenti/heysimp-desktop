import type { RigControl } from '../core/contract/avatarMapping.ts';
import type { CustomExpression, ExpressionPose } from './expressions.ts';
import { inspectRig } from './matcher.ts';
import type { Pro2dParameter } from './pro2d/pro2d-engine.js';

const AFFECTS: Record<keyof ExpressionPose, string[]> = {
  eyeOpen: ['ParamEyeLOpen', 'ParamEyeROpen'], eyeSmile: ['ParamEyeLSmile', 'ParamEyeRSmile'],
  browY: ['ParamBrowLY', 'ParamBrowRY'], browYL: ['ParamBrowLY'], browYR: ['ParamBrowRY'],
  browAngle: ['ParamBrowLAngle', 'ParamBrowRAngle'], browAngleL: ['ParamBrowLAngle'], browAngleR: ['ParamBrowRAngle'],
  mouthForm: ['ParamMouthForm'], mouthOpen: ['ParamMouthOpenY', 'ParamJawOpen'], mouthFunnel: ['ParamMouthFunnel'],
  cheek: ['ParamCheek'], yawBias: ['ParamAngleX'], pitchBias: ['ParamAngleY'], rollBias: ['ParamAngleZ'],
  gazeXBias: ['ParamEyeBallX'], gazeYBias: ['ParamEyeBallY'], eyeHighlightDim: ['ParamEyeHighlightDim'],
  irisShrink: ['ParamIrisShrink'],
};

/** A declared but unbound parameter (common in exported templates) cannot move anything. */
export function pro2dRig(
  model: Record<string, unknown>, parameters: Iterable<Pro2dParameter>, custom: readonly CustomExpression[],
) {
  const bound = new Set<string>();
  for (const objects of [model.deformers, model.meshes]) {
    if (!Array.isArray(objects)) continue;
    for (const item of objects) {
      if (!item) continue;
      for (const bindings of [item.bindings, item.vertexBindings, item.opacityBindings, item.drawOrderBindings]) {
        if (!Array.isArray(bindings)) continue;
        for (const binding of bindings) {
          if (!Array.isArray(binding?.params) || !binding.values?.length) continue;
          for (const key of binding.params) bound.add(key);
        }
      }
      if (item.multiView) {
        bound.add(item.multiView.paramX);
        bound.add(item.multiView.paramY);
      }
    }
  }
  if (model.mouthMode === 'sprite_swap' && bound.has('ParamMouthSprite')) {
    for (const id of ['ParamMouthForm', 'ParamMouthOpenY', 'ParamMouthFunnel']) bound.add(id);
  }
  const controls: RigControl[] = [];
  for (const c of parameters) {
    if (bound.has(c.id) && c.min < c.max) controls.push({ ...c, kind: 'parameter' });
  }
  const movable = new Set(controls.map((c) => c.id));
  for (const expression of custom) {
    const keys = Object.keys(expression.pose) as (keyof ExpressionPose)[];
    if (!bound.has(expression.param) && !keys.some((key) => AFFECTS[key].some((id) => movable.has(id)))) continue;
    controls.push({ id: expression.id, min: 0, max: 1, default: 0, kind: 'expression' });
  }
  return inspectRig(controls);
}
