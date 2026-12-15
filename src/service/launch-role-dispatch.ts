import { MODEL_ROLE_KINDS_NOT_YET_LAUNCHED, launchedModelRoleOf, modelTierOf, type ModelRoleId, type ModelRolePolicyName } from '../shared/protocol/model-roles.js';

interface RoleBinding { readonly route: string; readonly endpoint: string; readonly model: string; readonly credentialSlot: string }

/**
 * Split one rule template into the members that share a recipient (#1887). Each member takes its own registered role's binding, so
 * neither the template's first member nor its recorded role decides where another member goes. A member nobody registered, one whose
 * sending is not implemented, and one whose role has no usable binding join no group: without a rule, the launch and execution
 * owners refuse it by name and send nothing, while the other members stay available.
 *
 * The groups keep the template's rule id. A Run pins that id and reads its rule again under its one frozen binding, where the same
 * template may not split at all.
 */
export function membersByBinding<B extends RoleBinding>(taskKinds: readonly string[], bindings: Readonly<Record<ModelRoleId, B | null>>) {
  const groups: Array<{ readonly taskKinds: string[]; readonly modelRole: ModelRolePolicyName; readonly binding: B }> = [];
  for (const kind of taskKinds) {
    const role = launchedModelRoleOf(kind), binding = role === null ? null : bindings[role];
    if (role === null || binding === null) continue;
    const modelRole: ModelRolePolicyName = modelTierOf(role) === 'pro' ? 'Main Editorial Role' : 'Fast Interaction Role';
    const same = groups.find((group) => group.modelRole === modelRole && group.binding.route === binding.route && group.binding.endpoint === binding.endpoint &&
      group.binding.model === binding.model && group.binding.credentialSlot === binding.credentialSlot);
    if (same === undefined) groups.push({ taskKinds: [kind], modelRole, binding }); else same.taskKinds.push(kind);
  }
  return groups;
}

/** Why ordinary production has no rule for this kind, when that is the kind's own registration; `null` when something else refused it. */
export function unsentKindReason(kind: string): string | null {
  // A custom dimension is registered as its family.
  const registered = kind.startsWith('custom-analysis/') ? 'custom-analysis/*' : kind;
  return launchedModelRoleOf(registered) !== null ? null : MODEL_ROLE_KINDS_NOT_YET_LAUNCHED.has(registered)
    ? '这一项的发送尚未实现，暂时不能开始；没有发送任何内容，其他内容不受影响。'
    : '这一项还没有登记由哪个模型负责，暂时不能开始；没有发送任何内容，其他内容不受影响。';
}
