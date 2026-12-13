import type { Session } from 'electron';

/** What every session of AI7's own windows carries: no network scheme, no permission and no download. */
export function installChromiumDenial(productSession: Session): void {
  productSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_details, callback) => callback({ cancel: true }),
  );
  denyPermissionsAndDownloads(productSession);
}

/**
 * The session third-party markup is drawn in (Issue #1771): no request of any scheme but `data:`, which carries its own bytes,
 * on top of a network that is off. Files and AI7's own pages are refused like every remote address.
 */
export function installOfflineDenial(markupSession: Session): void {
  markupSession.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !details.url.startsWith('data:') }));
  markupSession.enableNetworkEmulation({ offline: true });
  denyPermissionsAndDownloads(markupSession);
}

function denyPermissionsAndDownloads(denied: Session): void {
  denied.setPermissionCheckHandler(() => false);
  denied.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  denied.on('will-download', (event) => event.preventDefault());
}
