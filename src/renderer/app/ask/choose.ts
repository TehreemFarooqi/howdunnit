/**
 * Which project the Ask view uses. With one project and none active (an id that no longer exists was cleared) the only
 * project is chosen for the user; with several, a select is shown. An active project needs nothing.
 */
export function chooseProject(
  projects: readonly { id: string }[],
  activeId: string | null,
): { pick: string | null; showSelect: boolean } {
  const hasActive = activeId !== null && projects.some((p) => p.id === activeId);
  if (!hasActive && projects.length === 1) return { pick: projects[0].id, showSelect: false };
  return { pick: null, showSelect: projects.length > 1 };
}
