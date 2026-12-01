import { INVOKE_ARGS, IPC } from '../../shared/ipc-contract';
import { showMainWindow } from '../windows/main-window';
import { collapseBar, resizeBar } from '../windows/open-overlay';
import { handle } from './handle';

// All three channels are for the bar only: the table in the contract says so and handle() refuses any other window before these run.
export function registerWindowIpc(): void {
  // The bar's menu, "Open Howdunnit": the main window comes back on Home. The bar has no other way to open a window.
  handle(IPC.windowShowMain, INVOKE_ARGS[IPC.windowShowMain], () => {
    showMainWindow({ view: 'home' });
  });
  // The bar's page reports the height its content needs; main sets it, clamped, and keeps x, y and width.
  handle(IPC.overlayResize, INVOKE_ARGS[IPC.overlayResize], (_event, height) => {
    resizeBar(height);
  });
  // The page reports whether it draws the tile or the bar; main sets the window's size to match. Calls reach main in the order they were sent.
  handle(IPC.overlayCollapse, INVOKE_ARGS[IPC.overlayCollapse], (_event, collapsed) => {
    collapseBar(collapsed);
  });
}
