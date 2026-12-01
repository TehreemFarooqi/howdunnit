/** A stored accelerator in the words a person reads: CommandOrControl is Ctrl on Windows. */
export function prettyAccelerator(a: string): string {
  return a.replace('CommandOrControl', 'Ctrl');
}
