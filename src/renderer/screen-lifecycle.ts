interface MountedPanel { destroy(): void }
interface LeavingScreen {
  manuscriptOnScreen: MountedPanel | null;
  taskResultWindow: { close(restore: boolean): void } | undefined;
  reviewWorkspace: MountedPanel | undefined;
  deliverablesSurface: MountedPanel | undefined;
  derivativesSurface: MountedPanel | undefined;
  proposalWorkspaceSurface: MountedPanel | undefined;
  agentWorkspaceSurface: MountedPanel | undefined;
  proposalConflictSurface: MountedPanel | undefined;
  globalAttentionSurface: MountedPanel | undefined;
  taskOverviewSurface: MountedPanel | undefined;
  keyboardSettingsOff: (() => void) | undefined;
}

/** Keep the order of editor teardown, result dismissal and panel cleanup. A broken panel cannot orphan the other subscriptions. */
export function unmountScreen(screen: LeavingScreen): void {
  const errors: unknown[] = [];
  const detach = (release: () => void) => {
    try { release(); } catch (error) { errors.push(error); }
  };
  detach(() => screen.manuscriptOnScreen?.destroy());
  detach(() => screen.taskResultWindow?.close(false));
  for (const panel of [screen.reviewWorkspace, screen.deliverablesSurface, screen.derivativesSurface, screen.proposalWorkspaceSurface,
    screen.agentWorkspaceSurface, screen.proposalConflictSurface, screen.globalAttentionSurface, screen.taskOverviewSurface]) {
    if (panel) detach(() => panel.destroy());
  }
  if (screen.keyboardSettingsOff) detach(screen.keyboardSettingsOff);
  if (errors.length) throw errors[0];
}
