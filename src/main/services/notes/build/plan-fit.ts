import { fitJobs, newPagesNeeded, type PageWork, type PlanRoom } from '../../../../shared/plan-room';
import type { Store } from '../../../brain/index/store';
import { NoteTree } from '../../../brain/understand/tree';
import type { PageJob } from './page-pool';
import { hasLivePage } from './page-key';

/** What kind of page work a queued job is: the Settings page is free, a topic with a stored page is an update, any other is new. */
export const jobKind = (tree: NoteTree, j: PageJob): 'new' | 'update' | 'free' =>
  j.topic === null ? 'free' : hasLivePage(tree, j.topic.id) ? 'update' : 'new';

/**
 * Cut the queue to the plan's room; no new page is written when the room for them is short of what starting needs. Cut
 * topics keep their status, so Continue preparing finds them again.
 */
export function fitQueue(tree: NoteTree, queue: PageJob[], room: PlanRoom): { kept: PageJob[]; cut: PageJob[] } {
  const missing = queue.filter((j) => jobKind(tree, j) === 'new').length;
  const enough = room.newPages >= newPagesNeeded(missing);
  return fitJobs(queue, (j) => jobKind(tree, j), enough ? room : { ...room, newPages: 0 });
}

/** The page work a project has now, from the stored topics, before any build. An estimate: the fit in the build is the one that cuts. */
export function pageWorkOf(store: Store, mapMayAdd: boolean): PageWork {
  const tree = new NoteTree(store);
  let updates = 0;
  let created = 0;
  for (const t of store.topics.all()) {
    if (t.status === 'dropped') continue;
    if (t.status === 'stale') updates += 1;
    else if (t.status === 'planned' || t.status === 'failed') created += 1;
    else if (t.status === 'written') {
      const node = tree.node(t.id);
      if (!node || node.status === 'dropped') created += 1;
      else if (node.status === 'stale') updates += 1;
    }
  }
  const none = store.topics.all().filter((t) => t.status !== 'dropped').length === 0;
  return { updates, created, mapMayAdd: mapMayAdd || none, noGuide: none };
}
